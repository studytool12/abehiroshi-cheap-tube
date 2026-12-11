"""v1.46 レベル確定仕様の単体テスト（Worker モック）。

2026-12-11 にユーザーが確定したレベル仕様を検証する：
- 一般    ：視聴 5回/日・144p まで・最低音質のみ・通信制限（1.5秒遅延）・DL不可
- VIP     ：視聴 50回/日・720p まで・音質無制限・DL 10回/日
- プレミアム：視聴 無制限・画質/音質 無制限・DL 30回/日・経路の単一選択が使える
- owner   ：最上位（無制限＋管理機能）
- 共有 VIP は VIP レベル相当（視聴 50回・720p・DL 10回）

検証すること:
- routers.users の LEVELS / 共有 VIP 定数が確定値になっている
- _tier_of が 一般 / VIP / プレミアム / owner を正しく区別する
- _limit_formats_for_role がレベル別に画質・音質を絞る（緊急モード含む）
- _free_stream_delay が一般にだけ効く
- _effective_route がプレミアム／owner 以外の経路指定を auto に倒す
- 視聴ゲート（pages._free_view_allowed）がレベル別に消費・拒否する

実行: python3 test/test_levels_spec.py （fastapi / httpx が必要）
"""

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from starlette.requests import Request

import core
import routers.users as users
import routers.vip as vip
from routers import pages as pages_router
from routers.videos import watch as watch_router

SHARED_VIP_TOKEN = "shared-vip-token"
SHARED_OWNER_TOKEN = "shared-owner-token"
VIEW_LIMIT_BY_LEVEL = {0: 5, 1: 50, 2: None}


class FakeResponse:
    def __init__(self, status_code: int, payload: dict):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class FakeWorker:
    """v1.46 の Worker 契約（視聴カウントのレベル対応）を実装したフェイク。"""

    def __init__(self):
        self.vip_tokens = {SHARED_VIP_TOKEN: "vip", SHARED_OWNER_TOKEN: "owner"}
        self.users = {
            "u-general": {"id": "u-general", "name": "一般さん", "level": 0, "disabled": False},
            "u-vip": {"id": "u-vip", "name": "VIPさん", "level": 1, "disabled": False},
            "u-premium": {"id": "u-premium", "name": "プレミアムさん", "level": 2, "disabled": False},
        }
        self.user_tokens = {
            "tok-general": "u-general",
            "tok-vip": "u-vip",
            "tok-premium": "u-premium",
        }
        self.view_counts: dict[str, int] = {}
        self.view_consume_calls = 0

    def _resolve_user(self, token: str):
        uid = self.user_tokens.get(token or "")
        rec = self.users.get(uid) if uid else None
        return rec if rec and not rec["disabled"] else None

    async def get(self, url: str, params: dict | None = None, timeout=None, **kw):
        params = params or {}
        if url.endswith("/api/site-settings"):
            return FakeResponse(200, {})
        if url.endswith("/api/vip/verify"):
            role = self.vip_tokens.get(params.get("token", ""))
            if role:
                return FakeResponse(200, {"ok": True, "role": role})
            return FakeResponse(403, {"ok": False, "error": "invalid_token"})
        if url.endswith("/api/users/verify"):
            rec = self._resolve_user(params.get("token", ""))
            if not rec:
                return FakeResponse(403, {"ok": False, "error": "invalid_token"})
            return FakeResponse(200, {"ok": True, "user": {"id": rec["id"], "name": rec["name"], "level": rec["level"]}})
        raise AssertionError(f"unexpected GET {url}")

    async def post(self, url: str, json: dict | None = None, timeout=None, **kw):
        body = json or {}
        if url.endswith("/api/view/consume"):
            self.view_consume_calls += 1
            return FakeResponse(200, self._view_consume(body))
        raise AssertionError(f"unexpected POST {url}")

    def _view_consume(self, body: dict) -> dict:
        # Worker の resolveViewIdentity と同じ解決順・上限で数える。
        user_token = (body.get("userToken") or "").strip()
        if user_token:
            rec = self._resolve_user(user_token)
            if rec:
                limit = VIEW_LIMIT_BY_LEVEL[rec["level"]]
                if limit is None:
                    return {"ok": True, "allowed": True, "unlimited": True, "used": 0, "remaining": None, "limit": None}
                key = f"view:u:{rec['id']}"
                return self._count(key, limit)
        vip_token = (body.get("vipToken") or "").strip()
        if vip_token:
            role = self.vip_tokens.get(vip_token)
            if role == "owner":
                return {"ok": True, "allowed": True, "unlimited": True, "used": 0, "remaining": None, "limit": None}
            if role == "vip":
                return self._count(f"view:s:{vip_token}", 50)
        return self._count(f"view:{body.get('ip', '')}", 5)

    def _count(self, key: str, limit: int) -> dict:
        used = self.view_counts.get(key, 0)
        if used >= limit:
            return {"ok": True, "allowed": False, "used": used, "remaining": 0, "limit": limit}
        self.view_counts[key] = used + 1
        return {"ok": True, "allowed": True, "used": used + 1, "remaining": limit - (used + 1), "limit": limit}


