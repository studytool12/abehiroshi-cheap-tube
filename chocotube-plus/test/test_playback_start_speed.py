"""v1.47 再生開始の高速化の単体テスト（サーバー側）。

検証すること:
- routers.pages の _SERVER_VIDEOINFO_TIMEOUT が 0.9秒になっている
  （v1.64 の 2.0秒から短縮。動画情報は再生開始をブロックしない一方、
  ここで待つ時間はそのまま /watch の TTFB になるため）
- Worker 取得が遅い（KV ミス相当）場合、_server_videoinfo は上限で
  諦めて None を返し、ページ応答を長時間止めない
- Worker 取得が速い場合は従来通り、表示用に絞った dict を返す
  （recommendedVideos は8件まで）
- プロセス内キャッシュに当たれば取得関数を呼ばず即返る

実行: python3 test/test_playback_start_speed.py （fastapi / httpx が必要）
"""

import asyncio
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from routers import pages as pages_router
from routers.videos import watch as watch_router

VIDEO_ID = "dQw4w9WgXcQ"

FAKE_INFO = {
    "videoId": VIDEO_ID,
    "title": "テスト動画",
    "author": "テストチャンネル",
    "authorId": "UCtest",
    "viewCount": 12345,
    "lengthSeconds": 600,
    "recommendedVideos": [{"videoId": f"v{i:010d}"} for i in range(12)],
    "formatStreams": [{"url": "https://example.invalid/x"}],  # 含まれないはず
    "adaptiveFormats": [{"url": "https://example.invalid/y"}],  # 含まれないはず
}


async def main() -> None:
    passed = 0

    # 1) 待機上限が 0.9秒になっている
    assert pages_router._SERVER_VIDEOINFO_TIMEOUT == 0.9, pages_router._SERVER_VIDEOINFO_TIMEOUT
    passed += 1

    orig_fetch = watch_router._fetch_worker_videoinfo
    try:
        # 2) 遅い取得（5秒）は上限で諦めて None、かつ 1.5秒未満で返る
        async def slow_fetch(_vid):
            await asyncio.sleep(5)
            return dict(FAKE_INFO)

        watch_router._fetch_worker_videoinfo = slow_fetch
        watch_router._VIDEOINFO_CACHE.clear()
        t0 = time.monotonic()
        result = await pages_router._server_videoinfo(VIDEO_ID)
        elapsed = time.monotonic() - t0
        assert result is None, result
        assert elapsed < 1.5, f"too slow: {elapsed:.2f}s"
        passed += 1

        # 3) 速い取得は絞り込み済みの dict を返す
        async def fast_fetch(_vid):
            return dict(FAKE_INFO)

        watch_router._fetch_worker_videoinfo = fast_fetch
        watch_router._VIDEOINFO_CACHE.clear()
        result = await pages_router._server_videoinfo(VIDEO_ID)
        assert result is not None and result["title"] == "テスト動画", result
        assert "formatStreams" not in result and "adaptiveFormats" not in result
        assert len(result["recommendedVideos"]) == 8
        assert result["_source"] == "server"
        passed += 1

        # 4) キャッシュヒット時は取得関数を呼ばない（呼ばれたら例外）
        async def forbidden_fetch(_vid):
            raise AssertionError("cache hit must not call fetch")

        watch_router._fetch_worker_videoinfo = forbidden_fetch
        result = await pages_router._server_videoinfo(VIDEO_ID)
        assert result is not None and result["title"] == "テスト動画", result
        passed += 1
    finally:
        watch_router._fetch_worker_videoinfo = orig_fetch
        watch_router._VIDEOINFO_CACHE.clear()

    print(f"OK: {passed} cases passed")


if __name__ == "__main__":
    asyncio.run(main())
