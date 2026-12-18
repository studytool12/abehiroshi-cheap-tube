"""v1.92 緊急修理の回帰テスト。

- レジストリの到達不能ホスト（.onion/.i2p/.ygg）が除外される
- 動作確認済みフォールバックがインスタンス一覧の先頭に来る
- 単一取得元（Sia等）の失敗時にフロントが auto へフォールバックする
- Invidious 全滅時でも videoinfo がプレイヤーメタデータで返る
"""
import asyncio
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import core
from routers.videos import watch

ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        failures.append(name)


async def main():
    # レジストリ除外
    class FakeResp:
        def raise_for_status(self):
            pass

        def json(self):
            return [
                ["inv.example.net"],
                ["x.onion"],
                ["y.i2p"],
                ["z.ygg"],
                ["nodot"],
            ]

    class FakeClient:
        async def get(self, url, timeout=None):
            return FakeResp()

    orig_client = core.get_client
    core.get_client = lambda: _async_value(FakeClient())
    try:
        hosts = await core._fetch_registry_instances()
    finally:
        core.get_client = orig_client
    check("registry excludes unreachable", hosts == ["https://inv.example.net"])

    # フォールバック優先
    core.category_cache.pop(core._INVIDIOUS_LIST_KEY, None)
    orig_registry = core._fetch_registry_instances

    async def fake_registry():
        return ["https://inv.example.net"]

    core._fetch_registry_instances = fake_registry
    try:
        merged = await core._fetch_invidious_list()
    finally:
        core._fetch_registry_instances = orig_registry
        core.category_cache.pop(core._INVIDIOUS_LIST_KEY, None)
    check("fallback instances first",
          merged[: len(core.FALLBACK_INSTANCES)] == core.FALLBACK_INSTANCES)

    # videoinfo: Invidious 失敗 → プレイヤーメタデータ
    orig_parallel = watch.proxy_parallel
    orig_meta = watch._fetch_player_metadata
    orig_worker_info = watch._fetch_worker_videoinfo

    async def failing_parallel(*a, **k):
        raise Exception("all instances failed")

    async def fake_meta(video_id):
        return {"type": "video", "title": "T", "videoId": video_id,
                "formatStreams": [{"url": "https://example.invalid/x"}]}

    async def no_worker_info(video_id):
        return None

    watch.proxy_parallel = failing_parallel
    watch._fetch_player_metadata = fake_meta
    watch._fetch_worker_videoinfo = no_worker_info
    watch._VIDEOINFO_CACHE.clear()
    try:
        resp = await watch.api_video_info("dQw4w9WgXcQ", request=None)
    finally:
        watch.proxy_parallel = orig_parallel
        watch._fetch_player_metadata = orig_meta
        watch._fetch_worker_videoinfo = orig_worker_info
        watch._VIDEOINFO_CACHE.clear()
    import json as _json

    body = _json.loads(resp.body)
    check("videoinfo metadata fallback 200", resp.status_code == 200)
    check("videoinfo metadata fallback title", body.get("title") == "T")
    check("videoinfo public strips formats", "formatStreams" not in body)

    # フロント: 単一取得元の auto フォールバック
    js = (ROOT / "templates/static/js/watch/watch-controls.js").read_text()
    for src in ("sia", "acethinker", "freemake", "zernio", "invidious"):  # v2.61 rapidapi削除
        check(f"frontend {src} falls back to auto",
              f"src === '{src}'" in js and "fetchAutoRace(videoId, invPath)" in js)
    check("frontend sia catch present",
          "fetchSiaStream(videoId).then(_requirePlayable).catch(() => fetchAutoRace" in js)


async def _async_value(v):
    return v


asyncio.run(main())
if failures:
    print("FAILURES:", failures)
    sys.exit(1)
print("ALL PASS")
