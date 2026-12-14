"""チャット領域の単体テスト（bootstrap と内蔵チャットルーム保存）。

検証すること:
- bootstrap が個人ユーザー（レベル1以上）に個人トークンを渡す
  （渡さないと Worker 側で FREE バッジに落ちる）
- bootstrap はトークン保持者にも proof を併せて返す
  （トークン失効時に Worker が free として受け付けられる）
- proof2（ランダム短寿命トークン）発行と introspect 照会
  （有効／期限切れ／改ざん／未知ハッシュ／世代不一致／レート制限）
- chatroom_store の名前・本文整形、文字数境界、連投制限
- wait_since が「after 先行」の待機で空回りせず期限まで待つ

実行: python3 test/test_chat.py
（fastapi が無い環境でも bootstrap のロジックだけは検証できるよう、
  必要なモジュールは最小限のスタブで差し替える）
"""

import asyncio
import hashlib
import json
import os
import sys
import time
import types

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

passed = 0
failed = 0


def check(name, cond):
    global passed, failed
    if cond:
        passed += 1
        print("PASS", name)
    else:
        failed += 1
        print("FAIL", name)


# ── routers.chat の依存をスタブ化してから読み込む ─────────────────────
try:
    import fastapi  # noqa: F401
except ImportError:
    fastapi_stub = types.ModuleType("fastapi")

    class _Router:
        def get(self, _path):
            return lambda fn: fn

        def post(self, _path):
            return lambda fn: fn

    fastapi_stub.APIRouter = _Router
    fastapi_stub.Request = object
    responses_stub = types.ModuleType("fastapi.responses")

    class _JSONResponse:
        def __init__(self, content, headers=None, status_code=200):
            self.body = json.dumps(content).encode()
            self.headers = headers or {}
            self.status_code = status_code

    responses_stub.JSONResponse = _JSONResponse
    fastapi_stub.responses = responses_stub
    sys.modules["fastapi"] = fastapi_stub
    sys.modules["fastapi.responses"] = responses_stub

users_stub = types.ModuleType("routers.users")
users_stub.USER_COOKIE_NAME = "choco_user"


async def _no_user(_request):
    return None


users_stub.current_user = _no_user
vip_stub = types.ModuleType("routers.vip")
vip_stub.OWNER_COOKIE_NAME = "choco_owner"
vip_stub.VIP_COOKIE_NAME = "choco_vip"


async def _no_role(_request):
    return None


vip_stub._role_of = _no_role
sys.modules["routers.users"] = users_stub
sys.modules["routers.vip"] = vip_stub

import routers.chat as chat  # noqa: E402
from routers.chatroom_store import ChatError, ChatRoomStore, clean_name, clean_text  # noqa: E402


class FakeRequest:
    def __init__(self, cookies, query_params=None, headers=None, json_body=None,
                 client_ip="203.0.113.1"):
        self.cookies = cookies
        self.query_params = query_params or {}
        self.headers = headers or {}
        self._json_body = json_body
        self.client = types.SimpleNamespace(host=client_ip)

    async def json(self):
        if isinstance(self._json_body, Exception):
            raise self._json_body
        return self._json_body

    async def body(self):
        if isinstance(self._json_body, Exception):
            return b"not-json"
        return json.dumps(self._json_body).encode() if self._json_body is not None else b""


async def bootstrap(role, user, cookies):
    async def role_of(_request):
        return role

    async def current_user(_request):
        return user

    chat._role_of = role_of
    chat.current_user = current_user
    resp = await chat.chat_bootstrap(FakeRequest(cookies))
    return json.loads(resp.body)


