"""v1.46 帯域制限システムの単体テスト。

検証すること:
- core._clean_bandwidth_guard が範囲外の値を既定に戻す
- core.estimate_bandwidth_pace が起動直後は sample_ready=False を返し、
  十分な時間がたてば月間ペースを推定する
- core.guard_wants_limited / effective_bandwidth_mode が
  「ガード無効なら手動モードを尊重」「ガード有効＋予算超過なら limited」
  「手動 limited は常に limited」「手動 relaxed もガード発動時は limited」
  を満たす
- routers.owner の /api/site-settings が実効モードと手動モードを併記する
- routers.owner の /api/owner/site-config が bandwidth_guard を検証する
  （owner 判定と Worker 中継はフェイクに差し替える）
- 検索系エンドポイントの成功応答に Cache-Control が付く（メモリ内
  キャッシュ済みデータを返す経路で確認する）

実行: python3 test/test_bandwidth_guard.py （fastapi / httpx が必要）
"""

import asyncio
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import core
import routers.owner as owner_router
from routers.videos import search as search_router

PASSED = []
FAILED = []


def check(name, cond):
    (PASSED if cond else FAILED).append(name)
    print(("PASS" if cond else "FAIL"), name)


MB = 1024 * 1024


def settings_with(mode="normal", guard=None):
    s = {"bandwidth_mode": mode}
    if guard is not None:
        s["bandwidth_guard"] = guard
    return s


def pace(projected):
    return {
        "bytes": 0,
        "requests": 0,
        "elapsed_seconds": 0,
        "sample_ready": projected is not None,
        "projected_monthly_bytes": projected,
    }


def test_clean_guard():
    check("clean: None は既定", core._clean_bandwidth_guard(None) == {"enabled": False, "monthly_budget_mb": 4608})
    check("clean: 空 dict は既定", core._clean_bandwidth_guard({}) == {"enabled": False, "monthly_budget_mb": 4608})
    check("clean: 有効な値", core._clean_bandwidth_guard({"enabled": True, "monthly_budget_mb": 1024}) == {"enabled": True, "monthly_budget_mb": 1024})
    check("clean: enabled は True のときだけ有効", core._clean_bandwidth_guard({"enabled": 1})["enabled"] is False)
    check("clean: 予算の下限未満は既定", core._clean_bandwidth_guard({"monthly_budget_mb": 100})["monthly_budget_mb"] == 4608)
    check("clean: 予算の上限超過は既定", core._clean_bandwidth_guard({"monthly_budget_mb": 99999})["monthly_budget_mb"] == 4608)
    check("clean: 予算が bool は既定", core._clean_bandwidth_guard({"monthly_budget_mb": True})["monthly_budget_mb"] == 4608)
    check("clean: 予算が文字列は既定", core._clean_bandwidth_guard({"monthly_budget_mb": "1024"})["monthly_budget_mb"] == 4608)


def test_effective_mode():
    guard_on = {"enabled": True, "monthly_budget_mb": 1000}
    guard_off = {"enabled": False, "monthly_budget_mb": 1000}
    over = pace(2000 * MB)
    under = pace(500 * MB)
    not_ready = pace(None)

    check("mode: ガード無効＋超過でも通常", core.effective_bandwidth_mode("normal", settings_with(guard=guard_off), over) == "normal")
    check("mode: ガード有効＋超過で節約", core.effective_bandwidth_mode("normal", settings_with(guard=guard_on), over) == "limited")
    check("mode: ガード有効＋予算内は通常", core.effective_bandwidth_mode("normal", settings_with(guard=guard_on), under) == "normal")
    check("mode: ガード有効＋サンプル不足は通常", core.effective_bandwidth_mode("normal", settings_with(guard=guard_on), not_ready) == "normal")
    check("mode: 手動の節約は常に節約", core.effective_bandwidth_mode("limited", settings_with(guard=guard_off), under) == "limited")
    check("mode: 手動の緩和はガード発動で節約", core.effective_bandwidth_mode("relaxed", settings_with(guard=guard_on), over) == "limited")
    check("mode: 手動の緩和は予算内なら緩和", core.effective_bandwidth_mode("relaxed", settings_with(guard=guard_on), under) == "relaxed")
    check("mode: 不正な手動値は通常扱い", core.effective_bandwidth_mode("weird", settings_with(guard=guard_off), under) == "normal")
    check("mode: 設定なしでも壊れない", core.effective_bandwidth_mode("normal", {}, under) == "normal")
    check("guard: ちょうど予算と同額は発動しない", core.guard_wants_limited(settings_with(guard=guard_on), pace(1000 * MB)) is False)
    check("guard: 予算を1バイト超えたら発動", core.guard_wants_limited(settings_with(guard=guard_on), pace(1000 * MB + 1)) is True)


def test_pace_estimation():
    orig_started = core.BANDWIDTH_STARTED_AT
    orig_bytes = core.BANDWIDTH["bytes"]
    try:
        now = 1_700_000_000.0
        # 起動直後（サンプル不足）
        core.BANDWIDTH_STARTED_AT = now
        core.BANDWIDTH["bytes"] = 500 * MB
        p = core.estimate_bandwidth_pace(now + 60)
        check("pace: 起動直後は sample_ready=False", p["sample_ready"] is False and p["projected_monthly_bytes"] is None)
        # 15日で 2.5GiB（2560MB）→ 月間ペースは約 5GiB（5120MB）
        core.BANDWIDTH["bytes"] = 2560 * MB
        core.BANDWIDTH_STARTED_AT = now - 15 * 24 * 3600
        p = core.estimate_bandwidth_pace(now)
        check("pace: 15日で2.5GiBなら月間約5GiB", p["sample_ready"] is True and abs(p["projected_monthly_bytes"] - 5120 * MB) < MB)
        # 送信量 0 ならサンプル不成立
        core.BANDWIDTH["bytes"] = 0
        p = core.estimate_bandwidth_pace(now)
        check("pace: 送信量0は sample_ready=False", p["sample_ready"] is False)
    finally:
        core.BANDWIDTH_STARTED_AT = orig_started
        core.BANDWIDTH["bytes"] = orig_bytes


