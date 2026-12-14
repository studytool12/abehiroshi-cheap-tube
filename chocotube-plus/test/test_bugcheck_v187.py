"""v1.87: 検索候補が検索結果用応答を通って nextpage 混入・共有キャッシュ外れになる回帰テスト"""
import json, sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from routers.videos.search import _suggestions_response, _search_response
ok=fail=0
def check(name, cond):
    global ok,fail
    print(("PASS " if cond else "FAIL ")+name); ok+=bool(cond); fail+=not cond
r=_suggestions_response({"suggestions":["a","b"]})
check("hit public", r.headers["cache-control"]=="public, max-age=120, s-maxage=600")
check("hit no nextpage", "nextpage" not in json.loads(r.body))
check("hit body kept", json.loads(r.body)=={"suggestions":["a","b"]})
r=_suggestions_response({"suggestions":[]})
check("empty private", r.headers["cache-control"]=="private, max-age=30")
check("empty no nextpage", "nextpage" not in json.loads(r.body))
src=pathlib.Path("routers/videos/search.py").read_text()
check("cached uses suggestions response", "return _suggestions_response(cached[\"data\"])" in src)
check("empty not server-cached", 'if result["suggestions"]:' in src)
check("failure empty private", 'return _suggestions_response({"suggestions": []})' in src)
import core; from routers.pages import CURRENT_VERSION
check("version sync 1.87", core.APP_VERSION==CURRENT_VERSION==json.loads(pathlib.Path("version.json").read_text())["ver"]=="1.87")
check("links 186", sum("http" in l for l in pathlib.Path("routers/links_data.py").read_text().splitlines())==186)
print(f"\n{ok} passed, {fail} failed"); sys.exit(1 if fail else 0)
