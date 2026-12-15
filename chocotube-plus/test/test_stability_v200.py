"""v2.00 大改造・バグ安定化担当の回帰テスト。

- proxy_parallel 全体デッドライン（予算切れでフォールバック返却）
- エラーボディ（HTTP200）を成功扱いせず次インスタンスへ＋健全性記録
- 全滅時の stale-if-error
- videoinfo 空メタデータを成功として返さない／全体9秒予算
- altstream 45秒・検索8秒等の予算定数
- 自前Innertube single-flight・経路クールダウン（autoで死んだ経路を飛ばす）
- selfsearch single-flight・stale-if-error
- DL二重消費キーが署名URLの変化で変わらない
- 未処理例外500／422／proxy不明パスが統一JSONになる
"""
import asyncio
import json
import pathlib
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import core
from routers.pages import CURRENT_VERSION
from routers.videos import download as dl
from routers.videos import search as search_router
from routers.videos import watch

ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        failures.append(name)


async def proxy_cases():
    orig_try = core._try_instance
    core._proxy_resp_cache.clear()
    core._proxy_inflight.clear()
    core._INSTANCE_HEALTH.clear()
    try:
        # 予算切れ: 1件目が有効でない成功（フォールバック保持）、
        # 2件目が無応答 → 予算で切ってフォールバックを返す
        async def try_fallback_then_hang(base, path):
            if base.endswith("a.example"):
                return {"data": {"videos": []}, "used_instance": base}
            await asyncio.sleep(30)

        core._try_instance = try_fallback_then_hang
        t0 = time.monotonic()
        result = await core.proxy_parallel(
            "channel_videos", "/api/v1/channels/x/videos",
            prefer_valid_videos=True,
            override_instances=["https://a.example", "https://b.example"],
            budget=0.4)
        check("proxy budget returns fallback",
              result["used_instance"].endswith("a.example")
              and time.monotonic() - t0 < 2)
        check("proxy budget timeout records health",
              "https://b.example" in core._INSTANCE_HEALTH)

        # エラーボディは成功にせず次へ進む
        core._INSTANCE_HEALTH.clear()

        async def try_error_then_ok(base, path):
            if base.endswith("a.example"):
                return {"data": {"error": "boom"}, "used_instance": base}
            return {"data": {"title": "T"}, "used_instance": base}

        core._try_instance = try_error_then_ok
        result = await core.proxy_parallel(
            "video", "/api/v1/videos/dQw4w9WgXcQ",
            override_instances=["https://a.example", "https://b.example"],
            budget=5.0)
        check("proxy error body falls through",
              result["data"].get("title") == "T")
        check("proxy error body records failure",
              "https://a.example" in core._INSTANCE_HEALTH)

        # 全滅時は stale キャッシュを返す
        core._proxy_resp_cache.clear()
        core._proxy_cache_set(
            "search:/api/v1/search?q=x",
            {"data": {"results": [{"videoId": "v"}]},
             "used_instance": "https://a.example"}, ttl=180)
        entry = core._proxy_resp_cache["search:/api/v1/search?q=x"]
        entry["time"] = time.time() - 600  # TTL切れ・stale窓内

        async def try_fail(base, path):
            raise RuntimeError("down")

        core._try_instance = try_fail
        result = await core.proxy_parallel(
            "search", "/api/v1/search?q=x", budget=5.0)
        check("proxy stale-if-error",
              result["data"]["results"][0]["videoId"] == "v")

        # stale窓を過ぎた結果は返さない
        entry["time"] = time.time() - 7200
        try:
            await core.proxy_parallel(
                "search", "/api/v1/search?q=x", budget=5.0)
            check("proxy too-old stale not returned", False)
        except Exception:
            check("proxy too-old stale not returned", True)
    finally:
        core._try_instance = orig_try
        core._proxy_resp_cache.clear()
        core._proxy_inflight.clear()
        core._INSTANCE_HEALTH.clear()


