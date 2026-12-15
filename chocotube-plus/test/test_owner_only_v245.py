"""v2.45 OWNER_ONLY（サービス単位の owner 専用フラグ）の単体テスト。

検証すること:
- OWNER_ONLY 有効時は KV の site_public=True でも非公開扱いになり、
  一般・個人ログイン（例外オン含む）は閲覧不可、owner のみ閲覧可
- OWNER_ONLY 有効時でも許可パス（/login・/api/login・静的・/health・
  /version・公開 videoinfo）には到達できる（締め出し防止）
- OWNER_ONLY 未設定／無効値では従来通り（公開なら通る、IPブロックと
  個人アカウント例外の挙動も変わらない）

実行: python3 test/test_owner_only_v245.py
"""

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from starlette.requests import Request
from starlette.responses import Response

import core
import main as main_module
import routers.users as users
import routers.vip as vip

PASSED = []
FAILED = []


def check(name, cond):
    (PASSED if cond else FAILED).append(name)
    print(("PASS" if cond else "FAIL"), name)


BLOCKED_IP = "203.0.113.10"
OTHER_IP = "198.51.100.7"


def make_request(path="/", ip=OTHER_IP):
    headers = [(b"x-forwarded-for", ip.encode())] if ip else []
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
                         owner_only=None):
    async def fake_settings():
        return settings

    async def fake_is_owner(req):
        return owner

    async def fake_current_user(req):
        return personal

    orig_settings = core.get_site_settings
    orig_is_owner = vip.is_owner
    orig_current_user = users.current_user
    orig_env = os.environ.get("OWNER_ONLY")
    core.get_site_settings = fake_settings
    vip.is_owner = fake_is_owner
    users.current_user = fake_current_user
    if owner_only is None:
        os.environ.pop("OWNER_ONLY", None)
    else:
        os.environ["OWNER_ONLY"] = owner_only
    try:
        mw = main_module.AccessControlMiddleware(app=None)

        async def call_next(req):
            return Response("ok", status_code=200)

        resp = await mw.dispatch(request, call_next)
        return resp.status_code
    finally:
        core.get_site_settings = orig_settings
        vip.is_owner = orig_is_owner
        users.current_user = orig_current_user
        if orig_env is None:
            os.environ.pop("OWNER_ONLY", None)
        else:
            os.environ["OWNER_ONLY"] = orig_env


def settings(public=True, blocked=(), exempt=False):
    exact_hashes = [
        core.blocked_ip_hash(core.normalize_block_target(t)) for t in blocked
    ]
    return {
        "site_public": public,
        "blocked_ip_hashes": exact_hashes,
        "blocked_ip_prefix_hashes": [],
        "ip_block_personal_exempt": exempt,
    }


async def cases():
    personal = {"id": "u1", "name": "たろう", "level": 2}

    # ── OWNER_ONLY 有効 ──
    for value in ("1", "true", "TRUE", "yes", "on", " 1 "):
        check(f"OWNER_ONLY={value!r} は公開設定でも一般を弾く",
              await run_middleware(settings(), make_request(),
                                   owner_only=value) == 403)
    check("OWNER_ONLY 有効時は個人ログインでも閲覧不可",
          await run_middleware(settings(exempt=True), make_request(),
                               personal=personal, owner_only="1") == 403)
    check("OWNER_ONLY 有効時はブロックIP＋例外オン＋個人ログインでも不可",
          await run_middleware(settings(blocked=(BLOCKED_IP,), exempt=True),
                               make_request(ip=BLOCKED_IP),
                               personal=personal, owner_only="1") == 403)
    check("OWNER_ONLY 有効時も owner は閲覧できる",
          await run_middleware(settings(), make_request(),
                               owner=True, owner_only="1") == 200)
    check("OWNER_ONLY 有効時も owner はブロックIPから閲覧できる",
          await run_middleware(settings(blocked=(BLOCKED_IP,)),
                               make_request(ip=BLOCKED_IP),
                               owner=True, owner_only="1") == 200)
    for path in ("/login", "/api/login", "/static/js/app.js", "/health",
                 "/healthz", "/version", "/settings",
                 "/api/videoinfo/dQw4w9WgXcQ"):
        check(f"OWNER_ONLY 有効時も {path} に到達できる",
              await run_middleware(settings(), make_request(path=path),
                                   owner_only="1") == 200)
    check("OWNER_ONLY 有効時はAPIも403",
          await run_middleware(settings(), make_request(path="/api/search"),
                               owner_only="1") == 403)

    # ── OWNER_ONLY 未設定／無効値（従来通り） ──
    check("未設定・公開・ブロックなしは通る",
          await run_middleware(settings(), make_request()) == 200)
    check("未設定・公開・個人ログインなしでも通る",
          await run_middleware(settings(exempt=True), make_request()) == 200)
    for value in ("0", "false", "no", "off", "", "2"):
        check(f"OWNER_ONLY={value!r} は無効で従来通り通る",
              await run_middleware(settings(), make_request(),
                                   owner_only=value) == 200)
    check("未設定・非公開は従来通り一般不可",
          await run_middleware(settings(public=False), make_request()) == 403)
    check("未設定・非公開でも owner は通る",
          await run_middleware(settings(public=False), make_request(),
                               owner=True) == 200)
    check("未設定・ブロックIPは従来通り403",
          await run_middleware(settings(blocked=(BLOCKED_IP,)),
                               make_request(ip=BLOCKED_IP)) == 403)
    check("未設定・例外オン＋個人ログインはブロックIPから通る（従来通り）",
          await run_middleware(settings(blocked=(BLOCKED_IP,), exempt=True),
                               make_request(ip=BLOCKED_IP),
                               personal=personal) == 200)
    check("未設定でも許可パスは通る",
          await run_middleware(settings(public=False),
                               make_request(path="/login")) == 200)


def main() -> int:
    asyncio.run(cases())
    print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
