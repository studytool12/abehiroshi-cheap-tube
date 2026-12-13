"""v1.77 ブラウザ／細部バグ・404徹底チェック回帰テスト。

検証すること:
- 簡易ブラウジング: SRI integrity・meta CSP除去（CSS無地化防止）、
  未閉じstyle/titleの消失防止、frame書き換え、案内バーの誤挿入防止
  （frameset/コメント内body/DOCTYPE前）、SVG a xlink:href、
  image-set文字列形式、レート制限で全体枠を焼かない、末尾ドット
  自ホスト拒否、charset単一引用符、応答charset保持、取得全体期限
- 本体: chat/uowtube/run-3 のfavicon・DOCTYPE参照切れ修正、
  入口画面の二重送信防止、status API no-store
- 別サービス: 月間上限の事前チェック（真っ白防止）、chunked読みの
  ボディタイムアウト、405 Allow引き継ぎ、401/404 no-store、
  apple-touch-icon、vendorのsourceMappingURL除去
- 閲覧ページ: SW受け皿カウンタの成功時クリア、背景タブエラー再表示、
  ホームタブ保存、無効ボタン、復元時ローディング、?u=重複防止

実行: python3 test/test_browser_bugcheck_v177.py
"""

import asyncio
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


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read()


from routers import browse  # noqa: E402


def rewrite(html, base="https://example.com/dir/page.html"):
    rw = browse._BrowseRewriter(base)
    rw.feed(html)
    rw.close()
    return rw.result()


# ── 簡易ブラウジング ─────────────────────────────────────────────────
out = rewrite('<link rel="stylesheet" href="/a.css" integrity="sha384-xyz">')
check("SRI integrityを落とす（CSS無地化防止）", "integrity" not in out
      and "/browse/res?u=" in out)

out = rewrite('<meta http-equiv="Content-Security-Policy" '
              'content="default-src \'none\'"><p>hi</p>')
check("meta CSPを落とす", "Content-Security-Policy" not in out
      and "hi" in out)
out = rewrite('<meta http-equiv="content-security-policy" content="x" />')
check("自己終了meta CSPも落とす", "content-security-policy" not in out)

out = rewrite("<style>.a{background:url(/x.png)}")
check("未閉じstyleの中身が消えない", ".a{" in out and "/browse/res?u=" in out)
out = rewrite("<title>abc")
check("未閉じtitleの中身が消えない", "abc" in out)

out = rewrite('<frameset><frame src="/menu.html"></frameset>')
check("frame srcを書き換える", "/browse/go?u=" in out
      and 'src="/menu.html"' not in out)

bar = browse._inject_bar(
    "<!DOCTYPE html><html><frameset><frame></frameset></html>",
    "https://example.com/")
check("framesetに案内バーを入れない", "プロキシ経由で表示中" not in bar)
bar = browse._inject_bar(
    "<html><!-- <body> --><body><p>x</p></body></html>",
    "https://example.com/")
check("コメント内bodyに誤挿入しない",
      bar.index("プロキシ経由で表示中") > bar.index("-->"))
bar = browse._inject_bar("<!DOCTYPE html><p>x</p>", "https://example.com/")
check("DOCTYPEより前にバーを入れない", bar.startswith("<!DOCTYPE html>"))

out = rewrite('<svg><a xlink:href="https://other.example/x">y</a></svg>')
check("SVG a xlink:hrefを書き換える", "/browse/go?u=" in out)

css = browse._rewrite_css_urls(
    'a{background:image-set("a.png" 1x, url(b.png) 2x)}',
    "https://example.com/dir/")
check("image-set文字列形式を書き換える",
      css.count("/browse/res?u=") == 2 and '"a.png"' not in css)
css = browse._rewrite_css_urls(
    'a{background:image-set(url(a.png) type("image/png"))}',
    "https://example.com/dir/")
check("image-setのtype()文字列は触らない", 'type("image/png")' in css)

# レート制限: 個人枠で弾かれた分が全体枠を消費しない
browse._browse_rate.clear()
for _ in range(browse._BROWSE_RATE_MAX):
    assert not browse._rate_limited("user-a", "nav")
global_before = browse._browse_rate[("__global__", "nav")][0]
for _ in range(5):
    assert browse._rate_limited("user-a", "nav")
check("制限中の連打で全体枠が減らない",
      browse._browse_rate[("__global__", "nav")][0] == global_before)
browse._browse_rate.clear()

target, err = browse._normalize_target(
    "https://abehiroshi-cheap.onrender.com./browse/go?u=x",
    "abehiroshi-cheap.onrender.com")
check("末尾ドット自ホストを拒否", target is None and err)
check("末尾ドットlocalhostを拒否",
      asyncio.run(browse._resolve_safe("localhost.")) == [])

