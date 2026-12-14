"""v1.99 インスタンス健全性記録・自動回避の回帰テスト。"""
import asyncio
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import core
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

    core._INSTANCE_HEALTH.clear()
    a, b, c = "https://a.example", "https://b.example", "https://c.example"
    check("healthy order preserved",
          core._order_instances_by_health([a, b, c], now=1000.0) == [a, b, c])

    core._instance_record_failure(a, now=1000.0)
    check("failed instance goes last",
          core._order_instances_by_health([a, b, c], now=1001.0) == [b, c, a])
    check("cooldown expiry restores order",
          core._order_instances_by_health([a, b, c], now=1000.0 + 61) == [a, b, c])

    # 連続失敗で回避時間が延びる（60→120→240、上限600）
    core._instance_record_failure(a, now=2000.0)
    check("second failure doubles cooldown",
          core._INSTANCE_HEALTH[a]["until"] == 2000.0 + 120)
    for _ in range(6):
        core._instance_record_failure(a, now=3000.0)
    check("cooldown capped",
          core._INSTANCE_HEALTH[a]["until"] == 3000.0 + core._INSTANCE_COOLDOWN_MAX)

    core._instance_record_success(a)
    check("success clears health", a not in core._INSTANCE_HEALTH)
    check("order restored after success",
          core._order_instances_by_health([a, b, c], now=3001.0) == [a, b, c])

    # 全件回避中でも試行順は残る（期限の早い順）
    core._instance_record_failure(b, now=4000.0)
    core._instance_record_failure(a, now=4000.0)
    core._instance_record_failure(a, now=4000.0)  # a は120秒、b は60秒
    check("all cooling still ordered by expiry",
          core._order_instances_by_health([a, b], now=4001.0) == [b, a])
    core._INSTANCE_HEALTH.clear()

    # proxy_parallel 統合: 先頭が失敗したら次回は後回しになる
    orig_try = core._try_instance
    calls = []

    async def flaky(base, path):
        calls.append(base)
        if base == a:
            raise RuntimeError("down")
        return {"data": {"ok": True}, "used_instance": base}

    core._try_instance = flaky
    try:
        r1 = await core.proxy_parallel(
            "video", "/api/v1/videos/x", override_instances=[a, b])
        check("failover still works", r1["used_instance"] == b)
        check("first run tries healthy first (v2.13 matrix demotion)", calls == [b] and r1["used_instance"] == b)
        calls.clear()
        r2 = await core.proxy_parallel(
            "video", "/api/v1/videos/y", override_instances=[a, b])
        check("second run skips failed head", calls == [b] and r2["used_instance"] == b)
    finally:
        core._try_instance = orig_try
        core._INSTANCE_HEALTH.clear()

    print("FAILURES:", failures)
    sys.exit(1 if failures else 0)


asyncio.run(main())
