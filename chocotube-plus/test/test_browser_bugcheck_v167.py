"""v1.67 ブラウザ／簡易ブラウジングのバグチェック回帰テスト。

検証すること:
- 簡易ブラウジング: Shift_JIS/EUC-JPページが文字化けしない
- 簡易ブラウジング: GETフォーム送信で宛先URLが消えない（hidden項目）
- 簡易ブラウジング: meta refresh がプロキシ内に留まる
- 簡易ブラウジング: srcset のURL中カンマ（CDN/data URI）で壊れない
- 簡易ブラウジング: 検索ワード入力が検索になる／ドメインはhttpsになる
- Bare: 接続候補がIPv4優先・上限付き
- Bare: 速度制限の待ちが際限なく伸びない／使用量が取れる
- 別サービス: /usage はセッション必須、405でも生JSONを出さない
- bare-transport: 非JSONエラー（502等）でも落ちない
- 閲覧ページ: タブ復元・検索エンジン選択・ブックマーク並び替え・
  使用量表示・iPadズーム対策・初期URLの消去がある

実行: python3 test/test_browser_bugcheck_v167.py
"""

import asyncio
import importlib.util
import os
import sys
import time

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


# ── 簡易ブラウジング ────────────────────────────────────────────────
from routers import browse  # noqa: E402

sjis_html = "<html><head><title>日本語</title></head><body>こんにちは世界</body></html>"
check("Shift_JIS（Content-Type指定）が文字化けしない",
      "こんにちは世界" in browse._decode_text(
          sjis_html.encode("cp932"), "text/html; charset=Shift_JIS"))
meta_html = ('<html><head><meta charset="euc-jp"><title>x</title></head>'
             "<body>日本語テスト</body></html>")
check("EUC-JP（meta charset）が文字化けしない",
      "日本語テスト" in browse._decode_text(
          meta_html.encode("euc_jp"), "text/html"))
check("UTF-8はそのまま読める",
      "こんにちは" in browse._decode_text(
          "<body>こんにちは</body>".encode("utf-8"), "text/html"))

rw = browse._BrowseRewriter("https://example.com/search")
rw.feed('<form action="/find" method="get">'
        '<input type="text" name="q"><input type="submit"></form>')
out = rw.result()
check("GETフォームに宛先のhidden項目が入る",
      '<input type="hidden" name="u" value="https://example.com/find">' in out)
check("フォームactionはプロキシ経由になる",
      'action="/browse/go?u=https%3A%2F%2Fexample.com%2Ffind"' in out)

rw = browse._BrowseRewriter("https://example.com/page")
rw.feed('<form><input name="q"></form>')
check("action無しフォームは現在ページ宛てのhidden項目が入る",
      'value="https://example.com/page"' in rw.result())

rw = browse._BrowseRewriter("https://example.com/")
rw.feed('<meta http-equiv="refresh" content="0; url=/next">')
check("meta refreshがプロキシ内に留まる",
      "/browse/go?u=https%3A%2F%2Fexample.com%2Fnext" in rw.result())

srcset = browse._rewrite_srcset(
    "https://cdn.example.com/w_100,h_100/a.jpg 1x, "
    "https://cdn.example.com/w_200,h_200/a.jpg 2x",
    "https://example.com/")
check("srcsetのURL中カンマで壊れない",
      srcset.count("/browse/res?u=") == 2 and "w_100%2Ch_100" in srcset
      and srcset.endswith("2x"))
srcset = browse._rewrite_srcset(
    "data:image/png;base64,iVBORw0KGgo= 1x, /img/b.png 2x",
    "https://example.com/")
check("srcsetのdata URIが壊れない",
      "data:image/png;base64,iVBORw0KGgo= 1x" in srcset
      and "/browse/res?u=https%3A%2F%2Fexample.com%2Fimg%2Fb.png 2x" in srcset)

target, err = browse._normalize_target("天気 明日", "abehiroshi-cheap.onrender.com")
check("検索ワードは検索URLになる",
      err is None and target.startswith("https://duckduckgo.com/?q="))
target, err = browse._normalize_target("example.com/path", None)
check("ドメイン入力はhttpsになる", target == "https://example.com/path")
target, err = browse._normalize_target("//example.com/x", None)
check("//始まりもhttpsになる", target == "https://example.com/x")
target, err = browse._normalize_target("https://example.com/", "example.com")
check("自サイトは拒否される", target is None and err is not None)

# ── Bareサーバー ────────────────────────────────────────────────────
SECRET = "test-only-secret-for-v167"
os.environ["PROXY_TOKEN_SECRET"] = SECRET
PROXY_DIR = os.path.join(ROOT, "proxy-service")
sys.path.insert(0, PROXY_DIR)
import bare  # noqa: E402
import token_auth  # noqa: E402


