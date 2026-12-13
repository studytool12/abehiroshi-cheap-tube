"""v1.51 アクセス制限（IPブロック＋公開／非公開）の単体テスト。

検証すること:
- IP／前方一致範囲の正規化とブロック照合用ハッシュ（IPv6の表記ゆれを吸収する）
- ブロック画面の文言・表記・URL／日時表示用JavaScript・接続IP表示
- ミドルウェア: ブロックIPは制限画面（403）、APIはJSONの403
- ブロックIPからでも /login・/api/login・静的アセット・/health・/version・
  設定画面・昇格APIには到達できる（締め出し防止）
- owner はブロック中・非公開中でも閲覧できる
- 非公開中は一般・VIP・プレミアム相当（個人ログイン含む）が閲覧不可
- 個人アカウント例外オン時は個人ログイン済みがブロックIPから閲覧でき、
  オフ時は閲覧できない
- owner 専用APIは非ownerを403で弾き、不正なIPを400で弾く
- 個人ログイン／検証で接続IPが Worker へ渡る（検証はキャッシュ中は呼ばない）
- 管理パネルの確認ダイアログに共有IPの警告と同IPの他ユーザー数が含まれる
  （page-settings.js の実装確認）

実行: python3 test/test_access_control.py
"""

import asyncio
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from starlette.requests import Request
from starlette.responses import Response

import core
import main as main_module
import routers.owner as owner_router
import routers.users as users
import routers.vip as vip

PASSED = []
FAILED = []


def check(name, cond):
    (PASSED if cond else FAILED).append(name)
    print(("PASS" if cond else "FAIL"), name)


BLOCKED_IP = "203.0.113.10"
OTHER_IP = "198.51.100.7"


def make_request(path="/", ip=OTHER_IP, cookies=None):
    headers = []
    if ip is not None:
        headers.append((b"x-forwarded-for", ip.encode()))
    if cookies:
        cookie = "; ".join(f"{k}={v}" for k, v in cookies.items())
        headers.append((b"cookie", cookie.encode()))
    scope = {
        "type": "http",
        "method": "GET",
        "path": path,
        "headers": headers,
        "client": ("10.0.0.1", 12345),
        "query_string": b"",
        "scheme": "https",
        "server": ("testserver", 443),
    }
    return Request(scope)


async def run_middleware(settings, request, owner=False, personal=None,
                         return_response=False):
    async def fake_settings():
        return settings

    async def fake_is_owner(req):
        return owner

    async def fake_current_user(req):
        return personal

    orig_settings = core.get_site_settings
    orig_is_owner = vip.is_owner
    orig_current_user = users.current_user
    core.get_site_settings = fake_settings
    vip.is_owner = fake_is_owner
    users.current_user = fake_current_user
    try:
        mw = main_module.AccessControlMiddleware(app=None)

        async def call_next(req):
            return Response("ok", status_code=200)

        resp = await mw.dispatch(request, call_next)
        return resp if return_response else resp.status_code
    finally:
        core.get_site_settings = orig_settings
        vip.is_owner = orig_is_owner
        users.current_user = orig_current_user


def settings(public=True, blocked=(BLOCKED_IP,), exempt=False):
    exact_hashes = []
    prefix_hashes = []
    for target in blocked:
        normalized = core.normalize_block_target(target)
        if "/" in normalized:
            prefix_hashes.append({
                "prefix_length": int(normalized.rsplit("/", 1)[1]),
                "hash": core.blocked_prefix_hash(normalized),
            })
        else:
            exact_hashes.append(core.blocked_ip_hash(normalized))
    return {
        "site_public": public,
        "blocked_ip_hashes": exact_hashes,
        "blocked_ip_prefix_hashes": prefix_hashes,
        "ip_block_personal_exempt": exempt,
    }


