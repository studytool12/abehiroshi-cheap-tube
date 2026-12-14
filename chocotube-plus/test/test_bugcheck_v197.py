"""v1.97 薄い動画情報の補完待ち上限の回帰テスト。"""
import asyncio
import json
import pathlib
import sys
import time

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
                "author": "", "lengthSeconds": 0, "videoThumbnails": []}

    async def hanging_meta(video_id):
        await asyncio.sleep(30)

    watch.proxy_parallel = fail_parallel
    watch._fetch_worker_videoinfo = thin_worker
    watch._fetch_player_metadata = hanging_meta
    watch._VIDEOINFO_CACHE.clear()
    try:
        t0 = time.time()
        resp = await watch.api_video_info("dQw4w9WgXcQ", request=None)
        elapsed = time.time() - t0
    finally:
        (watch.proxy_parallel, watch._fetch_worker_videoinfo,
         watch._fetch_player_metadata) = orig
        watch._VIDEOINFO_CACHE.clear()
    body = json.loads(resp.body)
    check("thin result returned after enrich budget",
          resp.status_code == 200 and body.get("title") == "T")
    check("enrich budget cuts hanging metadata", 2.5 < elapsed < 6)


asyncio.run(main())
if failures:
    print("FAILURES:", failures)
    sys.exit(1)
print("ALL PASS")
