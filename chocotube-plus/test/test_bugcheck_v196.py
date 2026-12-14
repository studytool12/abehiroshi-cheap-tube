"""v1.96 Worker KV の薄い動画情報を補完する回帰テスト。"""
import asyncio
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import core
from routers.videos import watch
from routers.pages import CURRENT_VERSION

ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        failures.append(name)


async def main():
    check("version sync",
          json.loads((ROOT / "version.json").read_text())["ver"]
          == core.APP_VERSION == CURRENT_VERSION)
    check("links 186",
          sum("http" in l for l in
              (ROOT / "routers/links_data.py").read_text().splitlines()) == 186)

    orig = (watch.proxy_parallel, watch._fetch_worker_videoinfo,
            watch._fetch_player_metadata)

    async def fail_parallel(category, path, override_instances=None):
        raise RuntimeError("down")

    async def thin_worker(video_id):
        return {"type": "video", "title": "T", "videoId": video_id,
                "author": "", "lengthSeconds": 0, "videoThumbnails": [],
                "_source": "player-metadata"}

    async def rich_meta(video_id):
        return {"type": "video", "title": "T", "videoId": video_id,
                "author": "Auth", "lengthSeconds": 252,
                "videoThumbnails": [{"url": "https://i.ytimg.com/x.jpg"}]}

    watch.proxy_parallel = fail_parallel
    watch._fetch_worker_videoinfo = thin_worker
    watch._fetch_player_metadata = rich_meta
    watch._VIDEOINFO_CACHE.clear()
    try:
        resp = await watch.api_video_info("dQw4w9WgXcQ", request=None)
    finally:
        (watch.proxy_parallel, watch._fetch_worker_videoinfo,
         watch._fetch_player_metadata) = orig
        watch._VIDEOINFO_CACHE.clear()
    body = json.loads(resp.body)
    check("thin worker result enriched", body.get("author") == "Auth"
          and body.get("lengthSeconds") == 252)
    check("enriched result normal shared cache",
          resp.headers.get("cache-control")
          == "public, max-age=300, s-maxage=3600")

    src = (ROOT / "cloudflare-worker/src/index.js").read_text()
    check("worker thin not fresh",
          "!isThinVideoinfo(envelope.data)" in src
          and "isThinVideoinfo(freshData) ? 300" in src
          and "isThinVideoinfo(obj)" in src)


asyncio.run(main())
if failures:
    print("FAILURES:", failures)
    sys.exit(1)
print("ALL PASS")
