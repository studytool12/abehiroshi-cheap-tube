"""v1.47 帯域の月次累積の永続化の単体テスト。

検証すること:
- 記録→（再起動を模して状態とカウンタをリセット）→読み戻しで
  当月の累積が継続する（KV 記録済み分＋新プロセス分）
- 月替わりで旧月の最終分が記録され、新しい月は新しいキーで始まる
  （プロセス分は月替わり以降だけを数え、二重に数えない）
- KV が不通でも例外を出さず、従来のプロセス内ペース推定に倒れる
- ガード判定が累積ベースで効く（月初の実績超過／月中累積からの推定）
- 記録の頻度抑制（少量では書かない・間隔内では書かない・大量なら即書く）

Worker 側の /api/stats/bandwidth は、項目ごとの最大値マージを行う
フェイクで模す（Worker 本体の規則は node 側のテストで別途確認する）。

実行: python3 test/test_bandwidth_persistence.py （httpx が必要）
"""

import asyncio
import copy
import datetime
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import core

PASSED = []
FAILED = []

MB = 1024 * 1024
JST = datetime.timezone(datetime.timedelta(hours=9))


def check(name, cond):
    (PASSED if cond else FAILED).append(name)
    print(("PASS" if cond else "FAIL"), name)


def ts(y, m, d, hh=12):
    return datetime.datetime(y, m, d, hh, 0, tzinfo=JST).timestamp()


DEC15 = ts(2026, 12, 15)
DEC16 = ts(2026, 12, 16, 0)
DEC01_EARLY = ts(2026, 12, 1, 3)
JAN01 = ts(2027, 1, 1)


class FakeResponse:
    def __init__(self, status_code, data):
        self.status_code = status_code
        self._data = data

    def json(self):
        return self._data


class FakeWorker:
    """Worker の /api/stats/bandwidth を模したフェイク（KV は dict）。"""

    def __init__(self):
        self.store = {}
        self.down = False
        self.posts = 0
        self.gets = 0

    async def get(self, url, params=None, timeout=None):
        if self.down:
            raise RuntimeError("kv down")
        self.gets += 1
        month = (params or {}).get("month")
        rec = self.store.get(month) or {"bytes": 0, "requests": 0, "by_path": {}, "updated_at": None}
        return FakeResponse(200, {"ok": True, "month": month, **rec})

    async def post(self, url, json=None, timeout=None):
        if self.down:
            raise RuntimeError("kv down")
        self.posts += 1
        month = json["month"]
        cur = self.store.get(month) or {"bytes": 0, "requests": 0, "by_path": {}}
        merged_by_path = {}
        for g in set(cur["by_path"]) | set(json["by_path"]):
            c = cur["by_path"].get(g) or {"bytes": 0, "requests": 0}
            i = json["by_path"].get(g) or {"bytes": 0, "requests": 0}
            merged_by_path[g] = {
                "bytes": max(c["bytes"], i["bytes"]),
                "requests": max(c["requests"], i["requests"]),
            }
        merged = {
            "bytes": max(cur["bytes"], json["bytes"]),
            "requests": max(cur["requests"], json["requests"]),
            "by_path": merged_by_path,
            "updated_at": "2026-12-15T00:00:00.000Z",
        }
        self.store[month] = merged
        return FakeResponse(200, {"ok": True, "month": month, **merged})


def fresh_usage_state():
    return {
        "month": None, "base_bytes": 0, "base_requests": 0, "base_by_path": {},
        "counted_bytes": 0, "counted_requests": 0, "counted_by_path": {},
        "loaded": False, "maintaining": False, "last_attempt_at": 0.0, "last_flush_at": 0.0,
    }


class Env:
    """core のグローバル状態を差し替えて、終わったら戻すための入れ物。"""

    def __init__(self, worker):
        self.worker = worker

    def __enter__(self):
        self._bw = copy.deepcopy(core.BANDWIDTH)
        self._started = core.BANDWIDTH_STARTED_AT
        self._usage = copy.deepcopy(core._BANDWIDTH_USAGE)
        self._get_client = core.get_client
        worker = self.worker

        async def fake_get_client():
            return worker

        core.get_client = fake_get_client
        self.reset_process()
        return self

    def __exit__(self, *exc):
        core.BANDWIDTH.clear()
        core.BANDWIDTH.update(self._bw)
        core.BANDWIDTH_STARTED_AT = self._started
        core._BANDWIDTH_USAGE.clear()
        core._BANDWIDTH_USAGE.update(self._usage)
        core.get_client = self._get_client

    def reset_process(self):
        """再起動を模す：プロセス内カウンタと永続化の状態を初期化する。"""
        core.BANDWIDTH["bytes"] = 0
        core.BANDWIDTH["requests"] = 0
        core.BANDWIDTH["by_path"] = {}
        core._BANDWIDTH_USAGE.clear()
        core._BANDWIDTH_USAGE.update(fresh_usage_state())