async def videoinfo_cases():
    orig = (watch.proxy_parallel, watch._fetch_worker_videoinfo,
            watch._fetch_player_metadata, watch._VIDEOINFO_BUDGET)
    watch._VIDEOINFO_CACHE.clear()
    watch._videoinfo_inflight.clear()
    try:
        async def empty_parallel(category, path, override_instances=None):
            return {"data": {}}

        async def no_worker(video_id):
            return None

        async def no_meta(video_id):
            return None

        watch.proxy_parallel = empty_parallel
        watch._fetch_worker_videoinfo = no_worker
        watch._fetch_player_metadata = no_meta
        resp = await watch.api_video_info("dQw4w9WgXcQ", request=None)
        check("videoinfo empty is 502 not cached success",
              resp.status_code == 502
              and "dQw4w9WgXcQ" not in watch._VIDEOINFO_CACHE)

        # 全段が無応答でも全体予算で切れる
        async def hang_parallel(category, path, override_instances=None):
            await asyncio.sleep(30)

        async def hang(video_id):
            await asyncio.sleep(30)

        watch.proxy_parallel = hang_parallel
        watch._fetch_worker_videoinfo = hang
        watch._fetch_player_metadata = hang
        watch._VIDEOINFO_BUDGET = 0.6
        t0 = time.monotonic()
        resp = await watch.api_video_info("dQw4w9WgXcQ", request=None)
        check("videoinfo total deadline",
              resp.status_code == 502 and time.monotonic() - t0 < 3)
    finally:
        (watch.proxy_parallel, watch._fetch_worker_videoinfo,
         watch._fetch_player_metadata, watch._VIDEOINFO_BUDGET) = orig
        watch._VIDEOINFO_CACHE.clear()
        watch._videoinfo_inflight.clear()


async def self_chain_cases():
    orig_once = watch._fetch_self_innertube_once
    watch._SELF_INFLIGHT.clear()
    try:
        calls = {"n": 0}

        async def slow_once(video_id, route, deadline, *args, **kwargs):  # v2.02: v2.01で引数が増えたため追随
            calls["n"] += 1
            await asyncio.sleep(0.2)
            return {"formatStreams": [{"url": "u"}], "adaptiveFormats": []}

        watch._fetch_self_innertube_once = slow_once
        outs = await asyncio.gather(*[
            watch._fetch_self_innertube("dQw4w9WgXcQ") for _ in range(3)])
        check("self innertube single-flight",
              calls["n"] == 1 and all(outs))
    finally:
        watch._fetch_self_innertube_once = orig_once
        watch._SELF_INFLIGHT.clear()

    # 経路クールダウン: vercel/cloudflare が冷却中なら auto は飛ばす
    orig_routes = (watch._fetch_via_direct, watch._fetch_via_vercel,
                   watch._fetch_via_instance, watch._fetch_via_gas)
    watch._ROUTE_HEALTH.clear()
    watch._SELF_CACHE.clear()
    try:
        async def direct_none(video_id, cache_key, deadline=None):
            return None

        async def must_not_call(video_id, cache_key, deadline=None):
            raise AssertionError("cooling route called")

        async def gas_ok(video_id, cache_key, deadline=None):
            return {"formatStreams": [{"url": "u"}], "adaptiveFormats": []}

        watch._fetch_via_direct = direct_none
        watch._fetch_via_vercel = must_not_call
        watch._fetch_via_instance = must_not_call
        watch._fetch_via_gas = gas_ok
        watch._route_record_failure("vercel")
        watch._route_record_failure("instance")
        out = await watch._fetch_self_innertube_once(
            "dQw4w9WgXcQ", "auto", time.monotonic() + 10)
        check("auto skips cooling routes", bool(out))
        check("route cooldown recorded",
              watch._route_cooling("vercel")
              and watch._route_cooling("instance"))
        watch._route_record_success("vercel")
        check("route success clears cooldown",
              not watch._route_cooling("vercel"))
    finally:
        (watch._fetch_via_direct, watch._fetch_via_vercel,
         watch._fetch_via_instance, watch._fetch_via_gas) = orig_routes
        watch._ROUTE_HEALTH.clear()
        watch._SELF_CACHE.clear()


class FakeResp:
    def __init__(self, data):
        self.is_success = True
        self._data = data

    def json(self):
        return self._data