async def _resolve_literal():
    return await bare._resolve_and_validate("93.184.216.34", 443)


os.environ["BARE_ALLOW_PRIVATE_FOR_TESTS"] = "1"
check("IPリテラル宛先が候補になる",
      asyncio.run(_resolve_literal()) == ["93.184.216.34"])
del os.environ["BARE_ALLOW_PRIVATE_FOR_TESTS"]


async def _resolve_private():
    try:
        await bare._resolve_and_validate("127.0.0.1", 80)
        return False
    except bare.BareError as e:
        return e.status == 403


check("プライベート宛先は403で遮断される", asyncio.run(_resolve_private()))

with open(os.path.join(PROXY_DIR, "bare.py"), encoding="utf-8") as f:
    bare_py = f.read()
check("接続候補はIPv4優先", 'seen.sort(key=lambda text: 1 if ":" in text else 0)'
      in bare_py)
check("接続候補に上限がある", "result = seen[:6]" in bare_py)
check("同時接続の既定が256（v2.32緩和）", '_env_int("BARE_CONCURRENCY", 256, 1)' in bare_py)


async def _throttle_wait_bounded():
    os.environ["BARE_BANDWIDTH_KBPS"] = "64"  # 64KB/s
    limiter = bare._Limiter()
    start = time.monotonic()
    # 大量の負債を作っても1回の待ちは約3秒で頭打ちになる
    for _ in range(50):
        limiter._tokens -= 1024 * 1024
    await limiter.throttle(1024)
    elapsed = time.monotonic() - start
    del os.environ["BARE_BANDWIDTH_KBPS"]
    return elapsed


elapsed = asyncio.run(_throttle_wait_bounded())
check(f"速度制限の待ちが頭打ちになる（実測{elapsed:.1f}秒）", elapsed < 4.0)

usage = bare.limiter.usage()
check("使用量が取得できる",
      usage["limit_bytes"] == 4500 * 1024 * 1024 and usage["used_bytes"] >= 0)

# ── 別サービス ──────────────────────────────────────────────────────
spec = importlib.util.spec_from_file_location(
    "proxy_service_app_v167", os.path.join(PROXY_DIR, "app.py"))
proxy_app_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy_app_module)

from fastapi.testclient import TestClient  # noqa: E402

anon = TestClient(proxy_app_module.app, base_url="https://proxy.test")
resp = anon.get("/usage")
check("未認証の/usageは401", resp.status_code == 401)
resp = anon.post("/")
check("405でもdetail生JSONを出さない",
      resp.status_code == 405 and "detail" not in resp.text)
resp = anon.post("/bare/v3/")
check("bareへのPOSTは認証で401（オープンプロキシにならない）",
      resp.status_code == 401)

client = TestClient(proxy_app_module.app, base_url="https://proxy.test")
entry = token_auth.issue_token(SECRET, "entry", "owner", 300)
resp = client.get("/auth", params={"token": entry}, follow_redirects=False)
check("認証できる", resp.status_code == 302)
resp = client.get("/usage")
check("認証済みは使用量が見える",
      resp.status_code == 200 and resp.json().get("ok") is True
      and "used_bytes" in resp.json())

# ── クライアント側 ──────────────────────────────────────────────────
with open(os.path.join(PROXY_DIR, "static/vendor/bare/index.mjs"),
          encoding="utf-8") as f:
    bare_js = f.read()
check("bare-transportが非JSONエラーでも落ちない",
      "GATEWAY_ERROR" in bare_js)

with open(os.path.join(PROXY_DIR, "static/page.html"), encoding="utf-8") as f:
    page = f.read()
for label, needle in [
    ("タブ復元", "restoreTabs"),
    ("タブ保存", "sjTabs"),
    ("検索エンジン選択", 'id="searchSel"'),
    ("ブックマーク並び替え", "上へ"),
    ("使用量表示", 'id="usageInfo"'),
    ("iPadズーム対策（16px）", "font-size:16px"),
    ("初期URLの消去", "history.replaceState"),
    ("画面復帰時の延命", "visibilitychange"),
    ("全画面許可", "allowFullscreen"),
]:
    check(f"閲覧ページに{label}がある", needle in page)

with open(os.path.join(ROOT, "templates/browse.html"), encoding="utf-8") as f:
    browse_html = f.read()
check("/browseの簡易ブラウジングが検索ワード対応を案内する",
      "URLまたは検索ワード" in browse_html)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