class FakeRequest:
    def __init__(self, json_body=None, cookies=None):
        self._json = json_body or {}
        self.cookies = cookies or {}

    async def json(self):
        return self._json


def test_owner_endpoints():
    orig_get_settings = core.get_site_settings
    orig_is_owner = owner_router.is_owner
    orig_worker_post = owner_router._worker_post
    try:
        state = {"settings": settings_with("normal", {"enabled": True, "monthly_budget_mb": 1000})}

        async def fake_get_settings():
            return dict(state["settings"])

        core.get_site_settings = fake_get_settings

        # /api/site-settings: 推定ペースが予算超過なら実効は limited、
        # 手動は normal のまま併記される。
        orig_started = core.BANDWIDTH_STARTED_AT
        orig_bytes = core.BANDWIDTH["bytes"]
        core.BANDWIDTH_STARTED_AT = time.time() - 15 * 24 * 3600
        core.BANDWIDTH["bytes"] = 2500 * MB  # 月間ペース約5GB > 予算1000MB
        try:
            out = asyncio.run(owner_router.api_site_settings(FakeRequest()))
        finally:
            core.BANDWIDTH_STARTED_AT = orig_started
            core.BANDWIDTH["bytes"] = orig_bytes
        check("site-settings: 実効モードは limited", out["bandwidth_mode"] == "limited")
        check("site-settings: 手動モードは normal", out["bandwidth_mode_manual"] == "normal")
        check("site-settings: ガード発動中フラグ", out["bandwidth_guard_active"] is True)
        check("site-settings: ガード設定が返る", out["bandwidth_guard"] == {"enabled": True, "monthly_budget_mb": 1000})

        # /api/owner/site-config: 検証と中継
        async def fake_is_owner(_req):
            return True

        sent = {}

        async def fake_worker_post(path, payload):
            sent["path"] = path
            sent["payload"] = payload
            merged = dict(state["settings"])
            g = dict(merged.get("bandwidth_guard") or {})
            g.update(payload.get("bandwidth_guard") or {})
            merged["bandwidth_guard"] = g
            return 200, {"ok": True, "bandwidth_guard": merged["bandwidth_guard"]}

        owner_router.is_owner = fake_is_owner
        owner_router._worker_post = fake_worker_post

        req = FakeRequest(
            json_body={"bandwidth_guard": {"enabled": True, "monthly_budget_mb": 2048}},
            cookies={owner_router.OWNER_COOKIE_NAME: "dummy"},
        )
        out = asyncio.run(owner_router.api_owner_site_config(req))
        check("site-config: 正常な帯域ガードが通る", out.get("ok") is True and out["bandwidth_guard"]["monthly_budget_mb"] == 2048)
        check("site-config: Worker へ中継される", sent["payload"].get("bandwidth_guard") == {"enabled": True, "monthly_budget_mb": 2048})

        req = FakeRequest(
            json_body={"bandwidth_guard": {"monthly_budget_mb": 100}},
            cookies={owner_router.OWNER_COOKIE_NAME: "dummy"},
        )
        out = asyncio.run(owner_router.api_owner_site_config(req))
        check("site-config: 予算の下限未満は 400", getattr(out, "status_code", 200) == 400)

        req = FakeRequest(
            json_body={"bandwidth_guard": {"enabled": "yes"}},
            cookies={owner_router.OWNER_COOKIE_NAME: "dummy"},
        )
        out = asyncio.run(owner_router.api_owner_site_config(req))
        check("site-config: enabled が bool でなければ 400", getattr(out, "status_code", 200) == 400)
    finally:
        core.get_site_settings = orig_get_settings
        owner_router.is_owner = orig_is_owner
        owner_router._worker_post = orig_worker_post


def test_search_cache_headers():
    # メモリ内キャッシュにデータを入れておき、キャッシュヒット経路の
    # 応答に Cache-Control が付くことを確認する（外部通信なし）。
    key = "yj:テスト:1:all"
    search_router._YJ_CACHE[key] = {"data": {"results": [{"videoId": "x"}], "_source": "youtubei"}, "time": time.time()}  # v1.87: 0件はv1.86でprivate化済みのため、public確認は結果ありで
    try:
        resp = asyncio.run(search_router.api_yj_search(q="テスト", page=1, filter="all"))
        check("search: yj キャッシュ応答に Cache-Control", resp.headers.get("cache-control") == "public, max-age=120, s-maxage=600")
    finally:
        search_router._YJ_CACHE.pop(key, None)

    skey = "候補テスト"
    search_router._SUGGEST_CACHE[skey] = {"data": {"suggestions": ["候補テスト"]}, "time": time.time()}
    try:
        resp = asyncio.run(search_router.api_suggestions(q=skey))
        check("search: suggestions 応答に Cache-Control", resp.headers.get("cache-control") == "public, max-age=120, s-maxage=600")
    finally:
        search_router._SUGGEST_CACHE.pop(skey, None)


def main():
    test_clean_guard()
    test_effective_mode()
    test_pace_estimation()
    test_owner_endpoints()
    test_search_cache_headers()
    print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
    if FAILED:
        print("FAILED:", FAILED)
        sys.exit(1)


if __name__ == "__main__":
    main()
