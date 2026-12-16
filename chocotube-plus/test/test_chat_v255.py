"""チャット既読機能 v2.55 の Render 側テスト（中継・フロント）。

検証すること:
- 中継 POST の action:"read" が Worker の /api/chat/read へ
  名前・既読位置・サーバー側資格を渡す
- 不正な upTo は400で Worker を呼ばない
- 通常の投稿中継は従来通り /api/chat へ行く
- フロント（chat.html）に既読表示・送信の実装がある

実行: python3 test/test_chat_v255.py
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
        def __init__(self, content=None, media_type=None, headers=None,
                     status_code=200):
            self.body = content if isinstance(content, bytes) \
                else (content or "").encode()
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
vip_stub = types.ModuleType("routers.vip")
vip_stub.OWNER_COOKIE_NAME = "choco_owner"
vip_stub.VIP_COOKIE_NAME = "choco_vip"


async def _role_free(_request):
    return "free"


vip_stub._role_of = _role_free
sys.modules["routers.users"] = users_stub
sys.modules["routers.vip"] = vip_stub

core_stub = types.ModuleType("core")
core_stub.parse_session_cookie = lambda _value: None
sys.modules["core"] = core_stub

import routers.chat as chat  # noqa: E402


class FakeRequest:
    def __init__(self, cookies=None, query_params=None, headers=None,
                 json_body=None):
        self.cookies = cookies or {}
        self.query_params = query_params or {}
        self.headers = headers or {}
        self._json_body = json_body

    async def body(self):
        return json.dumps(self._json_body).encode() \
            if self._json_body is not None else b""


def resp_json(resp):
    return json.loads(resp.body)


async def main():
    relayed = {}

    async def fake_relay_worker(method, params, body, path="/api/chat"):
        relayed["method"] = method
        relayed["body"] = body
        relayed["path"] = path
        return 200, {"ok": True, "updated": True}

    chat._relay_worker = fake_relay_worker
    chat._role_of = _role_free
    chat.current_user = _no_user

    resp = await chat.chat_relay_post(FakeRequest(json_body={
        "action": "read", "name": "じろう", "upTo": "1797386355025:abcd1234"}))
    check("既読中継は /api/chat/read へ行く",
          resp.status_code == 200 and relayed["path"] == "/api/chat/read")
    check("既読中継は名前と位置を渡す",
          relayed["body"].get("name") == "じろう"
          and relayed["body"].get("upTo") == "1797386355025:abcd1234")
    check("既読中継の応答をそのまま返す",
          resp_json(resp).get("updated") is True)

    relayed.clear()
    resp = await chat.chat_relay_post(FakeRequest(json_body={
        "action": "read", "name": "じろう", "upTo": "not-an-id"}))
    check("不正な upTo は400で Worker を呼ばない",
          resp.status_code == 400 and not relayed)

    relayed.clear()
    resp = await chat.chat_relay_post(FakeRequest(json_body={
        "name": "はなこ", "text": "こんにちは"}))
    check("通常投稿の中継は従来通り /api/chat",
          resp.status_code == 200 and relayed["path"] == "/api/chat"
          and relayed["body"].get("text") == "こんにちは")

    # フロント実装の存在確認
    html_path = os.path.join(os.path.dirname(__file__), "..",
                             "templates", "chat.html")
    with open(html_path, encoding="utf-8") as fh:
        html = fh.read()
    check("フロントに既読バッジがある", "read-badge" in html)
    check("フロントが既読位置を送る", "/api/chat/read" in html
          and "sendReadReceipt" in html)
    check("フロントが既読表示を更新する", "updateReadBadges" in html
          and "data.reads" in html)
    check("中継環境でも既読を送る", "action = 'read'" in html)


asyncio.run(main())
print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