async def middleware_cases():
    personal = {"id": "u1", "name": "たろう", "level": 1}

    check("公開・ブロックなしは通る",
          await run_middleware(settings(blocked=()), make_request(ip=BLOCKED_IP)) == 200)
    check("ブロックIPは制限画面（403）",
          await run_middleware(settings(), make_request(ip=BLOCKED_IP)) == 403)
    check("ブロックIPのAPIは403",
          await run_middleware(settings(), make_request(path="/api/search", ip=BLOCKED_IP)) == 403)
    check("ブロック対象でないIPは通る",
          await run_middleware(settings(), make_request(ip=OTHER_IP)) == 200)
    for path in ("/login", "/api/login", "/static/js/app.js", "/health",
                 "/version", "/settings", "/api/vip/upgrade", "/api/vip/status"):
        check(f"ブロックIPからでも {path} に到達できる",
              await run_middleware(settings(), make_request(path=path, ip=BLOCKED_IP)) == 200)
    check("owner はブロックIPでも閲覧できる",
          await run_middleware(settings(), make_request(ip=BLOCKED_IP), owner=True) == 200)
    check("非公開中は一般が閲覧不可",
          await run_middleware(settings(public=False, blocked=()), make_request()) == 403)
    check("非公開中は個人ログインでも閲覧不可（例外はIPブロック専用）",
          await run_middleware(settings(public=False, blocked=(), exempt=True),
                               make_request(), personal=personal) == 403)
    check("owner は非公開中でも閲覧できる",
          await run_middleware(settings(public=False, blocked=()), make_request(), owner=True) == 200)
    check("非公開中でも /login に到達できる",
          await run_middleware(settings(public=False, blocked=()),
                               make_request(path="/login")) == 200)
    check("例外オン＋個人ログイン済みはブロックIPから閲覧できる",
          await run_middleware(settings(exempt=True), make_request(ip=BLOCKED_IP),
                               personal=personal) == 200)
    check("例外オフでは個人ログイン済みでもブロックIPから閲覧できない",
          await run_middleware(settings(exempt=False), make_request(ip=BLOCKED_IP),
                               personal=personal) == 403)
    check("例外オンでも個人ログインしていなければブロックされる",
          await run_middleware(settings(exempt=True), make_request(ip=BLOCKED_IP)) == 403)
    # 停止済みアカウントは検証が通らず current_user が None になるため、
    # 例外オンでも通らない（Worker 側の停止＝トークン失効は Worker テストで確認）。
    check("例外オンでも停止済みアカウントは通らない",
          await run_middleware(settings(exempt=True), make_request(ip=BLOCKED_IP),
                               personal=None) == 403)
    # IPv6 の表記ゆれ（展開表記で来ても圧縮表記のブロックに当たる）
    v6 = "2001:db8::1"
    check("IPv6の表記ゆれでもブロックが当たる",
          await run_middleware(settings(blocked=(v6,)),
                               make_request(ip="2001:0db8:0000:0000:0000:0000:0000:0001")) == 403)
    check("前方一致（CIDR）の範囲内はブロックされる",
          await run_middleware(settings(blocked=("203.0.113.0/24",)),
                               make_request(ip="203.0.113.99")) == 403)
    check("前方一致（CIDR）の範囲外は通る",
          await run_middleware(settings(blocked=("203.0.113.0/24",)),
                               make_request(ip="203.0.114.1")) == 200)
    check("IPv4末尾ドットの前方一致もブロックされる",
          await run_middleware(settings(blocked=("203.0.113.",)),
                               make_request(ip="203.0.113.200")) == 403)
    check("IPv6前方一致の範囲内はブロックされる",
          await run_middleware(settings(blocked=("2001:db8::/32",)),
                               make_request(ip="2001:db8:abcd::1")) == 403)
    check("非公開中も同じブロック画面が出る",
          await run_middleware(settings(public=False, blocked=()),
                               make_request(ip=BLOCKED_IP)) == 403)

    resp = await run_middleware(
        settings(), make_request(path="/watch", ip=BLOCKED_IP),
        return_response=True)
    body = resp.body.decode("utf-8")
    check("ブロック画面は指定文言と変更後表記を使う",
          resp.status_code == 403
          and "<h1>このWebサイトへのアクセスが禁止されています。</h1>" in body
          and "<title>このWebサイトへのアクセスが禁止されています。</title>" in body
          and "ブロックされました" not in body
          and "このサイト（さいと）は勉強（べんきょう）に使（つか）うものではありません。" in body
          and "先生（せんせい）に伝（つた）えましょう。" in body
          and "i-FI1TER / © 1999 Degital Λrts Inc." in body
          and "Degital Qrts" not in body
          and "i-FILTER" not in body and "Digital Arts" not in body)
    check("ブロック画面の表に理由・接続IP・認証ユーザー名が出る",
          "ブロック理由" in body and "動画配信" in body
          and BLOCKED_IP in body
          and re.search(r"j1072\d{4}@giga-kobe\.jp", body) is not None
          and "blockedAuthUserDigits" in body and "localStorage" in body
          and "ゲストユーザー（GIGA端末）" not in body)
    check("ブロック画面はURLと日時をJavaScriptで表示する",
          "window.location.href" in body and "https://example.com/" in body
          and "DateTime:" in body and "getFullYear" in body)
    check("ブロック画面は外部画像を使わず、禁止マークSVGを使う",
          "src=\"http" not in body
          and 'aria-label="アクセス禁止"' in body
          and 'stroke="#d40000"' in body
          and "data:image" not in body
          and "プリン" not in body)
    check("ブロック画面は明朝体を使い、表示ボタンは含まない",
          "Hiragino Mincho ProN" in body and "block-icon" in body
          and ">表示</button>" not in body)
    check("ブロック画面の値の下線はラベル箱に接する",
          "padding: 0;\n    vertical-align: bottom;" in body
          and "padding: 0 8px 5px 5px;" in body)


