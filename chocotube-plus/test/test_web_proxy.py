"""v1.63 Webプロキシ別サービスの単体テスト。

検証すること:
- トークンの相互互換（本体発行 → 別サービス検証）、期限切れ・種別違い・
  レベル不足・改ざんの拒否
- 本体側の発行可否判定（未設定=デフォルトOFF、トグル、帯域ガード、
  プレミアム/owner限定）
- 別サービスの認証ゲート（未認証はページ・静的・/bare/v3/ 全て拒否、
  認証後はページに「本体サイトへ戻る」導線がある）
- /bare/v3/ の認証ゲート（詳細は test_bare_proxy.py）

実行: python3 test/test_web_proxy.py
"""

import asyncio
import importlib.util
import os
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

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


SECRET = "test-secret-for-unit-tests-only"
os.environ["WEB_PROXY_TOKEN_SECRET"] = SECRET
os.environ["WEB_PROXY_SERVICE_URL"] = "https://proxy.example.com"
os.environ["PROXY_TOKEN_SECRET"] = SECRET

from routers import web_proxy  # noqa: E402

# 別サービスのモジュールを読み込む（app.py / token_auth.py）。
PROXY_DIR = os.path.join(os.path.dirname(__file__), "..", "proxy-service")
sys.path.insert(0, PROXY_DIR)
import token_auth  # noqa: E402

spec = importlib.util.spec_from_file_location(
    "proxy_service_app", os.path.join(PROXY_DIR, "app.py"))
proxy_app_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy_app_module)

# ── トークン相互互換 ────────────────────────────────────────────────
entry = web_proxy.issue_entry_token(2)
payload = token_auth.verify_token(SECRET, entry, "entry")
check("本体発行トークンを別サービスが検証できる",
      payload is not None and payload["level"] == 2)
check("種別違い（entryをsessionとして）は拒否",
      token_auth.verify_token(SECRET, entry, "session") is None)
check("期限切れは拒否",
      token_auth.verify_token(SECRET, entry, "entry",
                              now=time.time() + 10000) is None)
check("シークレット違いは拒否",
      token_auth.verify_token("wrong-secret", entry, "entry") is None)
tampered = entry[:-2] + ("aa" if not entry.endswith("aa") else "bb")
check("改ざんトークンは拒否",
      token_auth.verify_token(SECRET, tampered, "entry") is None)
vip_entry = token_auth.issue_token(SECRET, "entry", 1, 300)
check("VIP=1は通過（v2.32で緩和）",
      token_auth.verify_token(SECRET, vip_entry, "entry") is not None)
general_entry = token_auth.issue_token(SECRET, "entry", 0, 300)
check("一般=0は拒否",
      token_auth.verify_token(SECRET, general_entry, "entry") is None)
check("入口TTLは5分のまま", web_proxy.ENTRY_TTL_SECONDS == 300
      and token_auth.ENTRY_TTL_SECONDS == 300)
check("セッションTTL・延命上限は従来通り",
      token_auth.SESSION_TTL_SECONDS == 3600
      and token_auth.SESSION_MAX_SECONDS == 12 * 3600)
owner_entry = web_proxy.issue_entry_token("owner")
check("ownerトークンは通過",
      token_auth.verify_token(SECRET, owner_entry, "entry") is not None)

# ── 本体側の発行可否判定 ────────────────────────────────────────────
import core  # noqa: E402


class FakeRequest:
    cookies = {}
    headers = {}
    client = None


def run_state(settings, level):
    async def fake_settings():
        return settings

    async def fake_level(request):
        return level

    orig_settings = core.get_site_settings
    orig_level = web_proxy._eligible_level
    core.get_site_settings = fake_settings
    web_proxy._eligible_level = fake_level
    try:
        return asyncio.run(web_proxy.web_proxy_state(FakeRequest()))
    finally:
        core.get_site_settings = orig_settings
        web_proxy._eligible_level = orig_level


