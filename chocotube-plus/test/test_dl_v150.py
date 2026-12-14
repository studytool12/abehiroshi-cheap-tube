"""v1.50 ダウンロード改善の単体テスト。

検証すること:
- _ny 正規化で統合形式（itag 18 / 22）が formatStreams に入る
- _dlstream_server_fallback：player 側に統合形式が無いときだけ
  videoinfo の formatStreams で補い、あるときは混ぜない
- レベル制限が統合形式にも適用される（VIP は 720p まで、一般は 144p）
- /download：googlevideo は Worker プロキシへ 302（回数カウントは
  1回だけ）、一般は 403 で消費しない、owner は消費しない、
  サムネイル（ytimg）は従来通り直接 302
- companion の高速見切り（_comp_player_ext_one の max_fails=1 で
  失敗1回で即 None、既定の max_fails=2 では 2回で None）

実行: python3 test/test_dl_v150.py
"""

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import httpx
from starlette.requests import Request

import core
from routers.videos import download as dl_router
from routers.videos import watch as watch_router


def make_request() -> Request:
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/download",
        "headers": [],
        "client": ("203.0.113.1", 12345),
        "query_string": b"",
        "scheme": "http",
        "server": ("testserver", 80),
    }
    return Request(scope)


def muxed(itag, label, url):
    return {
        "url": url, "itag": str(itag), "type": "video/mp4",
        "quality": label, "qualityLabel": label, "fps": 30,
        "size": "640x360", "bitrate": "500000", "container": "mp4",
        "encoding": "H.264",
    }