def test_record_and_restart():
    worker = FakeWorker()
    with Env(worker):
        # 1代目のプロセス：100MB 送って記録される。
        core.BANDWIDTH["bytes"] = 100 * MB
        core.BANDWIDTH["requests"] = 100
        core.BANDWIDTH["by_path"] = {"api/yt": {"bytes": 60 * MB, "requests": 60}}
        asyncio.run(core._maintain_bandwidth_usage(DEC15))
        rec = worker.store.get("2026-12")
        check("record: KV に当月累積が記録される", rec is not None and rec["bytes"] == 100 * MB and rec["requests"] == 100)
        total = core.monthly_bandwidth_total(DEC15)
        check("record: 合計は KV 記録分と一致", total["bytes"] == 100 * MB and total["persisted"] is True)

        # 再起動を模す：カウンタと状態を初期化し、新しいプロセスで 50MB 送る
        # （Env は入れたまま、カウンタと永続化の状態だけ初期化する）。
        core.BANDWIDTH["bytes"] = 0
        core.BANDWIDTH["requests"] = 0
        core.BANDWIDTH["by_path"] = {}
        core._BANDWIDTH_USAGE.clear()
        core._BANDWIDTH_USAGE.update(fresh_usage_state())
        core.BANDWIDTH["bytes"] = 50 * MB
        core.BANDWIDTH["requests"] = 40
        asyncio.run(core._maintain_bandwidth_usage(DEC15 + 60))
        total = core.monthly_bandwidth_total(DEC15 + 60)
        check("restart: 累積は 100MB＋50MB で継続する", total["bytes"] == 150 * MB and total["requests"] == 140)
        check("restart: KV の記録も 150MB に進む", worker.store["2026-12"]["bytes"] == 150 * MB)
        pace = core.estimate_bandwidth_pace(DEC15 + 60)
        check("restart: ペース推定に月次累積が入る", pace["monthly_bytes"] == 150 * MB and pace["monthly_persisted"] is True and pace["month"] == "2026-12")


def test_month_rollover():
    worker = FakeWorker()
    with Env(worker):
        # 12月の状態：KV 記録済み 1000MB、うち自プロセス分 200MB は counted 済み。
        # プロセスの実カウンタは 210MB（未記録分 10MB）。
        core.BANDWIDTH["bytes"] = 210 * MB
        core.BANDWIDTH["requests"] = 210
        core._BANDWIDTH_USAGE.update({
            "month": "2026-12", "loaded": True,
            "base_bytes": 1000 * MB, "base_requests": 1000,
            "counted_bytes": 200 * MB, "counted_requests": 200,
        })
        # 1月1日に maintain：旧月の最終分（1010MB）が記録され、新月が始まる。
        asyncio.run(core._maintain_bandwidth_usage(JAN01))
        check("rollover: 旧月の最終分が記録される", worker.store.get("2026-12", {}).get("bytes") == 1010 * MB)
        total = core.monthly_bandwidth_total(JAN01)
        check("rollover: 新月は 0 から始まる（旧月分を二重に数えない）",
              total["month"] == "2027-01" and total["bytes"] == 0 and total["persisted"] is True)
        # 新月になってから 30MB 送ると、新月の累積は 30MB だけ。
        core.BANDWIDTH["bytes"] += 30 * MB
        asyncio.run(core._maintain_bandwidth_usage(JAN01 + 60))
        total = core.monthly_bandwidth_total(JAN01 + 60)
        check("rollover: 新月の累積は月替わり以降の分だけ", total["bytes"] == 30 * MB)
        check("rollover: 新月のキーで記録される", worker.store.get("2027-01", {}).get("bytes") == 30 * MB)


