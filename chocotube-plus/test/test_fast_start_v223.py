"""v2.23 再生開始の高速化＋安定化の回帰テスト。

検証すること:
- proxy_parallel(video): 先頭が無応答でもヘッジで次を開始し、
  darkness 相当（3件目）まで約2.4秒で到達して成功する
- proxy_parallel(search): 従来通り直列（次は先頭完了後）
- レジストリから inv-ygg.* が除外される
- _fetch_via_instance: 先頭無応答・2件目失敗でも darkness が
  ヘッジで早く開始され成功する。負けの中断は健全性に記録しない
- auto チェーン: instance が遅ければ GAS（自前API）が2秒で
  並行開始され先に勝てる。instance が速ければ GAS は開始しない
- フロント: companion 直列待ち廃止・alt 即時起動・副取得元ヘッジ
"""
import asyncio
import json
import pathlib
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
from routers.videos import watch as W

ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        failures.append(name)


VALID = {"data": {"formatStreams": [{"url": "u", "qualityLabel": "720p"}],
                  "adaptiveFormats": [{"url": "a", "type": "audio/mp4"}]},
         "used_instance": ""}


async def main():
    check("version sync",
          json.loads((ROOT / "version.json").read_text())["ver"]
          == core.APP_VERSION == CURRENT_VERSION)
    import importlib.util
    spec = importlib.util.spec_from_file_location("ld", ROOT / "routers/links_data.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    check("links 186", len(m.DISTRIBUTION_LINKS) == 186)

    orig_try = core._try_instance
    orig_health = dict(core._INSTANCE_HEALTH)
    orig_stats = dict(core._INSTANCE_STATS)
    try:
        core._INSTANCE_HEALTH.clear()
        core._INSTANCE_STATS.clear()
        core._proxy_resp_cache.clear()
        starts = []

        async def fake_try(base, path):
            starts.append((base, time.monotonic()))
            if "choco" in base:
                await asyncio.sleep(30)  # 無応答
            if "ducks" in base:
                await asyncio.sleep(30)
            r = dict(VALID)
            r["used_instance"] = base
            return r

        core._try_instance = fake_try
        t0 = time.monotonic()
        r = await core.proxy_parallel(
            "video", "/api/v1/videos/abcdefghijk",
            prefer_valid_stream=True, budget=20,
            override_instances=["https://yt.chocolatemoo53.com",
                                "https://invidious.ducks.party",
                                "https://invidious.darkness.services"])
        elapsed = time.monotonic() - t0
        check("video hedge reaches darkness fast",
              r["used_instance"].endswith("darkness.services") and elapsed < 4.0)
        check("video hedge starts staggered",
              len(starts) == 3 and starts[2][1] - starts[0][1] < 3.0)
        check("losers not recorded as failures",
              "https://yt.chocolatemoo53.com" not in core._INSTANCE_HEALTH)

        # search は直列のまま
        core._proxy_resp_cache.clear()
        starts.clear()
        order = []

        async def fake_try_search(base, path):
            order.append(("start", base))
            await asyncio.sleep(0.3)
            order.append(("end", base))
            if "choco" in base:
                raise Exception("down")
            return {"data": {"videos": [{"videoId": "x", "title": "t"}]},
                    "used_instance": base}

        core._try_instance = fake_try_search
        core._INSTANCE_HEALTH.clear()
        r = await core.proxy_parallel(
            "search", "/api/v1/search?q=x", prefer_valid_videos=True, budget=10,
            override_instances=["https://yt.chocolatemoo53.com",
                                "https://invidious.ducks.party"])
        check("search stays serial",
              order[0][0] == "start" and order[1][0] == "end"
              and r["used_instance"].endswith("ducks.party"))
    finally:
        core._try_instance = orig_try
        core._INSTANCE_HEALTH.clear()
        core._INSTANCE_HEALTH.update(orig_health)
        core._INSTANCE_STATS.clear()
        core._INSTANCE_STATS.update(orig_stats)
        core._proxy_resp_cache.clear()

    # レジストリの ygg 除外
    orig_client = core.get_client

    class RegResp:
        def raise_for_status(self):
            pass

        def json(self):
            return [["inv-ygg.nadeko.net"], ["inv.nadeko.ygg"],
                    ["yt.chocolatemoo53.com"], ["x.onion"]]

    class RegClient:
        async def get(self, url, timeout=None):
            return RegResp()

    async def fake_reg_client():
        return RegClient()

    core.get_client = fake_reg_client
    try:
        hosts = await core._fetch_registry_instances()
        check("registry excludes ygg/onion",
              hosts == ["https://yt.chocolatemoo53.com"])
    finally:
        core.get_client = orig_client

    # _fetch_via_instance ヘッジ
    class Resp:
        def __init__(self, code, data=None):
            self.status_code = code
            self._d = data or {}

        def json(self):
            return self._d

    starts = []

    class Client:
        async def get(self, url, timeout=None):
            starts.append((url, time.monotonic()))
            if "chocolatemoo" in url:
                await asyncio.sleep(30)
            if "ducks" in url:
                await asyncio.sleep(30)
            return Resp(200, {"title": "t",
                              "formatStreams": [{"url": "u", "qualityLabel": "720p"}],
                              "adaptiveFormats": [{"url": "a", "type": "audio/mp4"}]})

    orig_w_client = W.get_client

    async def fake_w_client():
        return Client()

    W.get_client = fake_w_client
    core._INSTANCE_HEALTH.clear()
    try:
        t0 = time.monotonic()
        out = await W._fetch_via_instance("abcdefghijk", "abcdefghijk|test223")
        elapsed = time.monotonic() - t0
        check("instance hedge darkness wins fast",
              out is not None
              and out["_invidious_instance"].endswith("darkness.services")
              and elapsed < 4.0)
        check("instance losers not failures",
              "https://yt.chocolatemoo53.com" not in core._INSTANCE_HEALTH)
    finally:
        W.get_client = orig_w_client
        W._SELF_CACHE.pop("abcdefghijk|test223", None)

    # auto チェーン: GAS ヘッジ
    orig_inst, orig_gas = W._fetch_via_instance, W._fetch_via_gas
    orig_vercel, orig_direct = W._fetch_via_vercel, W._fetch_via_direct
    gas_started = []

    def good(source):
        return {"formatStreams": [{"url": "u", "qualityLabel": "720p"}],
                "adaptiveFormats": [{"url": "a", "type": "audio/mp4"}],
                "_source": source}

    async def slow_instance(vid, key, deadline=None):
        await asyncio.sleep(30)
        return good("invidious-instance")

    async def fast_gas(vid, key, deadline=None):
        gas_started.append(time.monotonic())
        return good("gas-innertube")

    async def never(vid, key, deadline=None):
        raise AssertionError("should not be called")

    W._fetch_via_instance, W._fetch_via_gas = slow_instance, fast_gas
    W._fetch_via_vercel, W._fetch_via_direct = never, never
    W._ROUTE_HEALTH.clear()
    W._SELF_CACHE.pop("abcdefghijk", None)
    try:
        t0 = time.monotonic()
        out = await W._fetch_self_innertube_once(
            "abcdefghijk", route="auto",
            deadline=time.monotonic() + 20)
        elapsed = time.monotonic() - t0
        check("gas hedged in and wins",
              out is not None and out["_source"] == "gas-innertube"
              and elapsed < 5.0 and gas_started
              and gas_started[0] - t0 < 3.0)

        # instance が速ければ GAS は開始しない
        gas_started.clear()

        async def fast_instance(vid, key, deadline=None):
            return good("invidious-instance")

        W._fetch_via_instance = fast_instance
        W._SELF_CACHE.pop("abcdefghijk", None)
        out = await W._fetch_self_innertube_once(
            "abcdefghijk", route="auto",
            deadline=time.monotonic() + 20)
        check("fast instance: gas not started",
              out is not None and out["_source"] == "invidious-instance"
              and not gas_started)
    finally:
        W._fetch_via_instance, W._fetch_via_gas = orig_inst, orig_gas
        W._fetch_via_vercel, W._fetch_via_direct = orig_vercel, orig_direct
        W._SELF_CACHE.pop("abcdefghijk", None)

    js = (ROOT / "templates/static/js/watch/watch-controls.js").read_text()
    check("frontend companion not serial",
          "fetchCompanionStream(videoId).catch" not in js)
    check("frontend alt immediate", "AUTO_RACE_HEDGE_MS = 0" in js)
    check("frontend secondary hedge",
          "AUTO_RACE_SECONDARY_HEDGE_MS = 2500" in js)


asyncio.run(main())
print(f"\n{len(failures)} failures")
sys.exit(1 if failures else 0)