base_settings = {"web_proxy_enabled": True, "bandwidth_mode": "normal",
                 "emergency": False, "bandwidth_guard": {"enabled": False}}
state = run_state(base_settings, 2)
check("有効化＋プレミアムで利用可能", state["available"] is True)
state = run_state({**base_settings, "web_proxy_enabled": False}, 2)
check("トグルOFFで停止", state["available"] is False and state["reason"] == "disabled")
# v1.66: 別アカウントで帯域が分離されたため、本体の帯域モードでは止めない
state = run_state({**base_settings, "bandwidth_mode": "limited"}, "owner")
check("帯域limitedでも利用可能（別アカウントで帯域分離済み）",
      state["available"] is True)
state = run_state({**base_settings, "emergency": True}, "owner")
check("緊急帯域保護でも利用可能（別アカウントで帯域分離済み）",
      state["available"] is True)
state = run_state(base_settings, None)
check("一般は対象外",
      state["available"] is False and state["reason"] == "not_eligible")

saved_url = os.environ.pop("WEB_PROXY_SERVICE_URL")
try:
    state = run_state(base_settings, "owner")
    check("環境変数未設定はデフォルトOFF（not_configured）",
          state["available"] is False and state["reason"] == "not_configured")
finally:
    os.environ["WEB_PROXY_SERVICE_URL"] = saved_url

# ── 別サービスの認証ゲート ──────────────────────────────────────────
from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(proxy_app_module.app, raise_server_exceptions=False)

resp = client.get("/healthz")
check("healthzは公開・設定済み表示",
      resp.status_code == 200 and resp.json()["configured"] is True)
resp = client.get("/")
check("未認証ページは401＋本体へ戻る導線",
      resp.status_code == 401 and "本体サイト" in resp.text)
resp = client.get("/sw.js")
check("未認証sw.jsは401", resp.status_code == 401)
resp = client.get("/static/vendor/scramjet/scramjet.js")
check("未認証の静的ファイルは401", resp.status_code == 401)
resp = client.get("/auth", params={"token": "invalid.token"})
check("不正トークンの/authは401＋再発行導線",
      resp.status_code == 401 and "/web-proxy" in resp.text)

entry = web_proxy.issue_entry_token(2)
resp = client.get("/auth", params={"token": entry}, follow_redirects=False)
check("正規トークンでセッションクッキー発行＋リダイレクト",
      resp.status_code == 302
      and "web_proxy_session=" in resp.headers.get("set-cookie", ""))
resp = client.get("/")
check("認証後ページ200＋戻るボタン＋URL欄",
      resp.status_code == 200 and "本体サイトへ戻る" in resp.text
      and "urlInput" in resp.text)
resp = client.get("/sw.js")
check("認証後sw.js200＋スコープ許可ヘッダー",
      resp.status_code == 200
      and resp.headers.get("service-worker-allowed") == "/")
resp = client.get("/static/vendor/scramjet/scramjet.wasm")
check("認証後wasm配信＋MIME",
      resp.status_code == 200
      and resp.headers.get("content-type", "").startswith("application/wasm"))
resp = client.get("/static/vendor/../app.py")
check("パストラバーサルは404", resp.status_code == 404)

# ── /bare/v3/ 認証ゲート ─────────────────────────────────────────────
resp = client.get("/bare/v3/", headers={
    "X-Bare-URL": "http://127.0.0.1:9/", "X-Bare-Headers": "{}"})
check("認証済みでもプライベート宛先は遮断（SSRF対策）",
      resp.status_code == 403)

anon = TestClient(proxy_app_module.app, raise_server_exceptions=False)
resp = anon.get("/bare/v3/", headers={
    "X-Bare-URL": "https://example.com/", "X-Bare-Headers": "{}"})
check("未認証/bare/v3/は401拒否", resp.status_code == 401)
resp = anon.get("/healthz")
check("healthzはbareモード表示", resp.json().get("mode") == "bare")

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
