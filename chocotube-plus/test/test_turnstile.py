"""v1.46 ログイン画面の Cloudflare Turnstile 検証の単体テスト。

Cloudflare の siteverify と Worker をフェイクに差し替え、実ネットワークに
出ずに検証する。

検証すること:
- Turnstile 未設定（シークレットなし）では従来通りログインできる
- 有効＋検証成功＋正しいパスワードでのみログイン処理へ進む
- 有効＋検証失敗では、正しいパスワードでも 403 で弾く
- 有効＋トークン欠落では 403 で弾く（siteverify は呼ばれない）
- 有効＋検証成功＋間違ったパスワードでは従来通り 401
- ログインページは有効なときだけウィジェット（サイトキー付き）を出す

実行: python3 test/test_turnstile.py （fastapi / httpx が必要）
"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

os.environ["LOGIN_PASSWORD"] = "test-login-pass"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import core  # noqa: E402
from routers import pages as pages_router  # noqa: E402

PASSED = []
FAILED = []


def check(name, cond):
    (PASSED if cond else FAILED).append(name)
    print(("PASS" if cond else "FAIL"), name)


class FakeResponse:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class FakeClient:
    """Worker と Turnstile siteverify の両方を装うフェイク HTTP クライアント。"""

    def __init__(self):
        self.turnstile_success = True
        self.siteverify_calls = []

    async def get(self, url, **kwargs):
        if url.endswith("/api/session/generation"):
            return FakeResponse(200, {"generation": 3})
        if url.endswith("/api/site-settings"):
            return FakeResponse(200, {})
        return FakeResponse(404, {})

    async def post(self, url, data=None, json=None, **kwargs):
        if "siteverify" in url:
            self.siteverify_calls.append(data or {})
            return FakeResponse(200, {"success": self.turnstile_success})
        if url.endswith("/api/stats/access"):
            return FakeResponse(200, {})
        return FakeResponse(404, {})


fake = FakeClient()


async def fake_get_client():
    return fake


core.get_client = fake_get_client

app = FastAPI()
app.include_router(pages_router.router)
client = TestClient(app)

SITE_KEY = "0xTESTSITEKEY000000000"
SECRET = "0xTESTSECRET0000000000"


def set_turnstile(enabled):
    core.TURNSTILE_SITE_KEY = SITE_KEY if enabled else ""
    core.TURNSTILE_SECRET = SECRET if enabled else ""
    pages_router._login_failures.clear()


def login(password, token=None):
    body = {"password": password}
    if token is not None:
        body["turnstile_token"] = token
    return client.post("/api/login", json=body)


def main():
    # 1. 未設定では従来通り（トークンなしでログインできる）
    set_turnstile(False)
    r = login("test-login-pass")
    check("未設定: トークンなしでログイン成功", r.status_code == 200 and r.json().get("ok"))
    check("未設定: siteverify は呼ばれない", fake.siteverify_calls == [])

    # 2. 有効＋検証成功＋正しいパスワード → ログイン成功
    set_turnstile(True)
    fake.turnstile_success = True
    fake.siteverify_calls.clear()
    r = login("test-login-pass", token="token-ok")
    check("有効: 検証成功でログイン成功", r.status_code == 200 and r.json().get("ok"))
    check(
        "有効: siteverify に secret と response が渡る",
        len(fake.siteverify_calls) == 1
        and fake.siteverify_calls[0].get("secret") == SECRET
        and fake.siteverify_calls[0].get("response") == "token-ok",
    )

    # 3. 有効＋検証失敗 → 正しいパスワードでも 403
    fake.turnstile_success = False
    r = login("test-login-pass", token="token-ng")
    check("有効: 検証失敗は 403 で弾く", r.status_code == 403 and not r.json().get("ok"))

    # 4. 有効＋トークン欠落 → 403（siteverify は呼ばれない）
    fake.turnstile_success = True
    fake.siteverify_calls.clear()
    r = login("test-login-pass")
    check("有効: トークン欠落は 403 で弾く", r.status_code == 403)
    check("有効: トークン欠落では siteverify を呼ばない", fake.siteverify_calls == [])

    # 5. 有効＋検証成功＋間違ったパスワード → 従来通り 401
    r = login("wrong-pass", token="token-ok")
    check("有効: 検証成功でもパスワード違いは 401", r.status_code == 401)

    # 6. ログインページのウィジェット表示
    set_turnstile(True)
    html = client.get("/login").text
    check(
        "有効: ページに cf-turnstile とサイトキーが出る",
        "cf-turnstile" in html and SITE_KEY in html,
    )
    set_turnstile(False)
    html = client.get("/login").text
    check("未設定: ページにウィジェットが出ない", "cf-turnstile" not in html)

    print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