def normalize_cases():
    check("IPv4正規化", core.normalize_ip(" 203.0.113.10 ") == "203.0.113.10")
    check("IPv4ポート付きはポートを落とす", core.normalize_ip("203.0.113.10:8080") == "203.0.113.10")
    check("IPv6圧縮", core.normalize_ip("2001:0db8:0000:0000:0000:0000:0000:0001") == "2001:db8::1")
    check("不正なIPはNone", core.normalize_ip("999.1.1.1") is None)
    check("文字列でないものはNone", core.normalize_ip(123) is None)
    check("ハッシュは64桁hex", len(core.blocked_ip_hash("203.0.113.10")) == 64)
    check("CIDRはネットワークアドレスへ正規化",
          core.normalize_block_target("203.0.113.99/24") == "203.0.113.0/24")
    check("IPv4末尾ドットは前方一致へ正規化",
          core.normalize_block_target("203.0.113.") == "203.0.113.0/24"
          and core.normalize_block_target("203.0.") == "203.0.0.0/16")
    check("単一IP相当のCIDRは通常表記へ寄せる",
          core.normalize_block_target("203.0.113.10/32") == "203.0.113.10")
    check("広すぎるIPv4範囲は受け付けない",
          core.normalize_block_target("203.0.0.0/8") is None
          and core.normalize_block_target("203.") is None)
    check("広すぎるIPv6範囲は受け付けない",
          core.normalize_block_target("2001::/16") is None)


class FakeJsonRequest:
    def __init__(self, payload, cookies=None):
        self._payload = payload
        self.cookies = cookies or {}

    async def json(self):
        return self._payload


async def owner_api_cases():
    calls = []

    async def fake_worker_post(path, payload):
        calls.append((path, payload))
        return 200, {"ok": True, "site_public": True, "blocked_ips": [],
                     "ip_block_personal_exempt": False}

    async def fake_worker_get(path, params):
        calls.append((path, params))
        return 200, {"ok": True, "site_public": False,
                     "blocked_ips": [{"ip": BLOCKED_IP, "note": "テスト", "added_at": None}],
                     "ip_block_personal_exempt": True}

    orig_post, orig_get, orig_is_owner = (
        owner_router._worker_post, owner_router._worker_get, owner_router.is_owner)
    owner_router._worker_post = fake_worker_post
    owner_router._worker_get = fake_worker_get
    try:
        async def not_owner(req):
            return False

        owner_router.is_owner = not_owner
        resp = await owner_router.api_owner_access_control_update(
            FakeJsonRequest({"site_public": False}, {"choco_owner": "tok"}))
        check("非ownerはアクセス制限を変更できない（403）", resp.status_code == 403)
        resp = await owner_router.api_owner_access_control(
            FakeJsonRequest({}, {"choco_owner": "tok"}))
        check("非ownerはブロック一覧を読めない（403）", resp.status_code == 403)
        check("非ownerのときWorkerへ中継しない", calls == [])

        async def yes_owner(req):
            return True

        owner_router.is_owner = yes_owner
        resp = await owner_router.api_owner_access_control_update(
            FakeJsonRequest({"add_blocked_ip": {"ip": "999.1.1.1", "note": ""}},
                            {"choco_owner": "tok"}))
        check("不正なIPの追加は400", resp.status_code == 400)

        resp = await owner_router.api_owner_access_control_update(
            FakeJsonRequest({"add_blocked_ip": {"ip": "2001:0db8::0001", "note": "学校"}},
                            {"choco_owner": "tok"}))
        check("IP追加は正規化して中継される",
              isinstance(resp, dict) and resp.get("ok") is True
              and calls[-1][1]["add_blocked_ip"] == {"ip": "2001:db8::1", "note": "学校"})

        resp = await owner_router.api_owner_access_control_update(
            FakeJsonRequest({"add_blocked_ip": {"ip": "203.0.113.99/24", "note": "学校範囲"}},
                            {"choco_owner": "tok"}))
        check("前方一致範囲は正規化して中継される",
              isinstance(resp, dict) and resp.get("ok") is True
              and calls[-1][1]["add_blocked_ip"] == {"ip": "203.0.113.0/24", "note": "学校範囲"})

        resp = await owner_router.api_owner_access_control_update(
            FakeJsonRequest({"add_blocked_ip": {"ip": "203.0.0.0/8", "note": ""}},
                            {"choco_owner": "tok"}))
        check("広すぎる範囲の追加は400", resp.status_code == 400)

        resp = await owner_router.api_owner_access_control_update(
            FakeJsonRequest({"site_public": False, "ip_block_personal_exempt": True},
                            {"choco_owner": "tok"}))
        check("公開切替と例外切替が中継される",
              isinstance(resp, dict) and resp.get("ok") is True
              and calls[-1][1]["site_public"] is False
              and calls[-1][1]["ip_block_personal_exempt"] is True)

        resp = await owner_router.api_owner_access_control_update(
            FakeJsonRequest({"remove_blocked_ip": BLOCKED_IP}, {"choco_owner": "tok"}))
        check("ブロック解除が中継される",
              isinstance(resp, dict) and resp.get("ok") is True
              and calls[-1][1]["remove_blocked_ip"] == BLOCKED_IP)

        resp = await owner_router.api_owner_access_control(
            FakeJsonRequest({}, {"choco_owner": "tok"}))
        check("ownerは現在の設定を読める",
              resp["site_public"] is False and resp["blocked_ips"][0]["ip"] == BLOCKED_IP)
    finally:
        owner_router._worker_post = orig_post
        owner_router._worker_get = orig_get
        owner_router.is_owner = orig_is_owner