def main() -> int:
    failures = []

    def check(name, cond, detail=""):
        print(("PASS " if cond else "FAIL ") + name + (f" :: {detail}" if detail and not cond else ""))
        if not cond:
            failures.append(name)

    # ── 1. _ny：統合形式が formatStreams に入る ──
    raw = {
        "formats": [
            {"itag": 18, "url": "https://gv/18", "mimeType": 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', "quality": "medium", "qualityLabel": "360p", "width": 640, "height": 360, "bitrate": 500000},
            {"itag": 22, "url": "https://gv/22", "mimeType": 'video/mp4; codecs="avc1.64001F, mp4a.40.2"', "quality": "hd720", "qualityLabel": "720p", "width": 1280, "height": 720, "bitrate": 2000000},
        ],
        "adaptiveFormats": [
            {"itag": 136, "url": "https://gv/136", "mimeType": 'video/mp4; codecs="avc1.64001f"', "quality": "hd720", "qualityLabel": "720p", "width": 1280, "height": 720, "bitrate": 1500000},
            {"itag": 140, "url": "https://gv/140", "mimeType": 'audio/mp4; codecs="mp4a.40.2"', "quality": "tiny", "qualityLabel": "", "bitrate": 128000},
        ],
    }
    out = watch_router._ny(raw, source="test")
    check("_ny: 統合形式 itag18/22 が formatStreams に入る",
          [f["itag"] for f in out["formatStreams"]] == ["22", "18"],
          str([f["itag"] for f in out["formatStreams"]]))
    check("_ny: adaptive は adaptiveFormats に入る",
          [f["itag"] for f in out["adaptiveFormats"]] == ["136", "140"])

    # ── 2. レベル制限は統合形式にも適用される ──
    data = {
        "formatStreams": [muxed(37, "1080p", "m1080"), muxed(22, "720p", "m720"), muxed(18, "360p", "m360"), muxed(17, "144p", "m144")],
        "adaptiveFormats": [],
    }
    out = watch_router._limit_formats_for_role(data, "vip")
    check("VIP: 統合形式は 720p まで（1080p は落ちる）",
          [f["url"] for f in out["formatStreams"]] == ["m720", "m360", "m144"],
          str([f["url"] for f in out["formatStreams"]]))
    out = watch_router._limit_formats_for_role(data, "general")
    check("一般: 統合形式は 144p のみ",
          [f["url"] for f in out["formatStreams"]] == ["m144"],
          str([f["url"] for f in out["formatStreams"]]))
    out = watch_router._limit_formats_for_role(data, "premium")
    check("プレミアム: 統合形式は無制限",
          [f["url"] for f in out["formatStreams"]] == ["m1080", "m720", "m360", "m144"])

    # ── 3. フォールバック：統合形式の補完 ──
    async def fallback_cases():
        results = {}
        orig_self = watch_router._fetch_self_innertube
        orig_info = watch_router._fetch_worker_videoinfo
        orig_alt = watch_router._fetch_alt_invidious
        try:
            async def fake_info(_vid):
                return {
                    "title": "t", "author": "a", "viewCount": 1, "publishedText": "",
                    "videoThumbnails": [], "storyboards": [],
                    "formatStreams": [muxed(18, "360p", "info18")],
                    "adaptiveFormats": [],
                }

            async def fake_alt(_vid):
                return None, None

            watch_router._fetch_worker_videoinfo = fake_info
            watch_router._fetch_alt_invidious = fake_alt

            # player 側に統合形式が無い → videoinfo で補う
            async def self_adaptive_only(_vid):
                return {"formatStreams": [], "adaptiveFormats": [muxed(136, "720p", "ad136")],
                        "_source": "innertube-self-worker", "title": "t"}

            watch_router._fetch_self_innertube = self_adaptive_only
            out = await watch_router._dlstream_server_fallback("dQw4w9WgXcQ")
            results["supplemented"] = [f["url"] for f in out["formatStreams"]] if out else None

            # player 側に統合形式がある → videoinfo の形式は混ぜない
            async def self_with_muxed(_vid):
                return {"formatStreams": [muxed(18, "360p", "self18")],
                        "adaptiveFormats": [], "_source": "innertube-self-worker", "title": "t"}

            watch_router._fetch_self_innertube = self_with_muxed
            out = await watch_router._dlstream_server_fallback("dQw4w9WgXcQ")
            results["not_mixed"] = [f["url"] for f in out["formatStreams"]] if out else None
        finally:
            watch_router._fetch_self_innertube = orig_self
            watch_router._fetch_worker_videoinfo = orig_info
            watch_router._fetch_alt_invidious = orig_alt
        return results

    fb = asyncio.run(fallback_cases())
    check("フォールバック: 統合形式が無いとき videoinfo で補う",
          fb["supplemented"] == ["info18"], str(fb))
    check("フォールバック: 統合形式があるときは混ぜない",
          fb["not_mixed"] == ["self18"], str(fb))

    # ── 4. /download の誘導とカウント ──
    async def download_cases():
        results = {}
        consume_calls = {"n": 0}
        orig_role = dl_router._role_of
        orig_consume = dl_router._worker_dl_consume
        orig_emergency = core.is_emergency

        async def fake_consume(_token, _url=""):
            consume_calls["n"] += 1
            return True, {"allowed": True, "used": 1, "remaining": 9, "limit": 10}

        async def no_emergency():
            return False

        dl_router._worker_dl_consume = fake_consume
        core.is_emergency = no_emergency
        gv_url = "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1&itag=22"
        try:
            async def role_vip(_req):
                return "vip"

            dl_router._role_of = role_vip
            resp = await dl_router.download(make_request(), url=gv_url, filename="movie_720p.mp4", via="")
            results["vip"] = (resp.status_code, resp.headers.get("location", ""), consume_calls["n"])

            async def role_owner(_req):
                return "owner"

            dl_router._role_of = role_owner
            before = consume_calls["n"]
            resp = await dl_router.download(make_request(), url=gv_url, filename="movie_720p.mp4", via="")
            results["owner"] = (resp.status_code, resp.headers.get("location", ""), consume_calls["n"] - before)

            async def role_none(_req):
                return None

            dl_router._role_of = role_none
            before = consume_calls["n"]
            resp = await dl_router.download(make_request(), url=gv_url, filename="movie_720p.mp4", via="")
            results["general"] = (resp.status_code, consume_calls["n"] - before, resp.body.decode("utf-8", "ignore"))

            # サムネイルは従来通り googlevideo ではなく ytimg 直接
            dl_router._role_of = role_vip
            thumb_url = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"
            resp = await dl_router.download(make_request(), url=thumb_url, filename="thumb.jpg", via="")
            results["thumb"] = (resp.status_code, resp.headers.get("location", ""))
        finally:
            dl_router._role_of = orig_role
            dl_router._worker_dl_consume = orig_consume
            core.is_emergency = orig_emergency
        return results

    dl = asyncio.run(download_cases())
    status, loc, n = dl["vip"]
    check("VIP: googlevideo は Worker プロキシへ 302・カウントは1回だけ",
          status == 302 and loc.startswith(dl_router.WORKER_BASE_URL + "/api/dl/proxy?u=") and n == 1,
          str(dl["vip"]))
    status, loc, n = dl["owner"]
    check("owner: Worker プロキシへ 302・カウントしない",
          status == 302 and "/api/dl/proxy?u=" in loc and n == 0, str(dl["owner"]))
    status, n, body = dl["general"]
    check("一般: 403 で弾かれ、カウントしない",
          status == 403 and n == 0 and "download_requires_vip" in body, str(dl["general"]))
    status, loc = dl["thumb"]
    check("サムネイル: 従来通り ytimg へ直接 302",
          status == 302 and loc.startswith("https://i.ytimg.com/"), str(dl["thumb"]))

    # ── 5. companion の高速見切り ──
    async def comp_cases():
        calls = {"n": 0}

        class DeadClient:
            async def post(self, *a, **kw):
                calls["n"] += 1
                raise httpx.ConnectError("down")

        async def fake_get_client():
            return DeadClient()

        orig_get_client = watch_router.get_client
        orig_sleep = asyncio.sleep

        async def no_sleep(_s):
            return None

        watch_router.get_client = fake_get_client
        asyncio.sleep = no_sleep
        try:
            calls["n"] = 0
            r = await watch_router._comp_player_ext_one(
                "https://companion.invalid", "dQw4w9WgXcQ",
                deadline_s=10, max_fails=1,
                timeout=httpx.Timeout(connect=2.0, read=5.0, write=3.0, pool=2.0),
            )
            fast = (r, calls["n"])
            calls["n"] = 0
            r = await watch_router._comp_player_ext_one("https://companion.invalid", "dQw4w9WgXcQ")
            normal = (r, calls["n"])
        finally:
            watch_router.get_client = orig_get_client
            asyncio.sleep = orig_sleep
        return fast, normal

    fast, normal = asyncio.run(comp_cases())
    check("companion 高速見切り: max_fails=1 で失敗1回で None",
          fast[0] is None and fast[1] == 1, str(fast))
    check("companion 既定: max_fails=2 で失敗2回で None（再生系の挙動は不変）",
          normal[0] is None and normal[1] == 2, str(normal))

    print()
    if failures:
        print(f"{len(failures)} 件失敗: {failures}")
        return 1
    print("全テスト合格")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
