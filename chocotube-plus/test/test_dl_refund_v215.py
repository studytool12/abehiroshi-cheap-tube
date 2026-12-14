"""v2.15 DL失敗時の回数返金（領収書方式）のテスト。

- googlevideo DL: 消費時に領収書を受け取り、WorkerプロキシURLへ r= で渡す
- 二重消費防止に当たった再要求では領収書を付けない（消費していない）
- owner は消費も領収書もなし
- サムネイルは領収書なしで直接302
実行: python3 test/test_dl_refund_v215.py
"""
import asyncio
import hashlib
import json
import os
import pathlib
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from starlette.requests import Request

import core
from routers.videos import download as dl_router

fails = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f" :: {detail}" if detail and not cond else ""))
    if not cond:
        fails.append(name)

def make_request():
    return Request({"type": "http", "method": "GET", "path": "/download",
                    "headers": [], "client": ("203.0.113.1", 12345),
                    "query_string": b"", "scheme": "http",
                    "server": ("testserver", 80)})

async def cases():
    out = {}
    calls = []
    orig = (dl_router._role_of, dl_router._worker_dl_consume, core.is_emergency)
    async def fake_consume(token, url=""):
        calls.append(url)
        return True, {"allowed": True, "used": 1, "remaining": 9, "limit": 10,
                      "receipt": "11111111-2222-3333-4444-555555555555"}
    async def no_emergency():
        return False
    dl_router._worker_dl_consume = fake_consume
    core.is_emergency = no_emergency
    gv = "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1&itag=22&id=abc"
    try:
        dl_router._dl_recent_consumes.clear()
        async def vip(_r): return "vip"
        dl_router._role_of = vip
        r1 = await dl_router.download(make_request(), url=gv, filename="m.mp4", via="")
        out["r1"] = (r1.status_code, r1.headers.get("location", ""), list(calls))
        r2 = await dl_router.download(make_request(), url=gv, filename="m.mp4", via="")
        out["r2"] = (r2.status_code, r2.headers.get("location", ""), len(calls))
        async def owner(_r): return "owner"
        dl_router._role_of = owner
        r3 = await dl_router.download(make_request(), url=gv, filename="o.mp4", via="")
        out["r3"] = (r3.status_code, r3.headers.get("location", ""), len(calls))
        dl_router._role_of = vip
        r4 = await dl_router.download(make_request(),
            url="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
            filename="t.jpg", via="")
        out["r4"] = (r4.status_code, r4.headers.get("location", ""), list(calls))
    finally:
        dl_router._role_of, dl_router._worker_dl_consume, core.is_emergency = orig
        dl_router._dl_recent_consumes.clear()
    return out

res = asyncio.run(cases())
check("vip 302 with receipt", res["r1"][0] == 302 and "&r=11111111-2222-3333-4444-555555555555" in res["r1"][1], str(res["r1"]))
check("consume got target url", res["r1"][2] and res["r1"][2][0].startswith("https://rr1---sn-test.googlevideo.com/"))
check("dedupe retry no new consume, no receipt", res["r2"][0] == 302 and "&r=" not in res["r2"][1] and res["r2"][2] == 1, str(res["r2"]))
check("owner no consume no receipt", res["r3"][0] == 302 and "&r=" not in res["r3"][1] and res["r3"][2] == 1, str(res["r3"]))
check("thumbnail direct, no consume at all", res["r4"][0] == 302 and "ytimg" in res["r4"][1] and len(res["r4"][2]) == 1, str(res["r4"]))

ver = json.loads(pathlib.Path("version.json").read_text())["ver"]
check("version sync", ver == core.APP_VERSION)
from routers.pages import CURRENT_VERSION
check("current version sync", CURRENT_VERSION == ver)
import routers.links_data as links
check("links 186", len(links.DISTRIBUTION_LINKS) == 186)
check("worker receipt settle present",
      "_dlReceiptSettle" in pathlib.Path("cloudflare-worker/src/index.js").read_text())

print(f"\n{ 'ALL PASS' if not fails else 'FAILURES: ' + ', '.join(fails)}")
sys.exit(1 if fails else 0)
