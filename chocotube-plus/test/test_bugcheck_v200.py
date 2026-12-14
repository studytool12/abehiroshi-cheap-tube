"""v2.00 設定・世代取得スタンピード対策（SWR＋singleflight＋ネガティブ）の回帰テスト。"""
import asyncio
import json
import pathlib
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import core
from routers.pages import CURRENT_VERSION

ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        failures.append(name)


class FakeResp:
    def __init__(self, status, data):
        self.status_code = status
        self._data = data

    def json(self):
        return self._data


class FakeClient:
    """URLごとに遅延・失敗・応答を切り替えられるスタブ。呼び出し回数を数える。"""

    def __init__(self):
        self.calls = []
        self.delay = 0.0
        self.fail = False
        self.settings = {"bandwidth_mode": "limited", "site_public": False}
        self.generation = 7

    async def get(self, url, timeout=None):
        self.calls.append((url, timeout))
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.fail:
            raise RuntimeError("worker down")
        if url.endswith("/api/site-settings"):
            return FakeResp(200, dict(self.settings))
        return FakeResp(200, {"generation": self.generation})


async def main():
    check("version sync",
          json.loads((ROOT / "version.json").read_text())["ver"]
          == core.APP_VERSION == CURRENT_VERSION)
    check("links 186",
          sum("http" in l for l in
              (ROOT / "routers/links_data.py").read_text().splitlines()) == 186)

    fake = FakeClient()
    orig_get_client = core.get_client

    async def fake_get_client():
        return fake

    core.get_client = fake_get_client
    try:
        # 冷えた状態の同時アクセスは1本に合流する（singleflight）
        core._site_settings_cache.update({"value": None, "at": 0.0, "fail_at": 0.0})
        core._site_settings_refresh_task = None
        fake.delay = 0.05
        results = await asyncio.gather(*[core.get_site_settings() for _ in range(20)])
        check("cold settings singleflight", len(fake.calls) == 1)
        check("cold settings value", all(r["bandwidth_mode"] == "limited" for r in results))
        check("fetch timeout shortened",
              fake.calls[0][1].connect == 2.0 and fake.calls[0][1].read == 3.0)

        # 期限切れでも前回値を即返し、裏で1本だけ更新する（SWR）
        fake.calls.clear()
        fake.settings = {"bandwidth_mode": "relaxed", "site_public": True}
        core._site_settings_cache["at"] = time.time() - 61
        started = time.time()
        stale = await asyncio.gather(*[core.get_site_settings() for _ in range(20)])
        elapsed = time.time() - started
        check("stale returned immediately", elapsed < 0.04
              and all(r["bandwidth_mode"] == "limited" for r in stale))
        await core._site_settings_refresh_task
        check("background refresh single", len(fake.calls) == 1)
        fresh = await core.get_site_settings()
        check("refreshed value served", fresh["bandwidth_mode"] == "relaxed")

        # 更新失敗時は前回値を返し続け、10秒間は再問い合わせしない
        fake.calls.clear()
        fake.fail = True
        fake.delay = 0.0
        core._site_settings_cache["at"] = time.time() - 61
        core._site_settings_cache["fail_at"] = 0.0
        v = await core.get_site_settings()
        check("stale on failure path", v["bandwidth_mode"] == "relaxed")
        await core._site_settings_refresh_task
        check("one failed attempt", len(fake.calls) == 1)
        for _ in range(20):
            await core.get_site_settings()
        check("negative cache blocks stampede", len(fake.calls) == 1)

        # 前回値なし＋失敗直後は既定値を即返し、問い合わせしない
        core._site_settings_cache.update(
            {"value": None, "at": 0.0, "fail_at": time.time()})
        v = await core.get_site_settings()
        check("cold negative returns defaults", v["bandwidth_mode"] == "normal"
              and len(fake.calls) == 1)

        # 世代も同じ: 冷えた同時アクセスは1本、期限切れは前回値即返し
        fake.calls.clear()
        fake.fail = False
        fake.delay = 0.05
        core._generation_cache.update({"value": None, "at": 0.0, "fail_at": 0.0})
        core._generation_refresh_task = None
        gens = await asyncio.gather(*[core.get_session_generation() for _ in range(20)])
        check("cold generation singleflight", len(fake.calls) == 1 and set(gens) == {7})

        fake.calls.clear()
        fake.generation = 8
        core._generation_cache["at"] = time.time() - 61
        started = time.time()
        gens = await asyncio.gather(*[core.get_session_generation() for _ in range(20)])
        check("stale generation immediate", time.time() - started < 0.04
              and set(gens) == {7})
        await core._generation_refresh_task
        check("generation refreshed in background",
              len(fake.calls) == 1 and await core.get_session_generation() == 8)

        # 更新中に owner が世代を書き換えたら古い取得結果で上書きしない
        fake.calls.clear()
        fake.generation = 9
        core._generation_cache.update(
            {"value": 8, "at": time.time() - 61, "fail_at": 0.0})
        await core.get_session_generation()  # 裏更新開始
        core._generation_cache.update({"value": 99, "at": time.time()})
        await core._generation_refresh_task
        check("owner generation not overwritten",
              core._generation_cache["value"] == 99)
    finally:
        core.get_client = orig_get_client
        core._site_settings_cache.update({"value": None, "at": 0.0, "fail_at": 0.0})
        core._generation_cache.update({"value": None, "at": 0.0, "fail_at": 0.0})

    print("FAILURES:", failures)
    sys.exit(1 if failures else 0)


asyncio.run(main())