def make_request(cookies: dict | None = None, ip: str = "203.0.113.1") -> Request:
    headers = []
    if cookies:
        headers.append((b"cookie", "; ".join(f"{k}={v}" for k, v in cookies.items()).encode()))
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/watch",
        "headers": headers,
        "client": (ip, 12345),
        "query_string": b"",
        "scheme": "http",
        "server": ("testserver", 80),
    }
    return Request(scope)


def sample_data() -> dict:
    return {
        "formatStreams": [
            {"qualityLabel": "1080p", "container": "mp4", "url": "u1080"},
            {"qualityLabel": "720p", "container": "mp4", "url": "u720"},
            {"qualityLabel": "360p", "container": "mp4", "url": "u360"},
            {"qualityLabel": "144p", "container": "mp4", "url": "u144"},
            {"qualityLabel": "720p", "container": "m3u8", "url": "uhls"},
        ],
        "adaptiveFormats": [
            {"type": "video/mp4", "qualityLabel": "2160p", "url": "v2160"},
            {"type": "video/mp4", "qualityLabel": "1080p", "url": "v1080"},
            {"type": "video/mp4", "qualityLabel": "720p", "url": "v720"},
            {"type": "video/mp4", "qualityLabel": "480p", "url": "v480"},
            {"type": "video/mp4", "qualityLabel": "144p", "url": "v144"},
            {"type": "audio/mp4", "bitrate": 256000, "url": "a256"},
            {"type": "audio/webm", "bitrate": 128000, "url": "a128"},
            {"type": "audio/webm", "bitrate": 48000, "url": "a48"},
        ],
    }


def urls(items) -> list:
    return [f["url"] for f in items]


