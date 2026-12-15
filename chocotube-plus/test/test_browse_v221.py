"""v2.21: 簡易ブラウジング Range対応＋戻る/進む自前履歴の回帰テスト"""
import asyncio, json, pathlib, sys
ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from routers import browse  # noqa: E402
from starlette.requests import Request  # noqa: E402

ok = fail = 0
def check(name, cond):
    global ok, fail
    print(("PASS " if cond else "FAIL ") + name)
    ok += bool(cond); fail += not cond

# Range正規化
check("range open clamped", browse._normalize_range("bytes=0-") == f"bytes=0-{5*1024*1024-1}")
check("range explicit", browse._normalize_range("bytes=100-199") == "bytes=100-199")
check("range suffix", browse._normalize_range("bytes=-500") == "bytes=-500")
check("range suffix clamped", browse._normalize_range("bytes=-99999999") == f"bytes=-{5*1024*1024}")
check("range multi rejected", browse._normalize_range("bytes=0-1,3-4") is None)
check("range reversed rejected", browse._normalize_range("bytes=10-5") is None)
check("range junk rejected", browse._normalize_range("items=0-1") is None and browse._normalize_range(None) is None)
check("range zero suffix rejected", browse._normalize_range("bytes=-0") is None)

# 手元切り出し
check("slice mid", browse._slice_range(b"0123456789", "bytes=2-4") == (b"234", "bytes 2-4/10"))
check("slice suffix", browse._slice_range(b"0123456789", "bytes=-3") == (b"789", "bytes 7-9/10"))
check("slice beyond", browse._slice_range(b"0123", "bytes=9-10") is None)
check("slice end clamp", browse._slice_range(b"0123", "bytes=2-99") == (b"23", "bytes 2-3/4"))
check("content-range valid", browse._valid_content_range("bytes 0-3/10", 4))
check("content-range len mismatch", not browse._valid_content_range("bytes 0-3/10", 3))
check("content-range junk", not browse._valid_content_range("bytes */10", 0))

# 履歴スタック
browse._browse_history.clear()
check("hist first", browse._history_record("k", "https://a.example/", "") == (False, False))
check("hist second", browse._history_record("k", "https://b.example/", "") == (True, False))
check("hist dup no push", browse._history_record("k", "https://b.example/", "") == (True, False)
      and len(browse._browse_history["k"]["stack"]) == 2)
entry = browse._browse_history["k"]; entry["index"] -= 1
check("hist back state", browse._history_record("k", "https://a.example/", "back") == (False, True))
check("hist new nav truncates forward",
      browse._history_record("k", "https://c.example/", "") == (True, False)
      and browse._browse_history["k"]["stack"] == ["https://a.example/", "https://c.example/"])
for i in range(60):
    browse._history_record("k2", f"https://e.example/{i}", "")
check("hist capped 50", len(browse._browse_history["k2"]["stack"]) == 50)

# 案内バー
bar = browse._inject_bar("<html><body>x</body></html>", "https://example.com/?a=1&b=2", (True, False))
check("bar back link", '/browse/nav?dir=back' in bar)
check("bar forward disabled", '/browse/nav?dir=forward' not in bar)
check("bar reload", "__nav=reload" in bar)
check("bar address form escaped", 'value="https://example.com/?a=1&amp;b=2"' in bar)
check("bar no script", "<script" not in bar)

# エンドポイント（上流スタブ）
async def fake_vip(request): return True
async def fake_safe(host): return True
browse.is_vip = fake_vip
browse._host_is_safe = fake_safe
browse._browse_rate.clear(); browse._browse_history.clear()

def make_req(path, qs, headers=None):
    return Request({"type": "http", "method": "GET", "path": path,
                    "query_string": qs.encode(),
                    "headers": [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()],
                    "client": ("203.0.113.9", 1),
                    "server": ("abehiroshi-cheap.onrender.com", 443), "scheme": "https"})

seen = {}
async def fake_range_fetch(url, own_host=None, range_header=None):
    seen["range"] = range_header
    if range_header:
        return 206, "video/mp4", b"2345", url, "bytes 2-5/10"
    return 200, "video/mp4", b"0123456789", url, ""
