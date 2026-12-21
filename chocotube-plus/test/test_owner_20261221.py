"""owner要望（2026-12-21 16:00／16:30）の回帰テスト。

- DavidCyril「視聴できません」: 取得上限10秒＋失敗時1回再試行。
- ブラウジング高速化: 同時取得10件、DNSキャッシュ、画像lazy、
  素材キャッシュヘッダー。
- JavaScript必須ページ検出と高機能ブラウザへの導線。
"""
import asyncio
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

fails = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        fails.append(name)


watch_py = (ROOT / "routers/videos/watch.py").read_text(encoding="utf-8")
browse_py = (ROOT / "routers/browse.py").read_text(encoding="utf-8")

check("david 上限10秒", "_budget_timeout(deadline, 10.0)" in watch_py)
check("david 再試行ループ", "for attempt in range(2):" in watch_py)
check("dlフォールバック期限12秒",
      "fb_deadline = time.monotonic() + 12.0" in watch_py)
check("同時取得10件", "asyncio.Semaphore(10)" in browse_py)
check("DNSキャッシュ", "_dns_cache" in browse_py)
check("素材キャッシュ", "private, max-age=3600" in browse_py
      and "private, max-age=300" in browse_py)

from routers import browse  # noqa: E402

check("JS必須 noscript検出", browse._looks_js_required(
    "<html><body><noscript>Please enable JavaScript</noscript>"
    "<script src='a.js'></script></body></html>"))
check("JS必須 空ページ検出", browse._looks_js_required(
    "<html><body><div id='root'></div>"
    "<script src='a.js'></script><script src='b.js'></script>"
    "<script src='c.js'></script></body></html>"))
check("通常ページは誤検出しない", not browse._looks_js_required(
    "<html><body><h1>記事</h1><p>" + "本文です。" * 100 +
    "</p><script src='a.js'></script></body></html>"))

bar_html = browse._inject_bar(
    "<html><body>hi</body></html>", "https://example.com/page?a=1",
    js_required=True)
check("案内バーに高機能ブラウザ導線",
      "/web-proxy?u=https%3A%2F%2Fexample.com%2Fpage%3Fa%3D1" in bar_html
      and "JavaScriptが必要なページ" in bar_html)
bar_html2 = browse._inject_bar(
    "<html><body>hi</body></html>", "https://example.com/")
check("通常時も導線あり", "高機能ブラウザで開く" in bar_html2)

rw = browse._BrowseRewriter("https://example.com/")
rw.feed('<html><body><img src="a.png"><iframe src="b.html"></iframe>'
        '<img src="c.png" loading="eager"></body></html>')
out = rw.result()
check("画像lazy付与", out.count('loading="lazy"') == 2)
check("明示loadingは維持", 'loading="eager"' in out)
check("画像decoding async", 'decoding="async"' in out)


async def _dns_cache_check():
    browse._dns_cache.clear()
    calls = []
    orig = browse.socket.getaddrinfo

    def fake_getaddrinfo(host, *args, **kwargs):
        calls.append(host)
        return [(2, 1, 6, "", ("93.184.216.34", 0))]

    browse.socket.getaddrinfo = fake_getaddrinfo
    try:
        first = await browse._resolve_safe("example.com")
        second = await browse._resolve_safe("example.com")
    finally:
        browse.socket.getaddrinfo = orig
        browse._dns_cache.clear()
    return first, second, calls


first, second, calls = asyncio.run(_dns_cache_check())
check("DNSは1回だけ引く", first == second == ["93.184.216.34"]
      and len(calls) == 1)

print("FAILURES:", fails if fails else "none")
sys.exit(1 if fails else 0)
