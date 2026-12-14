"""v2.07 取得元の失敗記憶＋リカバリ時キャッシュ無効化。"""
import importlib.util, json, pathlib, sys, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
from routers.videos import watch as W
ROOT = pathlib.Path(__file__).resolve().parent.parent
failures=[]
def check(name,cond):
    print(("PASS " if cond else "FAIL ")+name)
    if not cond: failures.append(name)
check("version sync", json.loads((ROOT/"version.json").read_text())["ver"]==core.APP_VERSION==CURRENT_VERSION)
spec=importlib.util.spec_from_file_location("ld",ROOT/"routers/links_data.py")
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
check("links 186", len(m.DISTRIBUTION_LINKS)==186)
about=(ROOT/"templates/about.html").read_text()
check("about changelog", "v2.07" in about and "失敗記憶" in about)
check("readme badge", f"version-{core.APP_VERSION}" in (ROOT/"README.md").read_text())
# fresh eviction
vid="dQw4w9WgXcQ"
W._ALT_CACHE[vid]=(time.time(),{"formatStreams":[{"url":"x"}]},"innertube-self")
W._ALT_CACHE[vid+"|gas"]=(time.time(),{},"gas")
W._ALT_CACHE["otherVideo1"]=(time.time(),{},"x")
W._SELF_CACHE[vid]=(time.time(),{"formatStreams":[{"url":"y"}]})
W._FRESH_LAST.pop(vid,None)
n=W._evict_stream_caches(vid)
check("evict removes alt+self for video", n==3 and vid not in W._ALT_CACHE and vid not in W._SELF_CACHE)
check("evict keeps other videos", "otherVideo1" in W._ALT_CACHE)
W._ALT_CACHE[vid]=(time.time(),{},"x")
check("fresh cooldown blocks repeat", W._evict_stream_caches(vid)==0 and vid in W._ALT_CACHE)
W._ALT_CACHE.pop(vid,None); W._ALT_CACHE.pop("otherVideo1",None); W._FRESH_LAST.pop(vid,None)
src=(ROOT/"routers/videos/watch.py").read_text()
check("altstream fresh param", "fresh: int = 0" in src and "_evict_stream_caches(video_id)" in src)
js=(ROOT/"templates/static/js/watch/watch-controls.js").read_text()
check("health helpers", all(s in js for s in ["recordSourceFailure","recordSourceSuccess","pickRaceSources","abe_source_health_v1"]))
check("abort not failure", "e.name !== 'AbortError'" in js)
check("fresh flag sent", "&fresh=1" in js and "_streamFreshOnce" in js)
pl=(ROOT/"templates/static/js/watch/watch-playlist.js").read_text()
check("reloadAll invalidates", "_invalidateAutoRaceCache(videoId)" in pl and "_streamFreshOnce = true" in pl)
if failures: print("FAILURES:",failures); sys.exit(1)
print("test_source_health_v207.py: all passed")