browse._fetch_capped_range = fake_range_fetch
resp = asyncio.run(browse.browse_res(
    make_req("/browse/res", "u=https%3A%2F%2Fexample.com%2Fv.mp4", {"Range": "bytes=2-5"}),
    u="https://example.com/v.mp4"))
check("res 206 passthrough", resp.status_code == 206 and resp.body == b"2345"
      and resp.headers.get("content-range") == "bytes 2-5/10"
      and resp.headers.get("accept-ranges") == "bytes")
check("res range forwarded", seen["range"] == "bytes=2-5")

async def fake_ignore_range(url, own_host=None, range_header=None):
    return 200, "audio/mpeg", b"0123456789", url, ""
browse._fetch_capped_range = fake_ignore_range
resp = asyncio.run(browse.browse_res(
    make_req("/browse/res", "u=https%3A%2F%2Fexample.com%2Fa.mp3", {"Range": "bytes=-3"}),
    u="https://example.com/a.mp3"))
check("res upstream-ignore sliced", resp.status_code == 206 and resp.body == b"789"
      and resp.headers.get("content-range") == "bytes 7-9/10")
resp = asyncio.run(browse.browse_res(
    make_req("/browse/res", "u=https%3A%2F%2Fexample.com%2Fa.mp3", {"Range": "bytes=99-100"}),
    u="https://example.com/a.mp3"))
check("res 416 synthesized", resp.status_code == 416
      and resp.headers.get("content-range") == "bytes */10")

async def fake_bad_range(url, own_host=None, range_header=None):
    return 206, "video/mp4", b"xx", url, "bytes 0-9/10"
browse._fetch_capped_range = fake_bad_range
resp = asyncio.run(browse.browse_res(
    make_req("/browse/res", "u=https%3A%2F%2Fexample.com%2Fv.mp4", {"Range": "bytes=0-9"}),
    u="https://example.com/v.mp4"))
check("res invalid content-range 502", resp.status_code == 502)

# ページ表示→履歴→戻る遷移
async def fake_page(url, own_host=None, range_header=None):
    return 200, "text/html", f"<html><body>{url}</body></html>".encode(), url, ""
browse._fetch_capped_range = fake_page
browse._browse_history.clear(); browse._browse_rate.clear()
r1 = asyncio.run(browse.browse_go(make_req("/browse/go", "u=https%3A%2F%2Fa.example%2F"),
                                  u="https://a.example/"))
check("go first no back", '/browse/nav?dir=back' not in r1.body.decode())
r2 = asyncio.run(browse.browse_go(make_req("/browse/go", "u=https%3A%2F%2Fb.example%2F"),
                                  u="https://b.example/"))
check("go second has back", '/browse/nav?dir=back' in r2.body.decode())
nav = asyncio.run(browse.browse_nav(make_req("/browse/nav", "dir=back"), dir="back"))
check("nav back 302", nav.status_code == 302
      and "a.example" in nav.headers.get("location", "")
      and "__nav=back" in nav.headers.get("location", ""))
r3 = asyncio.run(browse.browse_go(
    make_req("/browse/go", "u=https%3A%2F%2Fa.example%2F&__nav=back"),
    u="https://a.example/"))
check("go back has forward", '/browse/nav?dir=forward' in r3.body.decode())
nav2 = asyncio.run(browse.browse_nav(make_req("/browse/nav", "dir=forward"), dir="forward"))
check("nav forward 302", nav2.status_code == 302 and "b.example" in nav2.headers.get("location", ""))
nav3 = asyncio.run(browse.browse_nav(make_req("/browse/nav", "dir=forward"), dir="forward"))
check("nav forward exhausted 400", nav3.status_code == 400)

import core
from routers.pages import CURRENT_VERSION
check("version sync", core.APP_VERSION == CURRENT_VERSION ==
      json.loads((ROOT / "version.json").read_text())["ver"])
check("links 186", sum("http" in l for l in
      (ROOT / "routers/links_data.py").read_text().splitlines()) == 186)
print(f"\n{ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
