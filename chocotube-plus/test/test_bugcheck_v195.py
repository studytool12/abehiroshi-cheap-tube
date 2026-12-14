"""v1.95 薄い動画メタデータを固定しない回帰テスト。"""
import asyncio
import json
import os
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
os.environ["VERCEL_API_BASE_URL"] = "https://vercel.example"

import core
from routers.videos import watch
from routers.pages import CURRENT_VERSION

ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        failures.append(name)


class FakeResp:
    status_code = 200

    def __init__(self, vd):
        self._vd = vd

    def json(self):
        return {"videoDetails": self._vd}


async def main():
    check("version sync",
          json.loads((ROOT / "version.json").read_text())["ver"]
          == core.APP_VERSION == CURRENT_VERSION)
    check("links 186",
          sum("http" in l for l in
              (ROOT / "routers/links_data.py").read_text().splitlines()) == 186)
    check("thin detection",
          watch._is_thin_videoinfo({"title": "T"})
          and not watch._is_thin_videoinfo({"title": "T", "author": "A"})
          and not watch._is_thin_videoinfo({"title": "T", "lengthSeconds": "10"})
          and not watch._is_thin_videoinfo({"error": "x"}))

    # 1経路目が薄い（旧キャッシュ）→ 2経路目の充実した結果を使う
    class TwoBaseClient:
        async def get(self, url, timeout=None):
            if "vercel.example" in url:
                return FakeResp({"title": "T", "author": "Auth",
                                 "channelId": "UCx", "lengthSeconds": "252",
                                 "viewCount": "9"})
            return FakeResp({"title": "T"})

    orig_client = watch.get_client

    async def fake_client():
        return TwoBaseClient()

    watch.get_client = fake_client
    try:
        meta = await watch._fetch_player_metadata("dQw4w9WgXcQ")
    finally:
        watch.get_client = orig_client
    check("thin first base falls through to rich second",
          meta and meta["author"] == "Auth" and meta["lengthSeconds"] == 252)
    check("thumbnail synthesized when missing",
          meta and meta["videoThumbnails"][0]["url"]
          == "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg")

    # 全経路が薄いときは薄い結果を返し、短TTL・短い共有キャッシュになる
    orig = (watch.proxy_parallel, watch._fetch_worker_videoinfo,
            watch._fetch_player_metadata)

    async def fail_parallel(category, path, override_instances=None):
        raise RuntimeError("down")

    async def fail_worker(video_id):
        return None

    async def thin_meta(video_id):
        return {"type": "video", "title": "T", "videoId": video_id,
                "author": "", "lengthSeconds": 0, "videoThumbnails": []}

    watch.proxy_parallel = fail_parallel
    watch._fetch_worker_videoinfo = fail_worker
    watch._fetch_player_metadata = thin_meta
    watch._VIDEOINFO_CACHE.clear()
    try:
        resp = await watch.api_video_info("dQw4w9WgXcQ", request=None)
        entry = watch._VIDEOINFO_CACHE.get("dQw4w9WgXcQ") or {}
    finally:
        (watch.proxy_parallel, watch._fetch_worker_videoinfo,
         watch._fetch_player_metadata) = orig
        watch._VIDEOINFO_CACHE.clear()
    check("thin result still 200", resp.status_code == 200)
    check("thin result short ttl", entry.get("ttl") == watch._VIDEOINFO_THIN_TTL)
    check("thin result short shared cache",
          resp.headers.get("cache-control") == "public, max-age=60, s-maxage=60")


asyncio.run(main())
if failures:
    print("FAILURES:", failures)
    sys.exit(1)
print("ALL PASS")