sjis = "こんにちは".encode("cp932")
check("charset単一引用符で文字化けしない",
      browse._decode_text(sjis, "text/html; charset='shift_jis'")
      == "こんにちは")
check("応答でtext系charsetを保持",
      browse._response_media_type("text/plain; charset=shift_jis")
      == "text/plain; charset=shift_jis")
check("応答でsvg charsetを保持",
      browse._response_media_type("image/svg+xml; charset=utf-8")
      == "image/svg+xml; charset=utf-8")
check("画像ではcharsetを付けない",
      browse._response_media_type("image/png; charset=utf-8")
      == "image/png")

src = read("routers/browse.py")
check("取得全体期限がある", "_BROWSE_TOTAL_TIMEOUT_SECONDS" in src
      and "asyncio.wait_for" in src)

# ── 本体テンプレート ─────────────────────────────────────────────────
chat = read("templates/chat.html")
check("chatのfavicon参照切れなし", "/favicon.jpg" not in chat
      and "/static/favicon.ico" in chat)
uow = read("templates/tool/youtube/uowtube.html")
check("uowtubeのDOCTYPE前ゴミと参照切れなし",
      uow.startswith("<!DOCTYPE html>")
      and "favicon-96x96" not in uow and "manifest.webmanifest" not in uow
      and "registerSW" not in uow and "apple-icon-" not in uow)
run3 = read("templates/tool/game/fun/run-3-freezenova.html")
check("run-3のDOCTYPE前ゴミなし", run3.startswith("<!DOCTYPE html>"))

browse_html = read("templates/browse.html")
check("入口画面の二重送信防止とbfcache復元",
      "pageshow" in browse_html and "開いています…" in browse_html)
check("状態確認fetchはno-store", "cache: 'no-store'" in browse_html)
web_proxy_src = read("routers/web_proxy.py")
check("status APIはno-store", 'headers={"Cache-Control": "no-store"}'
      in web_proxy_src)
check("別サービスURL検証（userinfo等拒否）",
      "parts.username" in web_proxy_src and "parts.hostname" in web_proxy_src)

# ── 別サービス ───────────────────────────────────────────────────────
sys.path.insert(0, os.path.join(ROOT, "proxy-service"))
import bare  # noqa: E402

limiter = bare._Limiter()
limiter._month = __import__("time").strftime("%Y-%m", __import__("time").gmtime())
limiter._month_bytes = 10 * 1024 * 1024
os.environ["BARE_MONTHLY_MAX_MB"] = "1"
try:
    limiter.check_monthly()
    check("月間上限の事前チェック", False)
except bare.BareError as err:
    check("月間上限の事前チェック（503で案内）",
          err.status == 503 and err.code == "BANDWIDTH_LIMIT")
finally:
    del os.environ["BARE_MONTHLY_MAX_MB"]
bare_src = read("proxy-service/bare.py")
check("接続前に月間上限チェック", "limiter.check_monthly()" in bare_src)
check("chunked読みはボディタイムアウト",
      bare_src.count("_readline(_BODY_READ_TIMEOUT)") >= 3)

app_src = read("proxy-service/app.py")
check("405でAllowを引き継ぐ", '"Allow": allow' in app_src)
check("apple-touch-iconルート", "/apple-touch-icon.png" in app_src)
check("apple-touch-icon実ファイル",
      os.path.isfile(os.path.join(ROOT, "proxy-service/static/icon-180.png")))
for rel in ("proxy-service/static/vendor/scramjet/scramjet.js",
            "proxy-service/static/vendor/controller/controller.api.js",
            "proxy-service/static/vendor/controller/controller.sw.js",
            "proxy-service/static/vendor/controller/controller.inject.js",
            "proxy-service/static/vendor/utils/scramjet-utils.js",
            "proxy-service/static/vendor/bare/index.mjs"):
    check(f"sourceMappingURL除去 {os.path.basename(rel)}",
          "sourceMappingURL" not in read(rel))

page = read("proxy-service/static/page.html")
check("SW受け皿カウンタ成功時クリア",
      'sessionStorage.removeItem("sjFallbackRetries")' in page)
check("背景タブエラー再表示", "tab.error" in page
      and "showError(tab.error.title" in page)
check("ホームタブ保存", "home: !!t.home" in page
      and "item.home === true" in page)
check("無効ボタン表示", '$("backNavBtn").disabled = navOff' in page)
check("復元時ローディング表示", "tab.loading = !tab.home" in page)
check("?u=重複タブ防止", "tabs.find((t) => t.url === dest)" in page)
check("aria-selected", "aria-selected" in page)
check("apple-touch-iconリンク", "/apple-touch-icon.png" in page)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
