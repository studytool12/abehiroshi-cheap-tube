"""v1.90: サムネb64経路が非画像200・空ボディを成功として1日キャッシュしない回帰テスト"""
import asyncio, json, sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import routers.proxy.thumb as thumb
ok = fail = 0
def check(name, cond):
    global ok, fail
    print(("PASS " if cond else "FAIL ") + name); ok += bool(cond); fail += not cond

class FakeResp:
    def __init__(self, content, ct, status=200):
        self.content = content; self.headers = {"content-type": ct}
        self.is_success = 200 <= status < 300; self.status_code = status
class FakeClient:
    def __init__(self, resp): self.resp = resp
    async def get(self, url, timeout=None): return self.resp

def run(resp):
    async def fake_get_client(): return FakeClient(resp)
    orig = thumb.get_client; thumb.get_client = fake_get_client
    try:
        return asyncio.run(thumb.thumb_proxy(
            None, url="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
            w=None, fmt="b64"))
    finally:
        thumb.get_client = orig

r = run(FakeResp(b"<html>error</html>", "text/html; charset=utf-8"))
check("non-image 200 -> 502", r.status_code == 502)
check("non-image no-store", r.headers.get("cache-control") == "no-store")
r = run(FakeResp(b"", "image/jpeg"))
check("empty image -> 502", r.status_code == 502)
check("empty no-store", r.headers.get("cache-control") == "no-store")
r = run(FakeResp(b"\xff\xd8\xff", "IMAGE/JPEG"))
check("image ok 200", r.status_code == 200)
check("image public cache", r.headers.get("cache-control") == "public, max-age=86400")
check("image data uri lower ct", json.loads(r.body)["src"].startswith("data:image/jpeg;base64,"))
r = run(FakeResp(b"x", "image/png", status=404))
check("upstream 404 -> 502", r.status_code == 502)
import core; from routers.pages import CURRENT_VERSION
check("version sync", core.APP_VERSION == CURRENT_VERSION ==
      json.loads(pathlib.Path("version.json").read_text())["ver"])
check("links 186", sum("http" in l for l in
      pathlib.Path("routers/links_data.py").read_text().splitlines()) == 186)
print(f"\n{ok} passed, {fail} failed"); sys.exit(1 if fail else 0)