async def user_ip_cases():
    captured = {}

    async def fake_post(path, payload):
        captured["post"] = (path, payload)
        return 200, {"ok": True, "token": "t", "user": {"id": "u1", "name": "たろう", "level": 1}}

    async def fake_get(path, params):
        captured.setdefault("gets", []).append((path, params))
        return 200, {"ok": True, "user": {"id": "u1", "name": "たろう", "level": 1}}

    orig_post, orig_get = users._worker_post, users._worker_get
    users._worker_post = fake_post
    users._worker_get = fake_get
    users.clear_user_verify_cache()
    try:
        await users.worker_user_login("pw", ip=BLOCKED_IP)
        check("個人ログインで接続IPがWorkerへ渡る",
              captured["post"][1].get("ip") == BLOCKED_IP)
        user = await users.verify_user_token("tok1", ip=OTHER_IP)
        check("検証で接続IPがWorkerへ渡る",
              user is not None and captured["gets"][-1][1].get("ip") == OTHER_IP)
        await users.verify_user_token("tok1", ip=BLOCKED_IP)
        check("検証キャッシュ中はWorkerへ問い合わせない（KV書き込み抑制）",
              len(captured["gets"]) == 1)

        # 停止済み（Worker が検証403を返す）トークンは個人ユーザーとして
        # 扱われない。owner の停止操作時は検証キャッシュが消されるため、
        # 既存セッションでも次のリクエストから即座に無効になる。
        async def fake_get_forbidden(path, params):
            return 403, {"ok": False, "error": "invalid_token"}

        users._worker_get = fake_get_forbidden
        users.clear_user_verify_cache()
        check("停止済みアカウントの既存セッションは無効（検証403→None）",
              await users.verify_user_token("tok1", ip=BLOCKED_IP) is None)
    finally:
        users._worker_post = orig_post
        users._worker_get = orig_get
        users.clear_user_verify_cache()


def panel_source_cases():
    path = os.path.join(os.path.dirname(__file__), "..",
                        "templates/static/js/pages/page-settings.js")
    src = open(path, encoding="utf-8").read()
    check("確認ダイアログに共有IPの警告がある",
          "共有IP（学校など）の可能性があり" in src and "同じIPの全員がブロック" in src)
    check("同IPの他ユーザー数を数えて警告に含める",
          "countOtherUsersOnIp" in src and "他の個人ユーザーが ${others} 人います" in src)
    check("範囲指定の確認ダイアログに範囲全体の警告がある",
          "範囲内のすべてのIPアドレスがブロックされます" in src)
    check("ユーザー一覧に最終接続IPを表示する", "最終接続IP" in src)
    check("個人を切る本筋（アカウント停止）を案内する",
          "停止する」のが本筋" in src or "停止で切ってください" in src)


def main() -> int:
    normalize_cases()
    asyncio.run(middleware_cases())
    asyncio.run(owner_api_cases())
    asyncio.run(user_ip_cases())
    panel_source_cases()
    print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
