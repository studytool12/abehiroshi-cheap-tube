"""v1.72 ブラウザ／細部バグチェック回帰テスト。

検証すること:
- 簡易ブラウジング: リダイレクト先の特権ポート・認証情報付きURL拒否
  （入口チェックのすり抜け防止）、UTF-8 BOMの文字化け防止、
  取得先自身の /browse/... パスをプロキシ経由に書き換える、
  素材の空応答を200で返さない
- 本体: ?v= 無し静的ファイル（manifest等）を immutable にしない
- 別サービス: /auth 失敗制限キーが前段プロキシ共有IPにならない、
  SW受け皿がOPTIONSも受ける、x-forwarded-proto複数値でもSecure判定

実行: python3 test/test_browser_bugcheck_v172.py
"""

import asyncio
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


# ── 簡易ブラウジング ─────────────────────────────────────────────────
from routers import browse  # noqa: E402


async def _blocked(url):
    try:
        await browse._fetch_capped(url, None)
    except browse._BrowseBlocked:
        return True
    except Exception:
        return False
    return False


check("特権ポートへの接続を拒否（リダイレクト先でも同じ経路）",
      asyncio.run(_blocked("http://example.com:22/")))
check("認証情報付きURLへの接続を拒否",
      asyncio.run(_blocked("https://user:pass@example.com/")))
check("不正ポートURLを拒否",
      asyncio.run(_blocked("https://example.com:99999/")))
check("UTF-8 BOMが先頭に残らない",
      browse._decode_text(b"\xef\xbb\xbf<html>hi", "text/html") == "<html>hi")
check("取得先自身の /browse/ パスはプロキシ経由に書き換える",
      browse._rewrite_url("/browse/movies", "https://archive.org/", "nav")
      == "/browse/go?u=https%3A%2F%2Farchive.org%2Fbrowse%2Fmovies")
check("既にプロキシ経由のURLは二重書き換えしない",
      browse._rewrite_url("/browse/go?u=x", "https://a.jp/", "nav")
      == "/browse/go?u=x")

src = open(os.path.join(ROOT, "routers/browse.py"), encoding="utf-8").read()
check("素材の空応答は502（200で無言に欠けない）", "upstream_empty" in src)
check("回数制限の全消しリセットをしない", "_browse_rate.clear()" not in src)

main_src = open(os.path.join(ROOT, "main.py"), encoding="utf-8").read()
check("?v= 無し静的ファイルは immutable にしない",
      '"v=" in request.url.query' in main_src
      and "public, no-cache" in main_src)

browse_html = open(os.path.join(ROOT, "templates/browse.html"),
                   encoding="utf-8").read()
check("URL入力欄でiPadの自動修正を止める",
      browse_html.count('autocorrect="off"') >= 2)

# ── 別サービス ───────────────────────────────────────────────────────
spec = importlib.util.spec_from_file_location(
    "proxy_app_v172", os.path.join(ROOT, "proxy-service", "app.py"))
proxy_app = importlib.util.module_from_spec(spec)
sys.path.insert(0, os.path.join(ROOT, "proxy-service"))
spec.loader.exec_module(proxy_app)


class _Req:
    def __init__(self, peer, headers=None, scheme="http"):
        self.client = type("C", (), {"host": peer})()
        self.headers = headers or {}
        self.url = type("U", (), {"scheme": scheme})()


check("前段プロキシ経由ではCF-Connecting-IPを使う（共有IPで全員止まらない）",
      proxy_app._client_ip(_Req("10.0.0.1",
                                {"cf-connecting-ip": "203.0.113.9"}))
      == "203.0.113.9")
check("XFFは末尾から2番目（先頭は偽装可能なので使わない）",
      proxy_app._client_ip(_Req(
          "10.0.0.1", {"x-forwarded-for": "1.1.1.1, 198.51.100.7, 172.16.0.1"}))
      == "198.51.100.7")
check("直接接続では転送ヘッダーを信用しない",
      proxy_app._client_ip(_Req("8.8.8.8",
                                {"cf-connecting-ip": "203.0.113.9"}))
      == "8.8.8.8")
check("x-forwarded-proto複数値でもhttps判定",
      proxy_app._is_https(_Req("10.0.0.1",
                               {"x-forwarded-proto": "https, http"})))
check("httpではSecureにしない",
      not proxy_app._is_https(_Req("10.0.0.1",
                                   {"x-forwarded-proto": "http"})))

from fastapi.testclient import TestClient  # noqa: E402

pclient = TestClient(proxy_app.app, raise_server_exceptions=False)
resp = pclient.options("/~/sj/example.com/", follow_redirects=False)
check("SW受け皿はOPTIONSでも405生JSONを出さない",
      resp.status_code in (200, 401) and "detail" not in resp.text)

page = open(os.path.join(ROOT, "proxy-service/static/page.html"),
            encoding="utf-8").read()
check("タブごとのloading状態でバー消え残り防止",
      "tab.loading = true" in page and "tab.loading = false" in page
      and "setLoading(!!(tab && tab.loading" in page)
check("pendingNavはタブ紐付け（復元タブ上書き防止）",
      "pendingNav = { tabId: tab.id, raw }" in page
      and "tabs.length > before" in page)  # v1.78: 上限時は上書きしない
check("タブバー横スクロール位置を保持",
      "bar.scrollLeft = scrollLeft" in page and "scrollIntoView" in page)
check("数値・メール風入力を検索へ寄せる",
      "hostPart.includes" in page and "localhost" in page)
check("全消しに確認・パネルは遷移で閉じる",
      "confirm(" in page and '$("panel").classList.remove("show");\n  tab.pendingRestore' in page)
check("エラーカードは小さい画面でもスクロール可",
      "overflow-y:auto" in page)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
