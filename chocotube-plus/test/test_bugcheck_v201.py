"""v2.01 self安定化の回帰テスト（経路既定・自動順序・再試行廃止）。"""
import asyncio, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []
def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond: failures.append(name)

async def main():
    check("version sync 2.01",
          json.loads((ROOT/"version.json").read_text())["ver"] == core.APP_VERSION == CURRENT_VERSION == "2.01")
    import importlib.util
    spec = importlib.util.spec_from_file_location("ld", ROOT/"routers/links_data.py")
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    check("links 186", len(m.DISTRIBUTION_LINKS) == 186)

    wc = (ROOT/"templates/static/js/watch/watch-controls.js").read_text()
    sh = (ROOT/"templates/static/js/pages/page-shorts.js").read_text()
    pb = (ROOT/"templates/static/js/watch/watch-pbset.js").read_text()
    wh = (ROOT/"templates/watch.html").read_text()
    check("watch default auto", ": 'auto');" in wc and ": 'cloudflare');" not in wc)
    check("shorts default auto", ": 'auto');" in sh)
    check("pbset default auto", "|| 'auto'" in pb and "'auto', 'cloudflare'" in pb)
    check("auto radio exists", 'value="auto">自動' in wh)

    from routers.videos import watch as W
    calls = []
    async def mk(name, result):
        async def fn(video_id, cache_key, deadline=None):
            calls.append(name); return result
        return fn
    orig = (W._fetch_via_worker, W._fetch_via_gas, W._fetch_via_vercel, W._fetch_via_direct)
    try:
        W._fetch_via_worker = await mk("cloudflare", None)
        W._fetch_via_gas = await mk("gas", {"formatStreams":[{"url":"x"}]})
        W._fetch_via_vercel = await mk("vercel", None)
        W._fetch_via_direct = await mk("self", None)
        W._SELF_CACHE.clear()
        out = await W._fetch_self_innertube("dQw4w9WgXcQ", route="auto")
        check("auto order worker->gas", calls == ["cloudflare", "gas"] and out is not None)
        calls.clear(); W._SELF_CACHE.clear()
        W._fetch_via_gas = await mk("gas", None)
        out = await W._fetch_self_innertube("dQw4w9WgXcQ", route="auto", exclude="cloudflare")
        check("exclude skips failed route, reaches gas/vercel/direct",
              calls[:3] == ["gas", "vercel", "self"] and "cloudflare" not in calls and out is None)
        check("retry bounded by deadline (gas twice max)", calls.count("gas") <= 2)
    finally:
        W._fetch_via_worker, W._fetch_via_gas, W._fetch_via_vercel, W._fetch_via_direct = orig

    src = (ROOT/"routers/videos/watch.py").read_text()
    check("exclude wired in altstream", "exclude=route" in src)
    check("metadata parallel", "asyncio.gather(*[_one(b) for b in bases])" in src)
    check("vercel timeout 8", "_budget_timeout(deadline, 8.0)" in src)

asyncio.run(main())
print("FAILURES:", failures)
sys.exit(1 if failures else 0)
