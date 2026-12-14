"""v1.88: チャンネルホーム空・エラーとインスタンス一覧空を共有キャッシュに残さない回帰テスト"""
import json, sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from routers.videos.channel import _channel_home_response, _instances_response
ok=fail=0
def check(name, cond):
    global ok,fail
    print(("PASS " if cond else "FAIL ")+name); ok+=bool(cond); fail+=not cond
hit={"current_tab":{"content":{"contents":[{"type":"Shelf"}]}}}
r=_channel_home_response(hit)
check("home hit public", r.headers["cache-control"]=="public, max-age=120, s-maxage=600")
check("home hit body kept", json.loads(r.body)==hit)
for name,data in [("error",{"error":"x"}),("empty sections",{"current_tab":{"content":{"contents":[]}}}),("no tab",{}),("non-dict",[])]:
    r=_channel_home_response(data)
    check(f"home {name} private", r.headers["cache-control"]=="private, max-age=30")
r=_instances_response({"video":["a"],"search":[]})
check("instances hit public", r.headers["cache-control"]=="public, max-age=120, s-maxage=600")
check("instances body kept", json.loads(r.body)=={"all":{"video":["a"],"search":[]}})
for name,data in [("all empty",{"video":[],"search":[]}),("empty dict",{})]:
    r=_instances_response(data)
    check(f"instances {name} private", r.headers["cache-control"]=="private, max-age=30")
src=pathlib.Path("routers/videos/channel.py").read_text()
check("route uses home response", "return _channel_home_response(resp.json())" in src)
check("route uses instances response", "return _instances_response(all_instances)" in src)
import core; from routers.pages import CURRENT_VERSION
check("version sync 1.88", core.APP_VERSION==CURRENT_VERSION==json.loads(pathlib.Path("version.json").read_text())["ver"]=="1.88")
check("links 186", sum("http" in l for l in pathlib.Path("routers/links_data.py").read_text().splitlines())==186)
print(f"\n{ok} passed, {fail} failed"); sys.exit(1 if fail else 0)
