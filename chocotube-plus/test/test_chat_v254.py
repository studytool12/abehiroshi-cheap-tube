"""チャット強化 v2.54 の Render 側テスト（bootstrap 固定名・中継・owner管理）。

検証すること:
- bootstrap の fixedName（owner / 個人アカウントは名前固定、
  共有VIP・free は空で端末固定に任せる）
- 一般レベルの個人アカウントにも個人トークンを渡す（名前固定のため）
- 中継 POST が写真（data URL）を検証して Worker へ渡す／不正は400
- 画像中継の id 検証（不正は404で Worker を呼ばない）
- owner チャット管理の中継（非ownerは403、設定の項目だけを渡す）

実行: python3 test/test_chat_v254.py
"""

import asyncio
import json
import os
import sys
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


# ── 依存をスタブ化してから読み込む ───────────────────────────────────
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

    class _Response:
        def __init__(self, content=None, media_type=None, headers=None, status_code=200):
            self.body = content if isinstance(content, bytes) else (content or "").encode()
            self.headers = headers or {}
            self.status_code = status_code

    responses_stub.JSONResponse = _JSONResponse
    responses_stub.Response = _Response
    responses_stub.FileResponse = _Response
    fastapi_stub.responses = responses_stub
    sys.modules["fastapi"] = fastapi_stub
    sys.modules["fastapi.responses"] = responses_stub

users_stub = types.ModuleType("routers.users")
users_stub.USER_COOKIE_NAME = "choco_user"


async def _no_user(_request):
    return None


users_stub.current_user = _no_user
users_stub.valid_level = lambda level: level in (0, 1, 2)
users_stub.clear_user_verify_cache = lambda: None
vip_stub = types.ModuleType("routers.vip")
vip_stub.OWNER_COOKIE_NAME = "choco_owner"
vip_stub.VIP_COOKIE_NAME = "choco_vip"
vip_stub.WORKER_BASE_URL = "https://worker.test"
vip_stub.clear_verify_cache = lambda: None


async def _no_role(_request):
    return None


async def _not_owner(_request):
    return False


vip_stub._role_of = _no_role
vip_stub.is_owner = _not_owner
sys.modules["routers.users"] = users_stub
sys.modules["routers.vip"] = vip_stub

import routers.chat as chat  # noqa: E402
import routers.owner as owner  # noqa: E402


class FakeRequest:
    def __init__(self, cookies=None, query_params=None, headers=None, json_body=None):
        self.cookies = cookies or {}
        self.query_params = query_params or {}
        self.headers = headers or {}
        self._json_body = json_body

    async def json(self):
        if isinstance(self._json_body, Exception):
            raise self._json_body
        return self._json_body

    async def body(self):
        return json.dumps(self._json_body).encode() if self._json_body is not None else b""


def resp_json(resp):
    return json.loads(resp.body)


async def bootstrap(role, user, cookies):
    async def role_of(_request):
        return role

    async def current_user(_request):
        return user

    chat._role_of = role_of
    chat.current_user = current_user
    resp = await chat.chat_bootstrap(FakeRequest(cookies))
    return resp_json(resp)


