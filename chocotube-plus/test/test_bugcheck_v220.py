"""v2.20: 動画情報キャッシュヒット・補助メタデータAPIのキャッシュ指定の回帰テスト"""
import json, sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from routers.videos.watch import _meta_json
ok=fail=0
def check(name, cond):
    global ok,fail
    print(("PASS " if cond else "FAIL ")+name); ok+=bool(cond); fail+=not cond
r=_meta_json({"videoId":"x","available":True}, True)
check("meta hit public", r.headers["cache-control"]=="public, max-age=300, s-maxage=3600")
check("meta hit body kept", json.loads(r.body)=={"videoId":"x","available":True})
r=_meta_json({"videoId":"x","available":False}, False)
check("meta empty private", r.headers["cache-control"]=="private, max-age=30")
r=_meta_json([], False)
check("meta empty list private", r.headers["cache-control"]=="private, max-age=30")
src=pathlib.Path("routers/videos/watch.py").read_text()
for name,needle in [
  ("transcript langs","return _meta_json(tracks, bool(tracks))"),
  ("transcript lines","return _meta_json(lines, bool(lines))"),
  ("sponsorblock cached","bool(cached[1])"),
  ("sponsorblock fresh","bool(segments)"),
  ("ryd/dearrow unavailable",'_meta_json({"videoId": video_id, "available": False}, False)'),
  ("ryd/dearrow available",'_meta_json({"videoId": video_id, "available": True, **result}, True)'),
  ("videoinfo cached thin-aware","_is_thin_videoinfo(cached[\"data\"])"),
  ("videoinfo inflight thin-aware","_is_thin_videoinfo(data)"),
]:
    check(name, needle in src)
check("no bare meta returns left", "return JSONResponse(lines)" not in src and "return JSONResponse(tracks)" not in src)
import core; from routers.pages import CURRENT_VERSION
check("version sync 2.20", core.APP_VERSION==CURRENT_VERSION==json.loads(pathlib.Path("version.json").read_text())["ver"]=="2.20")
check("links 186", sum("http" in l for l in pathlib.Path("routers/links_data.py").read_text().splitlines())==186)
print(f"\n{ok} passed, {fail} failed"); sys.exit(1 if fail else 0)