async def main():
    import core as _core
    session = {"choco_auth": _core.make_session_cookie(0)}

    # 個人VIP：個人トークンが渡り、proof も併記される
    data = await bootstrap(
        "vip", {"id": "u1", "name": "p", "level": 1},
        {**session, "choco_user": "personal-token"},
    )
    check("個人VIPには個人トークンを渡す", data["token"] == "personal-token" and data["role"] == "vip")
    check("トークン保持者にもproofを返す", bool(data["proof"]))

    # 共有VIP（個人でない）：共有トークン
    data = await bootstrap("vip", None, {**session, "choco_vip": "shared-token"})
    check("共有VIPには共有トークンを渡す", data["token"] == "shared-token" and bool(data["proof"]))

    # owner
    data = await bootstrap("owner", None, {**session, "choco_owner": "owner-token"})
    check("ownerにはownerトークンを渡す", data["token"] == "owner-token" and bool(data["proof"]))

    # 一般：トークンなし・proof のみ
    data = await bootstrap(None, None, dict(session))
    check("一般はproofのみ", data["token"] == "" and bool(data["proof"]) and data["role"] == "free")
    check("bootstrapはproof2も併記する（旧proof併存）",
          data["proof2"].startswith("chat2.") and len(data["proof2"]) == 49
          and bool(data["proof"]))

    # ── 中継フォールバック（/api/chat/relay）──────────────────────
    # Worker 呼び出しを差し替えて、資格の組み立てと中継内容を検証する。
    relay_calls = []

    async def fake_relay(method, params, body):
        relay_calls.append((method, params, body))
        return 200, {"ok": True, "role": "owner", "messages": []}

    chat._relay_worker = fake_relay

    async def role_owner(_request):
        return "owner"

    chat._role_of = role_owner
    chat.current_user = _no_user
    resp = await chat.chat_relay_list(FakeRequest(
        {**session, "choco_owner": "owner-token"},
        query_params={"after": "123:abc", "token": "browser-supplied"},
    ))
    method, params, body = relay_calls[-1]
    check("中継GETはサーバー側の資格で呼ぶ",
          resp.status_code == 200 and method == "GET"
          and params.get("token") == "owner-token" and bool(params.get("proof"))
          and params.get("after") == "123:abc" and body is None)
    check("中継GETはproof欄にproof2を優先して渡す",
          params.get("proof", "").startswith("chat2."))

    # 不正な after は中継しない
    resp = await chat.chat_relay_list(FakeRequest(
        {**session, "choco_owner": "owner-token"},
        query_params={"after": "../../etc"},
    ))
    check("中継GETは不正なafterを落とす", "after" not in relay_calls[-1][1])

    # 投稿中継：名前と本文だけ運び、ブラウザ指定の資格は無視する
    resp = await chat.chat_relay_post(FakeRequest(
        {**session, "choco_owner": "owner-token"},
        json_body={"name": "n", "text": "hello", "token": "forged", "role": "owner"},
    ))
    method, params, body = relay_calls[-1]
    check("中継POSTは名前・本文とサーバー側の資格だけ運ぶ",
          resp.status_code == 200 and method == "POST" and params == {}
          and body["name"] == "n" and body["text"] == "hello"
          and body["token"] == "owner-token" and "role" not in body)
    check("中継POSTもproof欄にproof2を優先して渡す",
          body["proof"].startswith("chat2."))

    # Worker に届かなければ 502 JSON（素の500にしない）
    async def failing_relay(method, params, body):
        raise RuntimeError("worker unreachable")

    chat._relay_worker = failing_relay
    resp = await chat.chat_relay_list(FakeRequest(dict(session)))
    check("中継失敗は502 JSON",
          resp.status_code == 502 and json.loads(resp.body)["error"] == "relay_failed")

    # 壊れた JSON ボディは 400
    resp = await chat.chat_relay_post(FakeRequest(
        dict(session), json_body=ValueError("bad json")))
    check("中継POSTの壊れたJSONは400", resp.status_code == 400)

    # ── proof2 と introspect（/api/chat/introspect）──────────────────
    # 現在世代の取得は Worker への問い合わせになるためスタブ化する
    # （セッション世代0と一致する状態から始める）。
    async def generation_zero():
        return 0

    _core.get_session_generation = generation_zero

    async def introspect(proof_hash, ip="203.0.113.9"):
        resp = await chat.chat_introspect(FakeRequest(
            {}, json_body={"proof_hash": proof_hash}, client_ip=ip))
        return resp.status_code, json.loads(resp.body)

    data = await bootstrap(None, None, dict(session))
    proof2 = data["proof2"]
    proof2_hash = hashlib.sha256(proof2.encode()).hexdigest()
    check("生トークンは保存しない（ハッシュだけ保持）",
          proof2 not in chat._PROOF2_TOKENS
          and proof2_hash in chat._PROOF2_TOKENS)
    status, result = await introspect(proof2_hash)
    check("introspectで有効（世代と期限を返す）",
          status == 200 and result["ok"] is True
          and result["generation"] == 0
          and result["exp"] > time.time())

    # 改ざん（末尾1文字違い）と未知ハッシュは無効
    tampered = proof2[:-1] + ("A" if proof2[-1] != "A" else "B")
    _status, result = await introspect(
        hashlib.sha256(tampered.encode()).hexdigest())
    check("改ざんしたproof2は無効", result == {"ok": False})
    _status, result = await introspect(
        hashlib.sha256(b"chat2.unknown").hexdigest())
    check("未知ハッシュは無効", result == {"ok": False})
    _status, result = await introspect("not-a-hash")
    check("形式不正なハッシュは無効", result == {"ok": False})

    # 世代不一致（owner一括ログアウト後）は無効
    async def generation_bumped():
        return 1

    _core.get_session_generation = generation_bumped
    _status, result = await introspect(proof2_hash)
    check("世代不一致は無効", result == {"ok": False})
    _core.get_session_generation = generation_zero

    # 期限切れは無効で、保持からも消える
    exp, gen = chat._PROOF2_TOKENS[proof2_hash]
    chat._PROOF2_TOKENS[proof2_hash] = (time.time() - 1, gen)
    _status, result = await introspect(proof2_hash)
    check("期限切れproof2は無効",
          result == {"ok": False} and proof2_hash not in chat._PROOF2_TOKENS)

    # 発行時に期限切れが掃除される
    stale_hash = hashlib.sha256(b"chat2.stale").hexdigest()
    chat._PROOF2_TOKENS[stale_hash] = (time.time() - 1, 0)
    chat._issue_proof2(0)
    check("発行時に期限切れを掃除する", stale_hash not in chat._PROOF2_TOKENS)

    # レート制限（IP単位・ウィンドウ内は上限超過で制限、過ぎれば解除）
    now = time.time()
    limited = [chat._introspect_rate_limited("198.51.100.1", now=now)
               for _ in range(chat._INTROSPECT_RATE_MAX + 1)]
    check("introspectレート制限は上限超過で効く",
          not any(limited[:-1]) and limited[-1])
    check("introspectレート制限はウィンドウ後に解除",
          not chat._introspect_rate_limited(
              "198.51.100.1", now=now + chat._INTROSPECT_RATE_WINDOW + 1))

    # ── chatroom_store ────────────────────────────────────────────────
    check("名前の改行・制御文字除去", clean_name("a\nb\x07c") == "abc")
    check("名前は20文字まで", len(clean_name("あ" * 30)) == 20)
    check("空の名前は名無し", clean_name("  ") == "名無し" and clean_name(None) == "名無し")
    check("本文の制御文字除去（改行は保持）", clean_text("a\x00b\r\nc") == "ab\nc")

    store = ChatRoomStore()
    msg = await store.add("n", "あ" * 1000, rate_key="ip1")
    check("本文1000文字は可", msg["id"] == 1)
    try:
        await store.add("n", "あ" * 1001, rate_key="ip2")
        check("本文1001文字は拒否", False)
    except ChatError:
        check("本文1001文字は拒否", True)
    try:
        await store.add("n", "   ", rate_key="ip3")
        check("空白だけの本文は拒否", False)
    except ChatError:
        check("空白だけの本文は拒否", True)

    # 連投制限：10秒に5通まで、6通目は429
    limited = ChatRoomStore()
    for i in range(5):
        await limited.add("n", f"m{i}", rate_key="same-ip")
    try:
        await limited.add("n", "m5", rate_key="same-ip")
        check("連投6通目は429", False)
    except ChatError as e:
        check("連投6通目は429", e.status == 429)

    # wait_since：after が先行しているとき、起こされても即座に
    # 空で返らず期限まで待つ（クライアントの空回り防止）
    waiting = ChatRoomStore()
    await waiting.add("n", "first", rate_key="ip")

    async def add_later():
        await asyncio.sleep(0.05)
        await waiting.add("n", "second", rate_key="ip")

    started = time.monotonic()
    task = asyncio.create_task(add_later())
    result = await waiting.wait_since(after=999, timeout=0.3)
    elapsed = time.monotonic() - started
    await task
    check("after先行の待機は期限まで待つ", result == [] and elapsed >= 0.25)

    # 通常のロングポーリングは新着で即座に返る
    async def add_soon():
        await asyncio.sleep(0.05)
        await waiting.add("n", "third", rate_key="ip")

    started = time.monotonic()
    task = asyncio.create_task(add_soon())
    result = await waiting.wait_since(after=waiting.last_id, timeout=5)
    elapsed = time.monotonic() - started
    await task
    check("新着で即座に返る", len(result) == 1 and result[0]["text"] == "third" and elapsed < 2)


asyncio.run(main())
print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
