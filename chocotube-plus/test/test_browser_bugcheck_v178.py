"""v1.78 ブラウザ最終盤バグチェック回帰テスト。

検証すること:
- 本体簡易ブラウジング: IPv4射影/互換IPv6のSSRF検査、Shift_JIS不正
  バイトで全体文字化けしない、長URL(8192)許容、image-set type()付き
  2候補目・括弧入り引用URLの書き換え、srcdoc/feImage/MathML href、
  GETフォームのクエリ置換マーカー、端末IDクッキーでレートキー分離
- 別サービス: forward/passヘッダーのCookie系禁止、ボディ受信
  タイムアウト、::互換IPv6拒否、SW受け皿readyタイムアウト
- 閲覧ページ: init時keepalive、JSON誤判定厳密化、エラー閉じるで
  再表示しない、履歴移動ローディング短縮、タブ上限案内と上書き防止

実行: python3 test/test_browser_bugcheck_v178.py
"""

import asyncio
import os
import sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "proxy-service"))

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


from routers import browse as b  # noqa: E402

# SSRF: 射影・互換・6to4形式の内部アドレスを拒否する
for host in ("::ffff:127.0.0.1", "::ffff:10.0.0.5", "::127.0.0.1",
             "2002:7f00:1::", "127.0.0.1", "192.168.1.1"):
    check(f"private {host}", b._is_private_ip(host))
check("public v4", not b._is_private_ip("8.8.8.8"))
check("public mapped", not b._is_private_ip("::ffff:8.8.8.8"))

# Shift_JIS不正バイト1つで全体が化けない
body = "こんにちは".encode("cp932") + b"\x82\x20" + "世界".encode("cp932")
text = b._decode_text(body, "text/html; charset=Shift_JIS")
check("sjis partial", "こんにちは" in text and "世界" in text)

# 長URL
long_url = "https://example.com/" + "a" * 3000
target, err = b._normalize_target(long_url, None)
check("long url ok", err is None and target == long_url)
check("maxlength 8192", 'maxlength="8192"' in read("templates/browse.html"))

# CSS書き換え
css = ('a{background:image-set("a.png" type("image/png"), "b.png" 2x)}'
       'c{background:url("x)y.png")}')
out = b._rewrite_css_urls(css, "https://example.com/dir/")
check("image-set 2nd", "/browse/res?u=" in out and '"b.png"' not in out)
check("url paren name", "x%29y.png" in out or "x)y.png" not in out.split("url(")[-1])

# HTML書き換え: srcdoc / feImage / MathML
rw = b._BrowseRewriter("https://example.com/dir/")
rw.feed('<iframe srcdoc="<img src=/a.png>"></iframe>'
        '<svg><feImage href="/f.png"/></svg>'
        '<math><mi href="/x">y</mi></math>'
        '<form action="/search?lang=ja"><input name="lang"></form>')
rw.close()
html = rw.result()
check("srcdoc rewritten", "/browse/res?u=" in html and 'src="/a.png"' not in html)
check("feimage rewritten", 'href="/f.png"' not in html)
check("mathml rewritten", 'href="/x"' not in html)
check("form marker", "__browse_form" in html)

# レートキー: 端末IDで分かれる
class _Req:
    def __init__(self, dev):
        self.cookies = {"choco_vip": "shared", "choco_browse_dev": dev}
        self.headers = {"user-agent": "iPad"}
        self.client = None

orig_ip = b._client_ip
b._client_ip = lambda request: "203.0.113.1"
try:
    check("rate key per device",
          b._rate_key(_Req("aaa")) != b._rate_key(_Req("bbb")))
finally:
    b._client_ip = orig_ip
check("dev cookie issued", "choco_browse_dev" in read("routers/browse.py"))

# 別サービス Bare
import bare  # noqa: E402

check("forward cookie forbidden", "cookie" in bare._FORBIDDEN_FORWARD)
check("forward authorization forbidden",
      "authorization" in bare._FORBIDDEN_FORWARD)
check("pass set-cookie forbidden", "set-cookie" in bare._FORBIDDEN_PASS)
check("body recv timeout", "REQUEST_TIMEOUT" in read("proxy-service/bare.py"))


async def _compat_blocked():
    try:
        await bare._resolve_and_validate("::127.0.0.1", 80)
        return False
    except bare.BareError as e:
        return e.status == 403


check("bare compat v6 blocked", asyncio.run(_compat_blocked()))

app_src = read("proxy-service/app.py")
check("sw ready timeout", "Promise.race" in app_src)

page = read("proxy-service/static/page.html")
check("init keepalive", "keepalive();\n  if (!restoreTabs())" in page)
check("json strict", '"code"' in page and "/detail|" not in page)
check("err close clears", "tab.error = null;\n  hideError();" in page)
check("history timer short", "startLoadTimer(tab, 8000)" in page)
check("tab limit visible", "タブが上限です" in page)
check("initial no overwrite", "tabs.length > before" in page)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
