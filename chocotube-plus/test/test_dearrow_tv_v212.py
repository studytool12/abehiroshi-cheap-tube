"""v2.12 DeArrow＋テレビモード。"""
import asyncio, importlib.util, json, pathlib, time
import sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
ROOT = pathlib.Path(__file__).resolve().parent.parent
failures=[]
def check(n,c):
    print(("PASS " if c else "FAIL ")+n)
    if not c: failures.append(n)
check("version sync", json.loads((ROOT/"version.json").read_text())["ver"]==core.APP_VERSION==CURRENT_VERSION)
spec=importlib.util.spec_from_file_location("ld",ROOT/"routers/links_data.py")
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
check("links 186", len(m.DISTRIBUTION_LINKS)==186)
about=(ROOT/"templates/about.html").read_text()
check("about changelog","v2.12" in about and "DeArrow" in about and "テレビモード" in about)
check("readme badge","version-"+core.APP_VERSION in (ROOT/"README.md").read_text())
from routers.videos import watch as W
# locked wins over higher-vote unlocked and junk
payload={"dQw4w9WgXcQ":{"titles":[
 {"title":"junk","original":False,"votes":0,"locked":False},
 {"title":"locked title","original":False,"votes":2,"locked":True},
 {"title":"popular","original":False,"votes":9,"locked":False}],
 "thumbnails":[{"timestamp":3.9,"original":False,"votes":2,"locked":True},
               {"timestamp":None,"original":True,"votes":9,"locked":False}]}}
check("locked wins", W._dearrow_normalize(payload,"dQw4w9WgXcQ")=={"title":"locked title","thumbnailTime":3.9})
# unlocked needs >=2 votes and beat original
p2={"x":{"titles":[{"title":"orig","original":True,"votes":5,"locked":False},
 {"title":"weak","original":False,"votes":3,"locked":False}],"thumbnails":[]}}
check("weak rejected", W._dearrow_normalize(p2,"x") is None)
p3={"x":{"titles":[{"title":"orig","original":True,"votes":1,"locked":False},
 {"title":"better","original":False,"votes":4,"locked":False}],"thumbnails":[]}}
check("strong accepted", W._dearrow_normalize(p3,"x")=={"title":"better","thumbnailTime":None})
check("wrong id", W._dearrow_normalize(payload,"AAAAAAAAAAA") is None)
check("bad payload", W._dearrow_normalize([],"x") is None and W._dearrow_normalize(None,"x") is None)
check("bool votes rejected", W._dearrow_pick([{"title":"t","original":False,"votes":True,"locked":True}],"title") is None)
check("long title rejected", W._dearrow_pick([{"title":"a"*301,"original":False,"votes":5,"locked":True}],"title") is None)
async def run():
    r=await W.dearrow_branding("bad!!"); check("invalid 400", r.status_code==400)
    W._DEARROW_CACHE["dQw4w9WgXcQ"]=(time.time()+60,None)
    r=await W.dearrow_branding("dQw4w9WgXcQ")
    check("fail-open", json.loads(r.body)=={"videoId":"dQw4w9WgXcQ","available":False})
    W._DEARROW_CACHE["dQw4w9WgXcQ"]=(time.time()+60,{"title":"T","thumbnailTime":1.5})
    d=json.loads((await W.dearrow_branding("dQw4w9WgXcQ")).body)
    check("cached success", d["available"] is True and d["title"]=="T")
    W._DEARROW_CACHE.clear()
asyncio.run(run())
# wiring
base=(ROOT/"templates/base.html").read_text()
check("scripts wired","watch-dearrow.js" in base and "tv-mode.js" in base)
check("attach wired","abeDearrowAttach" in (ROOT/"templates/static/js/watch/watch-info.js").read_text())
watch=(ROOT/"templates/watch.html").read_text()
check("toggles","dearrowToggle" in watch and "tvModeToggle" in watch and "CC BY-NC-SA" in watch)
lib=(ROOT/"templates/static/js/core/library.js").read_text()
check("defaults","dearrow: true" in lib and "tvMode: false" in lib)
print(f"\n{len(failures)} failures")
sys.exit(1 if failures else 0)
