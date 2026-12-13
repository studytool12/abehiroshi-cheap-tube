"""v1.71 セキュリティ修正の回帰テスト。

- ログインCookie署名（偽装拒否・世代・期限・旧形式の移行期限）
- X-Forwarded-For 信頼境界（先頭偽装を信用しない）
- 簡易ブラウザ DNS TOCTOU（検証済みIPへ直接接続する構造）
- 学校NAT向けレート制限の分離（利用者単位＋全体上限）
- キャッシュ境界（Set-Cookie/APIエラー/静的404は no-store）
実行: python3 test/test_security_v171.py
"""
import asyncio
import os
import sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)
os.environ["SESSION_COOKIE_SECRET"] = "test-only-signing-secret"

passed = 0
failed = 0


def check(name, cond):
    global passed, failed
    if cond:
        passed += 1
        print(f"PASS {name}")
    else:
        failed += 1
        print(f"FAIL {name}")


import core  # noqa: E402

NOW = 1_800_000_000.0

# ── 署名Cookie ──────────────────────────────────────────────────────
cookie = core.make_session_cookie(3, now=NOW)
check("署名Cookieを検証できる", core.parse_session_cookie(cookie, now=NOW) == (3, False))
tampered = cookie[:-1] + ("0" if cookie[-1] != "0" else "1")
check("署名改ざんを拒否", core.parse_session_cookie(tampered, now=NOW) is None)
check("世代の書き換えを拒否",
      core.parse_session_cookie(cookie.replace(":3:", ":4:", 1), now=NOW) is None)
check("期限切れを拒否",
      core.parse_session_cookie(cookie, now=NOW + core.SESSION_COOKIE_MAX_AGE + 1) is None)
check("無署名の固定文字列は移行期限後に拒否",
      core.parse_session_cookie("choco_session_ok:3", now=core._LEGACY_COOKIE_UNTIL_DEFAULT + 1) is None)
check("無署名は移行期限内だけ旧形式として受け付ける",
      core.parse_session_cookie("choco_session_ok:3", now=core._LEGACY_COOKIE_UNTIL_DEFAULT - 1) == (3, True))
check("形式不明を拒否", core.parse_session_cookie("choco_session_ok:3:999:deadbeef", now=NOW) is None)
check("空を拒否", core.parse_session_cookie("", now=NOW) is None)


# ── XFF 信頼境界 ────────────────────────────────────────────────────
class FakeClient:
    def __init__(self, host):
        self.host = host


class FakeRequest:
    def __init__(self, peer, headers=None, cookies=None):
        self.client = FakeClient(peer) if peer else None
        self.headers = headers or {}
        self.cookies = cookies or {}


# Render経由: 接続元はプライベート、XFFは [偽装, 実IP, CFエッジ]
req = FakeRequest("10.21.157.68", {
    "x-forwarded-for": "1.2.3.4, 203.0.113.9, 104.22.17.40",
    "cf-connecting-ip": "203.0.113.9",
})
check("CF-Connecting-IPを実IPとして使う", core.client_ip_from(req) == "203.0.113.9")
req = FakeRequest("10.21.157.68", {
    "x-forwarded-for": "1.2.3.4, 203.0.113.9, 104.22.17.40",
})
check("CF無しでもXFF先頭（偽装）を使わない", core.client_ip_from(req) == "203.0.113.9")
req = FakeRequest("10.0.0.5", {"x-forwarded-for": "203.0.113.9"})
check("玄関プロキシの単一XFFは使う", core.client_ip_from(req) == "203.0.113.9")
req = FakeRequest("198.51.100.7", {
    "x-forwarded-for": "1.2.3.4", "cf-connecting-ip": "1.2.3.4",
})
check("直接接続では転送ヘッダーを信用しない", core.client_ip_from(req) == "198.51.100.7")


# ── 簡易ブラウザ: 解決と検証 ────────────────────────────────────────
from routers import browse  # noqa: E402


async def resolve_checks():
    check("プライベートIPリテラルを拒否", await browse._resolve_safe("127.0.0.1") == [])
    check("メタデータIPを拒否", await browse._resolve_safe("169.254.169.254") == [])
    check("localhostを拒否", await browse._resolve_safe("localhost") == [])
    check("公開IPリテラルはそのまま", await browse._resolve_safe("93.184.216.34") == ["93.184.216.34"])


asyncio.run(resolve_checks())

src = open(os.path.join(ROOT, "routers/browse.py"), encoding="utf-8").read()
check("検証済みIPへ直接接続する（pinned）", "copy_with(host=pinned_host)" in src)
check("SNIは本来のホスト名", '"sni_hostname": ascii_host' in src)
check("環境プロキシを使わない", "trust_env=False" in src)

# ── 学校NAT: 利用者単位＋全体上限 ───────────────────────────────────
browse._browse_rate.clear()
req_a = FakeRequest("10.0.0.1", {"user-agent": "iPad A"}, {"choco_vip": "shared"})
req_b = FakeRequest("10.0.0.1", {"user-agent": "iPad B"}, {"choco_vip": "shared"})
# 同じIP・同じ共有トークンでも端末が違えばキーが分かれる
check("同一IPでも利用者キーが分かれる", browse._rate_key(req_a) != browse._rate_key(req_b))
browse._browse_rate.clear()
limited_at = None
for i in range(browse._BROWSE_RATE_MAX + 5):
    if browse._rate_limited("user-a", "nav"):
        limited_at = i
        break
check("利用者単位の上限で止まる", limited_at == browse._BROWSE_RATE_MAX)
check("別利用者は巻き込まれない", browse._rate_limited("user-b", "nav") is False)

# ── キャッシュ境界・本体統合 ────────────────────────────────────────
import main  # noqa: E402


async def _fake_settings():
    return {"site_public": True, "blocked_ip_hashes": [],
            "blocked_ip_prefix_hashes": [], "bandwidth_mode": "normal",
            "emergency": False, "web_proxy_enabled": False}


async def _fake_generation():
    return 3


core.get_site_settings = _fake_settings
core.get_session_generation = _fake_generation
main.core.get_site_settings = _fake_settings

from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(main.app, raise_server_exceptions=False)
# 偽装Cookie（無署名・移行期限を過ぎた想定は環境変数で再現）
os.environ["SESSION_LEGACY_COOKIE_UNTIL"] = "0"
client.cookies.set("choco_auth", "choco_session_ok:3")
resp = client.get("/api/nonexistent", follow_redirects=False)
check("偽装Cookieは401", resp.status_code == 401)
check("APIエラーはno-store", resp.headers.get("cache-control") == "no-store")
resp = client.get("/", follow_redirects=False)
check("偽装Cookieはログインへ", resp.status_code in (302, 307))
del os.environ["SESSION_LEGACY_COOKIE_UNTIL"]

# 正規の署名Cookie（世代3）は通る
client.cookies.set("choco_auth", core.make_session_cookie(3))
resp = client.get("/api/nonexistent", follow_redirects=False)
check("署名Cookieは認証を通る（404になる）", resp.status_code == 404)

# 世代違い（強制ログアウト後）は拒否
client.cookies.set("choco_auth", core.make_session_cookie(2))
resp = client.get("/api/nonexistent", follow_redirects=False)
check("旧世代Cookieは拒否（強制ログアウト有効）", resp.status_code == 401)

# 静的404は長期キャッシュさせない
client.cookies.clear()
resp = client.get("/static/nonexistent-xyz.js", follow_redirects=False)
check("静的404はno-store", resp.headers.get("cache-control") == "no-store")

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
