"""v1.94 videoinfo 待ち予算の回帰テスト。

- Invidious が無応答でも予算で切れてプレイヤーメタデータへ進む
- videoinfo の Invidious 試行は動作確認済みインスタンスだけ
- Worker KV が長引いても予算で切れる
- プレイヤーメタデータに作者・尺・再生数・サムネが入る
- Worker/Vercel の trim がメタデータを残す
"""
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
    check("budgets under worker origin limit",
          watch._VIDEOINFO_INVIDIOUS_BUDGET
          + watch._VIDEOINFO_WORKER_BUDGET < 10)

    orig = (watch.proxy_parallel, watch._fetch_worker_videoinfo,
            watch._fetch_player_metadata,
            watch._VIDEOINFO_INVIDIOUS_BUDGET, watch._VIDEOINFO_WORKER_BUDGET)
    seen = {}

    async def hanging_parallel(category, path, override_instances=None):
        seen["override"] = override_instances
        await asyncio.sleep(30)

    async def hanging_worker(video_id):
        await asyncio.sleep(30)

    async def fake_meta(video_id):
        return {"type": "video", "title": "T", "videoId": video_id,
                "author": "A", "lengthSeconds": 252}

    watch.proxy_parallel = hanging_parallel
    watch._fetch_worker_videoinfo = hanging_worker
    watch._fetch_player_metadata = fake_meta
    watch._VIDEOINFO_INVIDIOUS_BUDGET = 0.2
    watch._VIDEOINFO_WORKER_BUDGET = 0.2
    watch._VIDEOINFO_CACHE.clear()
    try:
        t0 = time.time()
        resp = await watch.api_video_info("dQw4w9WgXcQ", request=None)
        elapsed = time.time() - t0
    finally:
        (watch.proxy_parallel, watch._fetch_worker_videoinfo,
         watch._fetch_player_metadata,
         watch._VIDEOINFO_INVIDIOUS_BUDGET,
         watch._VIDEOINFO_WORKER_BUDGET) = orig
        watch._VIDEOINFO_CACHE.clear()
    body = json.loads(resp.body)
    check("hanging sources cut by budget", elapsed < 2)
    check("metadata fallback after budget", resp.status_code == 200
          and body.get("title") == "T" and body.get("author") == "A")
    check("invidious limited to fallback instances",
          seen.get("override") == core.FALLBACK_INSTANCES)

    # プレイヤーメタデータの項目マッピング
    class FakeResp:
        status_code = 200

        def json(self):
            return {"videoDetails": {
                "title": "T", "author": "Auth", "channelId": "UCx",
                "lengthSeconds": "252", "viewCount": "12345",
                "shortDescription": "desc",
                "thumbnail": {"thumbnails": [
                    {"url": "https://i.ytimg.com/x.jpg",
                     "width": 480, "height": 360}]}}}

    class FakeClient:
        async def get(self, url, timeout=None):
            return FakeResp()

    orig_client = watch.get_client

    async def fake_client():
        return FakeClient()

    watch.get_client = fake_client
    try:
        meta = await watch._fetch_player_metadata("dQw4w9WgXcQ")
    finally:
        watch.get_client = orig_client
    check("player metadata enriched",
          meta and meta["author"] == "Auth" and meta["authorId"] == "UCx"
          and meta["lengthSeconds"] == 252 and meta["viewCount"] == 12345
          and meta["videoThumbnails"][0]["url"].endswith("x.jpg"))

    # trim 側がメタデータを残す
    for rel in ("cloudflare-worker/src/index.js",
                "vercel-edge/api/yt/player/[videoId].js"):
        src = (ROOT / rel).read_text()
        check(f"{rel} trim keeps metadata",
              "channelId: vd.channelId" in src
              and "slice(0, 2000)" in src
              and "lengthSeconds: vd.lengthSeconds" in src)


asyncio.run(main())
if failures:
    print("FAILURES:", failures)
    sys.exit(1)
print("ALL PASS")