async def main():
    # ── bootstrap の表示名固定 ──────────────────────────────────────
    data = await bootstrap("owner", None, {"choco_owner": "tok-owner"})
    check("ownerのfixedNameはowner", data.get("fixedName") == "owner")

    data = await bootstrap(
        "vip", {"id": "u1", "name": "たろう", "level": 2},
        {"choco_user": "tok-personal", "choco_vip": "tok-shared"})
    check("個人VIPのfixedNameはアカウント名", data.get("fixedName") == "たろう")
    check("個人VIPは個人トークンを渡す", data.get("token") == "tok-personal")

    data = await bootstrap(
        "free", {"id": "u2", "name": "はなこ", "level": 0},
        {"choco_user": "tok-general"})
    check("個人一般のfixedNameはアカウント名", data.get("fixedName") == "はなこ")
    check("個人一般にも個人トークンを渡す", data.get("token") == "tok-general")

    data = await bootstrap("vip", None, {"choco_vip": "tok-shared"})
    check("共有VIPのfixedNameは空（端末固定）", data.get("fixedName") == "")
    check("共有VIPは共有トークンを渡す", data.get("token") == "tok-shared")

    data = await bootstrap("free", None, {})
    check("freeのfixedNameは空（端末固定）", data.get("fixedName") == "")

    # ── 中継 POST の写真検証 ────────────────────────────────────────
    relayed = {}

    async def fake_relay_worker(method, params, body):
        relayed["method"] = method
        relayed["body"] = body
        return 200, {"ok": True, "message": {"id": "1:a"}}

    chat._relay_worker = fake_relay_worker

    async def role_free(_request):
        return "free"

    chat._role_of = role_free
    chat.current_user = _no_user

    tiny = "data:image/jpeg;base64,/9j/AAEC"
    resp = await chat.chat_relay_post(FakeRequest(
        json_body={"name": "a", "text": "", "image": tiny}))
    check("中継で写真をWorkerへ渡す",
        resp.status_code == 200 and relayed["body"].get("image") == tiny)

    resp = await chat.chat_relay_post(FakeRequest(
        json_body={"name": "a", "text": "hi",
                   "image": "data:text/html;base64,PHNjcmlwdD4="}))
    check("中継で不正な写真形式は400",
        resp.status_code == 400 and resp_json(resp).get("error") == "invalid_image")

    resp = await chat.chat_relay_post(FakeRequest(
        json_body={"name": "a", "text": "hi",
                   "image": "data:image/jpeg;base64," + "A" * (560 * 1024 + 4)}))
    check("中継で過大な写真は400", resp.status_code == 400)

    resp = await chat.chat_relay_post(FakeRequest(
        json_body={"name": "a", "text": "hi"}))
    check("写真なし中継は従来通り",
        resp.status_code == 200 and "image" not in relayed["body"])

    # ── 画像中継の id 検証 ──────────────────────────────────────────
    resp = await chat.chat_relay_image(FakeRequest(
        query_params={"id": "../secret"}))
    check("画像中継の不正idは404", resp.status_code == 404)

    # ── owner チャット管理の中継 ────────────────────────────────────
    async def is_owner_true(_request):
        return True

    owner_calls = {}

    async def fake_worker_get(path, params):
        owner_calls["get"] = (path, params)
        return 200, {"ok": True, "config": {"closed": False},
                     "count": 3, "messages": []}

    async def fake_worker_post(path, payload):
        owner_calls["post"] = (path, payload)
        return 200, {"ok": True, "config": {"closed": True}, "deleted": True}

    owner.is_owner = is_owner_true
    owner._worker_get = fake_worker_get
    owner._worker_post = fake_worker_post

    resp = await owner.api_owner_chat(FakeRequest({"choco_owner": "tok"}))
    check("ownerチャット状態の中継",
        resp.get("ok") is True and resp.get("count") == 3
        and owner_calls["get"][0] == "/api/owner/chat")

    resp = await owner.api_owner_chat_config(FakeRequest(
        {"choco_owner": "tok"},
        json_body={"closed": True, "imagesAllowed": False,
                   "rateSeconds": 5, "keepMessages": 100,
                   "notice": "お知らせ", "evil": "x", "token": "forged"}))
    payload = owner_calls["post"][1]
    check("設定中継は許可項目だけを渡す",
        resp.get("ok") is True and payload.get("closed") is True
        and payload.get("imagesAllowed") is False
        and payload.get("rateSeconds") == 5
        and payload.get("notice") == "お知らせ"
        and "evil" not in payload and payload.get("token") == "tok")

    resp = await owner.api_owner_chat_delete(FakeRequest(
        {"choco_owner": "tok"}, json_body={"id": "bad id!"}))
    check("削除中継の不正idは400", resp.status_code == 400)

    resp = await owner.api_owner_chat_delete(FakeRequest(
        {"choco_owner": "tok"}, json_body={"id": "123:abcd"}))
    check("削除中継が通る", resp.get("ok") is True and resp.get("deleted") is True)

    resp = await owner.api_owner_chat_clear(FakeRequest({"choco_owner": "tok"}))
    check("全削除中継が通る", resp.get("ok") is True)

    owner.is_owner = _not_owner
    resp = await owner.api_owner_chat(FakeRequest({"choco_owner": "tok"}))
    check("非ownerはチャット管理403", resp.status_code == 403)
    resp = await owner.api_owner_chat_config(FakeRequest(
        {"choco_owner": "tok"}, json_body={"closed": True}))
    check("非ownerは設定変更403", resp.status_code == 403)
    resp = await owner.api_owner_chat_clear(FakeRequest({"choco_owner": "tok"}))
    check("非ownerは全削除403", resp.status_code == 403)

    print(f"\n{passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
