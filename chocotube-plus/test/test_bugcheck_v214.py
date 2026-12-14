import sys; sys.path.insert(0,'.')
from routers.videos.shorts import _shorts_response, _NO_STORE
r=_shorts_response({"items":[{"videoId":"x"}],"contKey":None})
assert r.headers["cache-control"]=="public, max-age=300, s-maxage=3600", r.headers
r=_shorts_response({"items":[],"page":1})
assert r.headers["cache-control"]=="private, max-age=30"
assert _NO_STORE["Cache-Control"]=="no-store"
src=open('routers/videos/shorts.py').read()
assert src.count('_shorts_response({')==3
assert 'status_code=502, headers=_NO_STORE' in src
print("PASS 5/5")