def main() -> int:
    failures = []

    def check(name: str, cond: bool, detail: str = ""):
        print(("PASS " if cond else "FAIL ") + name + (f" :: {detail}" if detail and not cond else ""))
        if not cond:
            failures.append(name)

    worker = FakeWorker()

    async def fake_get_client():
        return worker

    core.get_client = fake_get_client  # type: ignore[assignment]

    def reset_caches():
        vip._verify_cache.clear()
        users.clear_user_verify_cache()

    # ── 1. レベル定義が確定値になっている ──
    g, v, p = users.LEVELS[0], users.LEVELS[1], users.LEVELS[2]
    check("一般: 視聴5回・DL不可・144p・最低音質・遅延1.5秒・経路選択不可",
          g["view_daily_limit"] == 5 and g["dl_daily_limit"] == 0 and g["max_height"] == 144
          and g["audio_lowest_only"] is True and g["stream_delay_seconds"] == 1.5
          and g["route_select"] is False, str(g))
    check("VIP: 視聴50回・DL10回・720p・音質無制限・遅延なし・経路選択不可",
          v["view_daily_limit"] == 50 and v["dl_daily_limit"] == 10 and v["max_height"] == 720
          and v["audio_lowest_only"] is False and v["stream_delay_seconds"] == 0
          and v["route_select"] is False, str(v))
    check("プレミアム: 視聴無制限・DL30回・画質無制限・経路選択可",
          p["view_daily_limit"] is None and p["dl_daily_limit"] == 30 and p["max_height"] is None
          and p["route_select"] is True, str(p))
    check("共有VIP定数: DL10回・視聴50回",
          users.SHARED_VIP_DL_DAILY_LIMIT == 10 and users.SHARED_VIP_VIEW_DAILY_LIMIT == 50)

    # ── 2. _tier_of の区別 ──
    async def tier_cases():
        reset_caches()
        results = {}
        results["anon"] = await vip._tier_of(make_request())
        results["shared_vip"] = await vip._tier_of(make_request({"choco_vip": SHARED_VIP_TOKEN}))
        results["shared_owner"] = await vip._tier_of(make_request({"choco_owner": SHARED_OWNER_TOKEN}))
        results["general"] = await vip._tier_of(make_request({"choco_user": "tok-general"}))
        results["vip"] = await vip._tier_of(make_request({"choco_user": "tok-vip"}))
        results["premium"] = await vip._tier_of(make_request({"choco_user": "tok-premium"}))
        return results

    tiers = asyncio.run(tier_cases())
    check("_tier_of: 未ログインは general", tiers["anon"] == "general", str(tiers))
    check("_tier_of: 共有VIPは vip", tiers["shared_vip"] == "vip", str(tiers))
    check("_tier_of: 共有ownerは owner", tiers["shared_owner"] == "owner", str(tiers))
    check("_tier_of: 個人 一般/VIP/プレミアム",
          tiers["general"] == "general" and tiers["vip"] == "vip" and tiers["premium"] == "premium", str(tiers))

    # ── 3. 形式制限（画質・音質） ──
    out = watch_router._limit_formats_for_role(sample_data(), "general")
    check("一般: 結合形式は144pのみ", urls(out["formatStreams"]) == ["u144"], str(urls(out["formatStreams"])))
    check("一般: 映像は144pのみ・音声は最低ビットレートのみ",
          urls([f for f in out["adaptiveFormats"] if f["type"].startswith("video/")]) == ["v144"]
          and urls([f for f in out["adaptiveFormats"] if f["type"].startswith("audio/")]) == ["a48"],
          str(urls(out["adaptiveFormats"])))

    out = watch_router._limit_formats_for_role(sample_data(), "vip")
    check("VIP: 結合形式は720p以下（HLS除く）", urls(out["formatStreams"]) == ["u720", "u360", "u144"], str(urls(out["formatStreams"])))
    check("VIP: 映像は720p以下・音声は全て残る",
          urls([f for f in out["adaptiveFormats"] if f["type"].startswith("video/")]) == ["v720", "v480", "v144"]
          and urls([f for f in out["adaptiveFormats"] if f["type"].startswith("audio/")]) == ["a256", "a128", "a48"],
          str(urls(out["adaptiveFormats"])))

    src = sample_data()
    out = watch_router._limit_formats_for_role(src, "premium")
    check("プレミアム: 無制限（そのまま）", out == src)
    out = watch_router._limit_formats_for_role(sample_data(), "owner")
    check("owner: 無制限（そのまま）", out == sample_data())
    out = watch_router._limit_formats_for_role(sample_data(), None)
    check("旧 role 表記 None は一般として制限される",
          urls(out["formatStreams"]) == ["u144"], str(urls(out["formatStreams"])))

    out = watch_router._limit_formats_for_role(sample_data(), "premium", emergency=True)
    check("緊急モード: プレミアムでも最低画質＋最低音質になる",
          urls(out["formatStreams"]) == ["u144"]
          and urls([f for f in out["adaptiveFormats"] if f["type"].startswith("video/")]) == ["v144"]
          and urls([f for f in out["adaptiveFormats"] if f["type"].startswith("audio/")]) == ["a48"],
          str(urls(out["adaptiveFormats"])))

    # ── 4. 通信制限（遅延）は一般だけ ──
    async def delay_cases():
        recorded = []
        real_sleep = asyncio.sleep

        async def fake_sleep(seconds):
            recorded.append(seconds)

        asyncio.sleep = fake_sleep
        try:
            for tier in ("general", "vip", "premium", "owner", None):
                await watch_router._free_stream_delay(tier)
        finally:
            asyncio.sleep = real_sleep
        return recorded

    recorded = asyncio.run(delay_cases())
    check("遅延: 一般（と旧表記 None）だけ 1.5 秒", recorded == [1.5, 1.5], str(recorded))

    # ── 5. 経路の単一選択はプレミアム限定 ──
    async def route_cases():
        reset_caches()
        results = {}
        results["general"] = await watch_router._effective_route(make_request({"choco_user": "tok-general"}), "gas")
        results["vip"] = await watch_router._effective_route(make_request({"choco_user": "tok-vip"}), "gas")
        results["shared_vip"] = await watch_router._effective_route(make_request({"choco_vip": SHARED_VIP_TOKEN}), "self")
        results["premium"] = await watch_router._effective_route(make_request({"choco_user": "tok-premium"}), "gas")
        results["owner"] = await watch_router._effective_route(make_request({"choco_owner": SHARED_OWNER_TOKEN}), "self")
        results["premium_auto"] = await watch_router._effective_route(make_request({"choco_user": "tok-premium"}), "auto")
        return results

    routes = asyncio.run(route_cases())
    check("経路: 一般・VIP・共有VIPの指定は auto に倒れる",
          routes["general"] == "auto" and routes["vip"] == "auto" and routes["shared_vip"] == "auto", str(routes))
    check("経路: プレミアム・owner は指定が通る",
          routes["premium"] == "gas" and routes["owner"] == "self" and routes["premium_auto"] == "auto", str(routes))

    # ── 6. 視聴ゲート（レベル別の消費・拒否） ──
    async def gate_cases():
        reset_caches()
        results = {}

        # 一般（未ログイン相当・IP単位）：5回まで、6回目は拒否
        allowed = []
        for _ in range(6):
            ok, tier = await pages_router._free_view_allowed(make_request(ip="203.0.113.10"))
            allowed.append(ok)
        results["anon"] = (allowed, tier)

        # 個人 一般：個人単位。IP を変えても同じ 5 回に数える
        allowed = []
        for i in range(6):
            ok, tier = await pages_router._free_view_allowed(
                make_request({"choco_user": "tok-general"}, ip=f"203.0.113.{20 + i}"))
            allowed.append(ok)
        results["general_user"] = (allowed, tier)

        # 個人 VIP：50回まで、51回目は拒否
        allowed = []
        for _ in range(51):
            ok, tier = await pages_router._free_view_allowed(make_request({"choco_user": "tok-vip"}))
            allowed.append(ok)
        results["vip_user"] = (allowed, tier)

        # 共有 VIP：VIP レベル相当（50回まで）
        allowed = []
        for _ in range(51):
            ok, tier = await pages_router._free_view_allowed(make_request({"choco_vip": SHARED_VIP_TOKEN}))
            allowed.append(ok)
        results["shared_vip"] = (allowed, tier)

        # プレミアム・owner：無制限で consume 自体を呼ばない
        before = worker.view_consume_calls
        ok_p, tier_p = await pages_router._free_view_allowed(make_request({"choco_user": "tok-premium"}))
        ok_o, tier_o = await pages_router._free_view_allowed(make_request({"choco_owner": SHARED_OWNER_TOKEN}))
        results["unlimited"] = (ok_p, tier_p, ok_o, tier_o, worker.view_consume_calls == before)
        return results

    gates = asyncio.run(gate_cases())
    allowed, tier = gates["anon"]
    check("視聴ゲート: 一般（IP単位）は5回まで", allowed == [True] * 5 + [False] and tier == "general", str(gates["anon"]))
    allowed, tier = gates["general_user"]
    check("視聴ゲート: 個人（一般）はIPを変えても5回まで", allowed == [True] * 5 + [False] and tier == "general", str(gates["general_user"]))
    allowed, tier = gates["vip_user"]
    check("視聴ゲート: 個人VIPは50回まで", allowed == [True] * 50 + [False] and tier == "vip", str(gates["vip_user"]))
    allowed, tier = gates["shared_vip"]
    check("視聴ゲート: 共有VIPは50回まで（VIPレベル相当）", allowed == [True] * 50 + [False] and tier == "vip", str(gates["shared_vip"]))
    ok_p, tier_p, ok_o, tier_o, no_consume = gates["unlimited"]
    check("視聴ゲート: プレミアム・ownerは無制限で数えない",
          ok_p and tier_p == "premium" and ok_o and tier_o == "owner" and no_consume,
          str(gates["unlimited"]))

    print()
    if failures:
        print(f"{len(failures)} 件失敗: {failures}")
        return 1
    print("全テスト合格")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
