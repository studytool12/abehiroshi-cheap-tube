"""v2.11 低評価数表示＋経路ヘルス可視化。"""
import asyncio, importlib.util, json, pathlib, sys, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []
def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond: failures.append(name)

check("version sync",
      json.loads((ROOT / "version.json").read_text())["ver"]
      == core.APP_VERSION == CURRENT_VERSION)
spec = importlib.util.spec_from_file_location("ld", ROOT / "routers/links_data.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
check("links 186", len(m.DISTRIBUTION_LINKS) == 186)
about = (ROOT / "templates/about.html").read_text()
check("about changelog", "v2.11" in about and "Return YouTube Dislike" in about)
check("readme badge", "version-" + core.APP_VERSION in (ROOT / "README.md").read_text())

# instance snapshot: cooling only, hostname only
core._INSTANCE_HEALTH.clear()
core._instance_record_failure("https://inv.example.com", now=1000.0)
core._INSTANCE_HEALTH["https://old.example.com"] = {"fails": 1, "until": 900.0}
snap = core.instance_health_snapshot(now=1000.0)
check("instance snapshot", snap == [{"host": "inv.example.com", "fails": 1, "cooling_sec": 60}])
core._INSTANCE_HEALTH.clear()

from routers.videos import watch as W
W._ROUTE_HEALTH.clear()
W._route_record_failure("vercel"); W._route_record_failure("vercel")
rs = W.route_health_snapshot()
check("route snapshot", len(rs) == 1 and rs[0]["name"] == "vercel"
      and rs[0]["fails"] == 2 and 100 < rs[0]["cooling_sec"] <= 120)
W._ROUTE_HEALTH.clear()
check("route snapshot empty", W.route_health_snapshot() == [])

# RYD normalize
check("ryd ok", W._ryd_normalize({"likes": 10, "dislikes": 2, "viewCount": 100, "rating": 4.5})
      == {"likes": 10, "dislikes": 2, "viewCount": 100, "rating": 4.5})
check("ryd bool rejected", W._ryd_normalize({"likes": True, "dislikes": 2, "viewCount": 1}) is None)
check("ryd negative rejected", W._ryd_normalize({"likes": -1, "dislikes": 2, "viewCount": 1}) is None)
check("ryd missing rejected", W._ryd_normalize({"likes": 1}) is None)
check("ryd rating clamp", W._ryd_normalize({"likes": 1, "dislikes": 0, "viewCount": 1, "rating": 9})["rating"] is None)

# endpoint: invalid id, cached fail-open, cached success
async def run():
    r = await W.ryd_votes("bad!!")
    check("ryd invalid 400", r.status_code == 400)
    W._RYD_CACHE["dQw4w9WgXcQ"] = (time.time() + 60, None)
    r = await W.ryd_votes("dQw4w9WgXcQ")
    check("ryd fail-open", json.loads(r.body) == {"videoId": "dQw4w9WgXcQ", "available": False})
    W._RYD_CACHE["dQw4w9WgXcQ"] = (time.time() + 60,
        {"likes": 5, "dislikes": 1, "viewCount": 9, "rating": None})
    r = await W.ryd_votes("dQw4w9WgXcQ")
    d = json.loads(r.body)
    check("ryd cached success", d["available"] is True and d["dislikes"] == 1)
    W._RYD_CACHE.clear()
asyncio.run(run())

from routers import health as H
_rh = H._route_health()
check("health routes shape", set(_rh) == {"playback", "instances", "matrix"} and set(_rh["matrix"]) == {"playback", "instances"})
hh = (ROOT / "templates/health.html").read_text()
check("health page routes", 'id="routeRows"' in hh and "renderRoutes" in hh)
base = (ROOT / "templates/base.html").read_text()
check("base loads ryd", "watch-ryd.js" in base)
lib = (ROOT / "templates/static/js/core/library.js").read_text()
check("settings default", "showDislikes: true" in lib)
watch_html = (ROOT / "templates/watch.html").read_text()
check("watch toggle+attribution", 'id="rydToggle"' in watch_html
      and "returnyoutubedislike.com" in watch_html)
info = (ROOT / "templates/static/js/watch/watch-info.js").read_text()
check("info hook", "abeRydAttach(videoId)" in info)

print(f"{'ALL PASS' if not failures else 'FAILURES: ' + str(failures)}")
sys.exit(1 if failures else 0)
