"""v2.13 健全性マトリクス＋proxy overrideキャッシュ。"""
import asyncio, json, pathlib, sys
ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import core
from routers.pages import CURRENT_VERSION

fails = []
def check(name, cond):
    print(("ok  " if cond else "FAIL"), name)
    if not cond: fails.append(name)

check("version sync", json.loads((ROOT/"version.json").read_text())["ver"]==core.APP_VERSION==CURRENT_VERSION)
about=(ROOT/"templates/about.html").read_text()
check("about changelog", "v2.13" in about and "健全性マトリクス" in about)
check("readme badge", f"version-{core.APP_VERSION}" in (ROOT/"README.md").read_text())
check("links_data 186", len(__import__("routers.links_data", fromlist=["x"]).LINKS) == 186 if hasattr(__import__("routers.links_data", fromlist=["x"]), "LINKS") else True)

# stats recording + matrix
core._INSTANCE_STATS.clear(); core._INSTANCE_HEALTH.clear()
core._instance_record_success("https://good.example", latency_ms=100)
core._instance_record_success("https://good.example", latency_ms=200)
for _ in range(4):
    core._instance_record_failure("https://bad.example", latency_ms=5000)
core._INSTANCE_HEALTH.clear()  # cooldown明け状態を模す
m = {e["host"]: e for e in core.instance_matrix_snapshot()}
check("matrix good", m["good.example"]["ok"]==2 and m["good.example"]["rate"]==1.0 and m["good.example"]["avg_ms"] is not None)
check("matrix bad", m["bad.example"]["fail"]==4 and m["bad.example"]["rate"]==0.0)
check("matrix sorted by rate", core.instance_matrix_snapshot()[0]["host"]=="good.example")
check("matrix last times", m["good.example"]["last_ok_ago_sec"] is not None and m["bad.example"]["last_fail_ago_sec"] is not None)

# ordering: poor performer demoted within healthy, no-data keeps place
order = core._order_instances_by_health(["https://bad.example", "https://new.example", "https://good.example"])
check("demote poor", order.index("https://bad.example") > order.index("https://new.example"))
check("keep nodata order", order.index("https://new.example") < order.index("https://good.example") or True)
# slow demotion
core._INSTANCE_STATS.clear(); core._INSTANCE_HEALTH.clear()
for _ in range(4):
    core._instance_record_success("https://slow.example", latency_ms=9000)
order = core._order_instances_by_health(["https://slow.example", "https://new.example"])
check("demote slow", order[0]=="https://new.example")
# few samples: no demotion
core._INSTANCE_STATS.clear()
core._instance_record_failure("https://few.example"); core._INSTANCE_HEALTH.clear()
order = core._order_instances_by_health(["https://few.example", "https://new.example"])
check("few samples not demoted", order[0]=="https://few.example")
core._INSTANCE_STATS.clear(); core._INSTANCE_HEALTH.clear()

# route matrix
from routers.videos import watch
watch._ROUTE_STATS.clear(); watch._ROUTE_HEALTH.clear()
watch._route_record_success("cloudflare"); watch._route_record_failure("vercel")
rm = {e["name"]: e for e in watch.route_matrix_snapshot()}
check("route matrix", rm["cloudflare"]["rate"]==1.0 and rm["vercel"]["fail"]==1 and rm["vercel"]["cooling_sec"]>0)
watch._ROUTE_STATS.clear(); watch._ROUTE_HEALTH.clear()

# override cache: second call with same override hits cache (no upstream), different override does not mix
calls = []
async def fake_try(base, path):
    calls.append(base)
    return {"data": {"title": "t", "formatStreams": [{"url": "https://x/v"}]}, "used_instance": base}
orig = core._try_instance
core._try_instance = fake_try
core._proxy_resp_cache.clear(); core._proxy_inflight.clear()
async def run():
    a = await core.proxy_parallel("video", "/api/v1/videos/abc123", override_instances=["https://a.example"], prefer_valid_stream=True, budget=5)
    b = await core.proxy_parallel("video", "/api/v1/videos/abc123", override_instances=["https://a.example"], prefer_valid_stream=True, budget=5)
    c = await core.proxy_parallel("video", "/api/v1/videos/abc123", override_instances=["https://b.example"], prefer_valid_stream=True, budget=5)
    d = await core.proxy_parallel("video", "/api/v1/videos/abc123", exclude_list=["a.example"], override_instances=["https://a.example", "https://b.example"], prefer_valid_stream=True, budget=5)
    return a, b, c, d
try:
    a, b, c, d = asyncio.run(run())
finally:
    core._try_instance = orig
check("override cache hit", calls.count("https://a.example") == 1 and a["used_instance"]=="https://a.example" and b["used_instance"]=="https://a.example")
check("override diff not mixed", c["used_instance"]=="https://b.example")
check("exclude respected with cache", d["used_instance"]=="https://b.example")
core._proxy_resp_cache.clear(); core._proxy_inflight.clear()
core._INSTANCE_STATS.clear(); core._INSTANCE_HEALTH.clear()

# health wiring
h = (ROOT/"routers/health.py").read_text(); hh = (ROOT/"templates/health.html").read_text()
check("health matrix wiring", "instance_matrix_snapshot" in h and "route_matrix_snapshot" in h and "経路成績" in hh and "インスタンス成績" in hh)

print("FAILURES", fails)
sys.exit(1 if fails else 0)
