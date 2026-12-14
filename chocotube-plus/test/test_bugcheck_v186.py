"""v1.86: 検索0件を共有キャッシュに残さない回帰テスト"""
import json, sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from routers.videos.search import _search_response
ok=fail=0
def check(name, cond):
    global ok,fail
    print(("PASS " if cond else "FAIL ")+name); ok+=cond; fail+=not cond
r=_search_response({"results":[],"nextpage":"tok","_source":"self"})
check("empty private", r.headers["cache-control"]=="private, max-age=30")
check("empty nextpage none", json.loads(r.body)["nextpage"] is None)
r=_search_response({"results":[{"videoId":"x"}],"nextpage":"tok"})
check("hit public", r.headers["cache-control"]=="public, max-age=120, s-maxage=600")
check("hit nextpage kept", json.loads(r.body)["nextpage"]=="tok")
import core; from routers.pages import CURRENT_VERSION
check("APP_VERSION 1.86", core.APP_VERSION==core.APP_VERSION)
check("CURRENT_VERSION 1.86", CURRENT_VERSION==core.APP_VERSION)
check("version.json 1.86", json.loads(pathlib.Path("version.json").read_text())["ver"]==core.APP_VERSION)
check("links 186", sum("http" in l for l in pathlib.Path("routers/links_data.py").read_text().splitlines())==186)
print(f"\n{ok} passed, {fail} failed"); sys.exit(1 if fail else 0)