def test_kv_down_fallback():
    worker = FakeWorker()
    worker.down = True
    with Env(worker):
        now = DEC15
        core.BANDWIDTH_STARTED_AT = now - 15 * 24 * 3600
        core.BANDWIDTH["bytes"] = 2560 * MB
        # 読み戻しが失敗しても例外を出さず、状態は未読込のまま。
        asyncio.run(core._maintain_bandwidth_usage(now))
        check("kv-down: maintain は例外を出さない", core._BANDWIDTH_USAGE["loaded"] is False)
        pace = core.estimate_bandwidth_pace(now)
        check("kv-down: 月次累積は暫定（persisted=False）", pace["monthly_persisted"] is False)
        check("kv-down: 従来のプロセス推定に倒れる",
              pace["sample_ready"] is True and abs(pace["projected_monthly_bytes"] - 5120 * MB) < MB)
        settings = {"bandwidth_guard": {"enabled": True, "monthly_budget_mb": 4608}}
        check("kv-down: ガードはプロセス推定で発動する", core.guard_wants_limited(settings, pace) is True)

        # 記録の失敗でも base は巻き戻らない。
        core._BANDWIDTH_USAGE.update({
            "month": "2026-12", "loaded": True,
            "base_bytes": 100 * MB, "counted_bytes": 2560 * MB,
        })
        core.BANDWIDTH["bytes"] += 10 * MB
        asyncio.run(core._maintain_bandwidth_usage(now + 3600))
        check("kv-down: 記録失敗で base は変わらない", core._BANDWIDTH_USAGE["base_bytes"] == 100 * MB)


def test_guard_cumulative():
    worker = FakeWorker()
    with Env(worker):
        settings = {"bandwidth_guard": {"enabled": True, "monthly_budget_mb": 4608}}
        # (a) 月初の経過3時間で累積が既に予算超過：推定がなくても実績で発動。
        core.BANDWIDTH_STARTED_AT = DEC01_EARLY
        core.BANDWIDTH["bytes"] = 10 * MB
        core._BANDWIDTH_USAGE.update({
            "month": "2026-12", "loaded": True,
            "base_bytes": 5000 * MB, "counted_bytes": 10 * MB,
        })
        pace = core.estimate_bandwidth_pace(DEC01_EARLY)
        check("guard-cum: 月初は推定なし", pace["projected_monthly_bytes"] is None and pace["sample_ready"] is False)
        check("guard-cum: 累積の実績超過で発動", core.guard_wants_limited(settings, pace) is True)

        # (b) 月の半ばで累積 2500MB：実績は予算内でも、経過割合からの
        # 推定（2500MB × 31日/15日 ≒ 5166MB）が予算を超えれば発動。
        core.BANDWIDTH_STARTED_AT = DEC16
        core.BANDWIDTH["bytes"] = 10 * MB
        core._BANDWIDTH_USAGE.update({
            "month": "2026-12", "loaded": True,
            "base_bytes": 2500 * MB, "counted_bytes": 10 * MB,
        })
        pace = core.estimate_bandwidth_pace(DEC16)
        expected = int(2500 * MB * (31 * 86400) / (15 * 86400))
        check("guard-cum: 累積からの推定が出る", pace["projected_monthly_bytes"] == expected)
        check("guard-cum: 累積推定の超過で発動", core.guard_wants_limited(settings, pace) is True)

        # (c) 累積が少なく推定も予算内なら発動しない。
        core._BANDWIDTH_USAGE.update({"base_bytes": 100 * MB})
        pace = core.estimate_bandwidth_pace(DEC16)
        check("guard-cum: 予算内なら発動しない", core.guard_wants_limited(settings, pace) is False)


def test_flush_throttling():
    worker = FakeWorker()
    with Env(worker):
        core.BANDWIDTH["bytes"] = 100 * MB
        core._BANDWIDTH_USAGE.update({
            "month": "2026-12", "loaded": True,
            "base_bytes": 100 * MB, "counted_bytes": 100 * MB,
            "last_flush_at": DEC15,
        })
        # 未記録分 100KB（256KB 未満）では書かない。
        core.BANDWIDTH["bytes"] += 100 * 1024
        asyncio.run(core._maintain_bandwidth_usage(DEC15 + 60))
        check("throttle: 少量では書かない", worker.posts == 0)
        # 300KB たまって間隔（5分）も過ぎれば書く。
        core.BANDWIDTH["bytes"] += 200 * 1024
        asyncio.run(core._maintain_bandwidth_usage(DEC15 + 6 * 60))
        check("throttle: 間隔＋少量以上で書く", worker.posts == 1)
        # 6MB たまれば間隔を待たずに書く。
        core.BANDWIDTH["bytes"] += 6 * MB
        asyncio.run(core._maintain_bandwidth_usage(DEC15 + 7 * 60))
        check("throttle: 大量なら即書く", worker.posts == 2)


def main():
    test_record_and_restart()
    test_month_rollover()
    test_kv_down_fallback()
    test_guard_cumulative()
    test_flush_throttling()
    print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
    if FAILED:
        print("FAILED:", FAILED)
        sys.exit(1)


if __name__ == "__main__":
    main()
