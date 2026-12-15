import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from routers.proxy.proxy import _proxy_cache_headers, _has_content
cases=[
 (("search",[{"videoId":"x"}]),"public, max-age=300, s-maxage=3600"),
 (("search",[]),"private, max-age=30"),
 (("trending",{"videos":[]}),"private, max-age=30"),
 (("channel_videos",{"videos":[{"videoId":"x"}]}),"public, max-age=300, s-maxage=3600"),
 (("video",{"title":"t","formatStreams":[]}),"no-store"),
 (("comments",{"error":"x"}),"private, max-age=30"),
]
for args,exp in cases:
    got=_proxy_cache_headers(*args)["Cache-Control"]; assert got==exp,(args,got,exp); print("PASS",args[0],got)
src=pathlib.Path(__file__).resolve().parents[1].joinpath("routers/proxy/proxy.py").read_text()
assert "headers = dict(_NO_STORE)" in src and src.count("headers=_NO_STORE")>=4
print("PASS proxy_stream/errors no-store")