async def search_cases():
    orig_client = search_router.get_client
    search_router._SELFSEARCH_CACHE.clear()
    search_router._SELFSEARCH_INFLIGHT.clear()
    try:
        calls = {"n": 0}

        class SlowClient:
            async def get(self, url, params=None, timeout=None):
                calls["n"] += 1
                await asyncio.sleep(0.2)
                return FakeResp({"results": [
                    {"type": "video", "videoId": "v1", "title": "T"}],
                    "nextpage": None})

        async def fake_client():
            return SlowClient()

        search_router.get_client = fake_client
        resps = await asyncio.gather(*[
            search_router.api_self_search(q="hello") for _ in range(3)])
        check("selfsearch single-flight",
              calls["n"] == 1
              and all(r.status_code == 200 for r in resps))

        # 全経路失敗時は stale を返す
        search_router._SELFSEARCH_CACHE.clear()
        search_router._SELFSEARCH_CACHE["self:hello:::::"] = {
            "data": {"results": [{"videoId": "old"}], "_source": "self"},
            "time": time.time() - 99999,
        }

        class FailClient:
            async def get(self, url, params=None, timeout=None):
                raise RuntimeError("down")

        async def fail_client():
            return FailClient()

        search_router.get_client = fail_client
        resp = await search_router.api_self_search(
            q="hello", nextpage=None, sort=None, date=None,
            duration=None, type=None)
        body = json.loads(resp.body)
        check("selfsearch stale-if-error",
              resp.status_code == 200 and body.get("_stale") is True
              and body["results"][0]["videoId"] == "old")
    finally:
        search_router.get_client = orig_client
        search_router._SELFSEARCH_CACHE.clear()
        search_router._SELFSEARCH_INFLIGHT.clear()


def main_cases():
    import main
    from fastapi.testclient import TestClient

    async def fake_settings():
        return {"site_public": True, "blocked_ip_hashes": [],
                "blocked_ip_prefix_hashes": [], "bandwidth_mode": "normal",
                "emergency": False, "web_proxy_enabled": False}

    async def fake_generation():
        return None

    orig_settings = core.get_site_settings
    orig_generation = core.get_session_generation
    core.get_site_settings = fake_settings
    core.get_session_generation = fake_generation
    try:
        client = TestClient(main.app, raise_server_exceptions=False)
        client.cookies.set("choco_auth", core.make_session_cookie(0))
        resp = client.get("/proxy/nonexistent", follow_redirects=False)
        check("proxy unknown path is JSON 404",
              resp.status_code == 404
              and resp.json().get("error") == "not_found")
        resp = client.get("/api/selfsearch", follow_redirects=False)
        check("422 is unified JSON without detail",
              resp.status_code == 422
              and resp.json().get("error") == "invalid_request"
              and "detail" not in resp.text)
        resp = client.get("/api/yj-search", params={"q": "x", "page": "abc"},
                          follow_redirects=False)
        check("422 page param unified JSON",
              resp.status_code == 422 and "detail" not in resp.text)

        @main.app.get("/api/__boom_test__")
        async def _boom():
            raise RuntimeError("secret detail must not leak")
        # catch-all より前に置く
        main.app.router.routes.insert(0, main.app.router.routes.pop())

        resp = client.get("/api/__boom_test__", follow_redirects=False)
        check("500 is unified JSON without leak",
              resp.status_code == 500
              and resp.json().get("error") == "internal_error"
              and "secret detail" not in resp.text
              and resp.headers.get("cache-control") == "no-store")
    finally:
        core.get_site_settings = orig_settings
        core.get_session_generation = orig_generation


async def amain():
    check("version sync",
          json.loads((ROOT / "version.json").read_text())["ver"]
          == core.APP_VERSION == CURRENT_VERSION)
    check("links 186",
          sum("http" in line for line in
              (ROOT / "routers/links_data.py").read_text().splitlines()) == 186)
    check("budgets",
          watch._ALTSTREAM_BUDGET == 45.0
          and watch._VIDEOINFO_BUDGET == 9.0
          and search_router._SELFSEARCH_BUDGET == 8.0
          and core._PROXY_BUDGET_BY_CATEGORY["search"] == 10.0
          and core._PROXY_BUDGET_BY_CATEGORY["video"] == 45.0)
    check("dl dedupe identity ignores signature",
          dl._dl_dedupe_identity(
              "https://rr1.googlevideo.com/videoplayback?id=abc&itag=18&sig=1",
              "f.mp4")
          == dl._dl_dedupe_identity(
              "https://rr2.googlevideo.com/videoplayback?id=abc&itag=18&sig=2",
              "f.mp4")
          and dl._dl_dedupe_identity(
              "https://rr1.googlevideo.com/videoplayback?id=abc&itag=22",
              "f.mp4")
          != dl._dl_dedupe_identity(
              "https://rr1.googlevideo.com/videoplayback?id=abc&itag=18",
              "f.mp4"))
    await proxy_cases()
    await videoinfo_cases()
    await self_chain_cases()
    await search_cases()
    main_cases()


asyncio.run(amain())
print(f"{'ALL PASS' if not failures else 'FAILURES: ' + str(failures)}")
sys.exit(1 if failures else 0)
