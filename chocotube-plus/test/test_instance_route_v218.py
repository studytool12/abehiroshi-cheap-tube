"""v2.18 Cloudflare再生廃止・インスタンス主経路の回帰テスト。"""
import asyncio, json, pathlib, sys, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
from routers.videos import watch as W
ROOT = pathlib.Path(__file__).resolve().parent.parent
failures=[]
def check(name,cond):
    print(("PASS " if cond else "FAIL ")+name)
    if not cond: failures.append(name)

async def main():
    check("version sync 2.18", json.loads((ROOT/"version.json").read_text())["ver"]=="2.18"==core.APP_VERSION==CURRENT_VERSION)
    import importlib.util
    spec=importlib.util.spec_from_file_location("ld",ROOT/"routers/links_data.py")
    m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    check("links 186", len(m.DISTRIBUTION_LINKS)==186)
    src=(ROOT/"routers/videos/watch.py").read_text()
    check("no worker playback fn", "_fetch_via_worker" not in src.split("async def _fetch_via_instance")[1].split("async def _fetch_via_vercel")[0]
          and '("cloudflare", _fetch' not in src)
    check("auto head is instance", '("instance", _fetch_via_instance)' in src)
    check("3 instances", len(W._ALT_INVIDIOUS_INSTANCES)==3)
    wh=(ROOT/"templates/watch.html").read_text()
    check("radio instance not cloudflare", 'value="instance">インスタンス' in wh and 'value="cloudflare"' not in wh)

    # instance fetcher: first 404 -> second success (failover), health recorded
    class Resp:
        def __init__(self,code,data=None): self.status_code=code; self._d=data or {}
        def json(self): return self._d
    calls=[]
    class Client:
        async def get(self,url,timeout=None):
            calls.append(url)
            if "chocolatemoo" in url: return Resp(404)
            return Resp(200,{"title":"t","formatStreams":[{"url":"u22","qualityLabel":"720p"}],
                             "adaptiveFormats":[{"url":"a","type":"audio/mp4"}]})
    orig_client=W.get_client
    async def fake_client(): return Client()
    W.get_client=fake_client
    try:
        W._SELF_CACHE.clear(); W._ROUTE_HEALTH.clear()
        out=await W._fetch_via_instance("dQw4w9WgXcQ","dQw4w9WgXcQ",time.monotonic()+10)
        check("instance failover to 2nd", out is not None and len(calls)==2 and out["_source"]=="invidious-instance")
        # all fail -> None
        class Bad:
            async def get(self,url,timeout=None): return Resp(500)
        async def bad_client(): return Bad()
        W.get_client=bad_client; W._SELF_CACHE.clear()
        out=await W._fetch_via_instance("dQw4w9WgXcQ","k2",time.monotonic()+10)
        check("instance all fail None + route failure", out is None and W._route_cooling("instance"))
    finally:
        W.get_client=orig_client; W._SELF_CACHE.clear(); W._ROUTE_HEALTH.clear()

    # legacy route=cloudflare maps to instance single
    seen=[]
    orig=W._fetch_via_instance
    async def fake_inst(video_id,cache_key,deadline=None):
        seen.append(video_id); return {"formatStreams":[{"url":"u"}],"adaptiveFormats":[]}
    W._fetch_via_instance=fake_inst
    try:
        W._SELF_CACHE.clear()
        out=await W._fetch_self_innertube_once("dQw4w9WgXcQ","cloudflare",time.monotonic()+10)
        check("legacy cloudflare -> instance", out is not None and seen==["dQw4w9WgXcQ"])
    finally:
        W._fetch_via_instance=orig; W._SELF_CACHE.clear()

asyncio.run(main())
print("FAILURES:",failures); sys.exit(1 if failures else 0)
