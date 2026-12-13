"""v1.65 ブラウジング＋Webプロキシ一体化と表示不具合修正のテスト。

検証すること:
- bare-transport がセッションCookieを送る設定になっている
  （credentials: "omit" だと全リクエスト401で閲覧できない回帰防止）
- Service Worker スクリプトに keepalive / ルーティング自己診断がある
- /~/sj/ 配下へ直接来た場合に生の404 JSONではなく案内ページが返る
  （未認証は401の案内ページ）
- 存在しないパスでも {"detail":"Not Found"} を返さない
- /auth が閲覧先URL(u)を引き継ぎ、不正な値は捨てる
- 閲覧ページに統合ブラウザUI（タブ・履歴・ブックマーク・テーマ・
  本体へ戻る導線）がある
- 本体の /browse 画面に高機能ブラウザ入口があり、サイドバー入口が
  一本化されている

実行: python3 test/test_browser_unified.py
"""

import importlib.util
import os
import sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)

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


SECRET = "test-only-secret-for-browser-unified"
os.environ["PROXY_TOKEN_SECRET"] = SECRET

PROXY_DIR = os.path.join(ROOT, "proxy-service")
sys.path.insert(0, PROXY_DIR)
import token_auth  # noqa: E402

spec = importlib.util.spec_from_file_location(
    "proxy_service_app_unified", os.path.join(PROXY_DIR, "app.py"))
proxy_app_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy_app_module)

from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(proxy_app_module.app, base_url="https://proxy.test")

# ── bare-transport のCookie送信 ─────────────────────────────────────
with open(os.path.join(PROXY_DIR, "static/vendor/bare/index.mjs"),
          encoding="utf-8") as f:
    bare_js = f.read()
check("bare-transport が same-origin credentials でCookieを送る",
      'credentials: "same-origin"' in bare_js)
check("bare-transport に credentials omit が残っていない",
      'credentials: "omit"' not in bare_js)

# ── Service Worker ──────────────────────────────────────────────────
entry = token_auth.issue_token(SECRET, "entry", "owner", 300)
resp = client.get("/auth", params={"token": entry}, follow_redirects=False)
check("認証でセッションが発行される", resp.status_code == 302)

resp = client.get("/sw.js")
check("SWスクリプトに keepalive 処理がある", "keepalive" in resp.text)
check("SWスクリプトにルーティング自己診断がある", "sjCheckPrefix" in resp.text)
check("SWスクリプトにバージョン表記がある（更新検知用）",
      "service worker v2" in resp.text)

# ── /~/sj/ フォールバック ───────────────────────────────────────────
resp = client.get("/~/sj/abc/def/https%3A%2F%2Fexample.com%2F")
check("/~/sj/ 直接アクセスは案内ページ（生404ではない）",
      resp.status_code == 200 and "ページを準備しています" in resp.text
      and "detail" not in resp.text)
check("案内ページに本体へ戻る導線がある",
      "本体サイトへ戻る" in resp.text and "入り直す" in resp.text)

anon = TestClient(proxy_app_module.app, base_url="https://proxy.test")
resp = anon.get("/~/sj/abc/def/https%3A%2F%2Fexample.com%2F")
check("未認証の /~/sj/ は401案内ページ",
      resp.status_code == 401 and "ログインが必要です" in resp.text)

# ── 404ハンドラ ─────────────────────────────────────────────────────
resp = client.get("/no-such-page")
check("存在しないパスでも detail Not Found を返さない",
      resp.status_code == 404 and "detail" not in resp.text
      and "ページが見つかりません" in resp.text)
resp = client.get("/bare/nope")
check("bare配下の404は日本語JSON",
      resp.status_code == 404 and "detail" not in resp.text
      and "見つかりません" in resp.text)

# ── /auth のURL引き継ぎ ─────────────────────────────────────────────
entry = token_auth.issue_token(SECRET, "entry", 2, 300)
resp = client.get("/auth", params={"token": entry, "u": "example.com"},
                  follow_redirects=False)
check("/auth が閲覧先URLを引き継ぐ",
      resp.status_code == 302
      and resp.headers.get("location") == "/?u=example.com")
entry = token_auth.issue_token(SECRET, "entry", 2, 300)
resp = client.get("/auth", params={"token": entry, "u": "a" * 3000},
                  follow_redirects=False)
check("長すぎるURLは捨ててトップへ",
      resp.status_code == 302 and resp.headers.get("location") == "/")
entry = token_auth.issue_token(SECRET, "entry", 2, 300)
resp = client.get("/auth", params={"token": entry, "u": "x\ny"},
                  follow_redirects=False)
check("制御文字入りURLは捨てる",
      resp.status_code == 302 and resp.headers.get("location") == "/")

# ── 統合ブラウザUI ──────────────────────────────────────────────────
resp = client.get("/")
page = resp.text
for label, needle in [
    ("タブバー", 'id="tabBar"'),
    ("アドレスバー", 'id="urlInput"'),
    ("戻るボタン", 'id="backNavBtn"'),
    ("進むボタン", 'id="fwdNavBtn"'),
    ("再読み込みボタン", 'id="reloadBtn"'),
    ("履歴ボタン", 'id="historyBtn"'),
    ("ブックマークボタン", 'id="bookmarkBtn"'),
    ("テーマ切替", 'id="themeSel"'),
    ("ショートカット", 'id="shortcutGrid"'),
    ("本体へ戻る導線", "本体サイトへ戻る"),
    ("履歴の永続化", "sjHistory"),
    ("ブックマークの永続化", "sjBookmarks"),
    ("SW復帰時の再初期化", "swrevive"),
    ("ルーティング自己診断", "sjCheckPrefix"),
    ("エラー案内", 'id="errorOverlay"'),
]:
    check(f"閲覧ページに{label}がある", needle in page)

# ── 本体側の一体化 ──────────────────────────────────────────────────
with open(os.path.join(ROOT, "templates/browse.html"), encoding="utf-8") as f:
    browse_html = f.read()
check("/browse に高機能ブラウザ入口がある",
      'id="webProxyForm"' in browse_html and "高機能ブラウザ" in browse_html)
check("/browse に簡易ブラウジングも残っている",
      "簡易ブラウジング" in browse_html and 'action="/browse/go"' in browse_html)
check("/browse が利用可否を表示する",
      "/api/web-proxy/status" in browse_html)

with open(os.path.join(ROOT, "templates/base.html"), encoding="utf-8") as f:
    base_html = f.read()
check("サイドバーのWebプロキシ単独入口は統合され消えている",
      "webProxyNavLink" not in base_html)
check("サイドバーのブラウジング入口は残っている",
      'href="/browse"' in base_html)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
