"""Health page: /health (HTML) + /api/health (JSON).

Public endpoints (like /version). Checks the app itself, the Cloudflare
Worker, the PC companion, the GAS relay config state and nemu's Worker,
plus the key API routes on demand. Auto-refresh on the page pauses while
the tab is hidden (spec 8.6).
"""

import asyncio
import time

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from core import get_client, instance_health_snapshot, instance_matrix_snapshot
from routers.vip import WORKER_BASE_URL

router = APIRouter()

_STARTED_AT = time.time()

# Short per-check timeouts so the page never hangs on a dead dependency.
_CHECK_TIMEOUT = 3.0

# v1.59 (M2): ねむの Worker のプレイヤー確認は別途長めのタイムアウトにする。
# 検索の videos 呼び出しは 2.5 秒前後かかることがある。
_NEMU_PLAYER_TIMEOUT = 5.0


async def _check_worker() -> dict:
    try:
        client = await get_client()
        t0 = time.monotonic()
        resp = await client.get(f"{WORKER_BASE_URL}/health", timeout=httpx.Timeout(_CHECK_TIMEOUT))
        ms = int((time.monotonic() - t0) * 1000)
        if resp.status_code == 200:
            return {"name": "Worker（Cloudflare）", "ok": True, "detail": "abe ワーカーが応答", "ms": ms}
        return {"name": "Worker（Cloudflare）", "ok": False, "detail": f"HTTP {resp.status_code}", "ms": ms}
    except Exception as e:
        return {"name": "Worker（Cloudflare）", "ok": False, "detail": str(e)[:80], "ms": None}


async def _check_companion() -> dict:
    import os

    base = os.environ.get("COMPANION_BASE_URL") or ""
    if not base:
        return {"name": "PC中継（companion）", "ok": False, "detail": "未設定", "ms": None}
    try:
        client = await get_client()
        t0 = time.monotonic()
        resp = await client.get(base.rstrip("/"), timeout=httpx.Timeout(_CHECK_TIMEOUT))
        ms = int((time.monotonic() - t0) * 1000)
        # Any HTTP response means the PC is reachable; the companion root
        # may answer 404/405 and that still counts as alive.
        # v1.59 (M1): 5xx (502 等) は PC がオフで中継に届かない状態
        # なので ok=false にする。detail に PC がオフの可能性を明記する。
        if resp.status_code >= 500:
            return {"name": "PC中継（companion）", "ok": False, "detail": f"応答あり（HTTP {resp.status_code}）— PCがオフの可能性", "ms": ms}
        return {"name": "PC中継（companion）", "ok": True, "detail": f"応答あり（HTTP {resp.status_code}）", "ms": ms}
    except Exception:
        return {"name": "PC中継（companion）", "ok": False, "detail": "PCがオフか中継が止まっている", "ms": None}


# v1.59 (m4): GAS の死活を実際に問い合わせる。GAS の実行回数を
# 増やさないよう結果を 300 秒キャッシュする（/health は 30 秒で更新）。
_GAS_CACHE_TTL = 300
_gas_cache: dict = {"at": 0.0, "result": None}


async def _check_gas() -> dict:
    import os

    url = os.environ.get("GAS_INNERTUBE_URL") or ""
    if not url:
        return {"name": "GAS中継", "ok": False, "detail": "未設定（GASは残してあるが未デプロイ）", "ms": None}
    now = time.time()
    if _gas_cache["result"] is not None and now - _gas_cache["at"] < _GAS_CACHE_TTL:
        return dict(_gas_cache["result"])
    try:
        client = await get_client()
        t0 = time.monotonic()
        # core.get_client() は follow_redirects=True なので GAS の 302 を追う。
        resp = await client.get(url, params={"search": "test"}, timeout=httpx.Timeout(8.0))
        ms = int((time.monotonic() - t0) * 1000)
        if resp.status_code == 200:
            try:
                data = resp.json()
            except Exception:
                data = {}
            results = data.get("results") or []
            if results:
                result = {"name": "GAS中継", "ok": True, "detail": f"応答あり（検索 {len(results)}件）", "ms": ms}
            else:
                result = {"name": "GAS中継", "ok": False, "detail": "応答あり（検索結果なし）", "ms": ms}
        else:
            result = {"name": "GAS中継", "ok": False, "detail": f"HTTP {resp.status_code}", "ms": ms}
    except Exception as e:
        result = {"name": "GAS中継", "ok": False, "detail": f"応答なし（{str(e)[:40]}）", "ms": None}
    _gas_cache.update({"at": time.time(), "result": result})
    return dict(result)


async def _check_nemu() -> dict:
    import os

    base = os.environ.get("WORKER_API_BASE_URL") or "https://yt-api.myproxy0108.workers.dev"
    try:
        client = await get_client()
        t0 = time.monotonic()
        resp = await client.get(base.rstrip("/"), timeout=httpx.Timeout(_CHECK_TIMEOUT))
        ms = int((time.monotonic() - t0) * 1000)
        # v1.77: レート制限中は「応答あり」とせず、制限中と明示する。
        if resp.status_code == 429:
            return {"name": "ねむのWorker", "ok": False, "detail": "制限中（HTTP 429）", "ms": ms}
        if resp.status_code != 200:
            return {"name": "ねむのWorker", "ok": False, "detail": f"HTTP {resp.status_code}", "ms": ms}
    except Exception:
        return {"name": "ねむのWorker", "ok": False, "detail": "応答なし", "ms": None}
    # v1.59 (M2): HTTP 200 だけでは OK にしない。プレイヤー経路が使える
    # データ（formatStreams／directStreamUrl）を返すかで判定する。
    # 検索だけ生きてプレイヤーが死んでいる状態は「検索のみ可」と表示する。
    try:
        client = await get_client()
        t0 = time.monotonic()
        resp = await client.get(
            f"{base.rstrip('/')}/api/v1/videos/dQw4w9WgXcQ",
            timeout=httpx.Timeout(_NEMU_PLAYER_TIMEOUT),
        )
        ms = int((time.monotonic() - t0) * 1000)
        if resp.status_code == 200:
            try:
                data = resp.json()
            except Exception:
                data = {}
            streams = data.get("formatStreams") or []
            direct = data.get("directStreamUrl") or ""
            if streams or direct:
                return {"name": "ねむのWorker", "ok": True, "detail": "応答あり（検索・プレイヤー可）", "ms": ms}
            return {"name": "ねむのWorker", "ok": False, "detail": "検索のみ可（プレイヤーにストリームなし）", "ms": ms}
        return {"name": "ねむのWorker", "ok": False, "detail": f"検索のみ可（プレイヤー HTTP {resp.status_code}）", "ms": ms}
    except Exception:
        return {"name": "ねむのWorker", "ok": False, "detail": "検索のみ可（プレイヤー確認できず）", "ms": None}


async def _check_thumb_cache() -> dict:
    try:
        client = await get_client()
        t0 = time.monotonic()
        resp = await client.get(
            f"{WORKER_BASE_URL}/api/thumb/dQw4w9WgXcQ",
            timeout=httpx.Timeout(_CHECK_TIMEOUT),
            follow_redirects=False,
        )
        ms = int((time.monotonic() - t0) * 1000)
        if resp.status_code in (200, 304):
            return {"name": "サムネイル配信（Cloudflare）", "ok": True, "detail": "キャッシュから配信", "ms": ms}
        return {"name": "サムネイル配信（Cloudflare）", "ok": False, "detail": f"HTTP {resp.status_code}", "ms": ms}
    except Exception as e:
        return {"name": "サムネイル配信（Cloudflare）", "ok": False, "detail": str(e)[:80], "ms": None}


def _route_health() -> dict:
    try:
        from routers.videos.watch import route_health_snapshot
        playback = route_health_snapshot()
    except Exception:
        playback = []
    try:
        instances = instance_health_snapshot()
    except Exception:
        instances = []
    # v2.13 健全性マトリクス（累計成功率・平均応答・最終成功/失敗）
    try:
        from routers.videos.watch import route_matrix_snapshot
        matrix_playback = route_matrix_snapshot()
    except Exception:
        matrix_playback = []
    try:
        matrix_instances = instance_matrix_snapshot()
    except Exception:
        matrix_instances = []
    return {"playback": playback, "instances": instances,
            "matrix": {"playback": matrix_playback, "instances": matrix_instances}}


_health_cache: dict = {"at": 0.0, "payload": None}
_health_lock = asyncio.Lock()


@router.get("/api/health")
async def api_health():
    """Light checks only, safe to call every 30s from the page.
    GAS確認等で3秒級かかるため15秒キャッシュし、同時実行も1つに
    絞る（ページの30秒自動更新の体感を上げる）。"""
    now = time.time()
    if _health_cache["payload"] is not None and now - _health_cache["at"] < 15:
        return JSONResponse(_health_cache["payload"])
    async with _health_lock:
        now = time.time()
        if _health_cache["payload"] is not None and now - _health_cache["at"] < 15:
            return JSONResponse(_health_cache["payload"])
        payload = await _api_health_uncached()
        _health_cache.update({"at": time.time(), "payload": payload})
        return JSONResponse(payload)


async def _api_health_uncached() -> dict:
    results = await asyncio.gather(
        _check_worker(),
        _check_companion(),
        _check_gas(),
        _check_nemu(),
        _check_thumb_cache(),
    )
    checks = list(results)
    uptime = int(time.time() - _STARTED_AT)
    checks.insert(
        0,
        {
            "name": "アプリ本体（Render）",
            "ok": True,
            "detail": f"稼働中（起動から {uptime // 3600}時間{(uptime % 3600) // 60}分）",
            "ms": 0,
        },
    )
    all_ok = all(c["ok"] for c in checks)
    return {
        "ok": all_ok,
        "checked_at": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime()),
        "checks": checks,
        # v2.11 経路ヘルス可視化: 回避中の経路・インスタンス（無ければ空）
        "routes": _route_health(),
    }


_deep_cache: dict = {"at": 0.0, "payload": None}
_deep_lock = asyncio.Lock()


@router.get("/api/health/deep")
async def api_health_deep():
    """On-demand API checks (a real search + a video-info lookup).
    Not part of the 30s auto-refresh, to avoid hammering YouTube.
    公開エンドポイントで実検索を起こすため、結果を60秒キャッシュし
    同時実行も1つに絞る（連打で上流を叩かせない）。"""
    now = time.time()
    if _deep_cache["payload"] is not None and now - _deep_cache["at"] < 60:
        return JSONResponse(_deep_cache["payload"])
    async with _deep_lock:
        now = time.time()
        if _deep_cache["payload"] is not None and now - _deep_cache["at"] < 60:
            return JSONResponse(_deep_cache["payload"])
        payload = await _api_health_deep_uncached()
        _deep_cache.update({"at": time.time(), "payload": payload})
        return JSONResponse(payload)


async def _api_health_deep_uncached() -> dict:
    async def _check_selfsearch() -> dict:
        try:
            # 自作検索APIの本体は Worker の /api/yt/search。アプリの
            # /api/selfsearch は同じ先を呼ぶので、ここでは Worker 直で確認する。
            client = await get_client()
            t0 = time.monotonic()
            resp = await client.get(
                f"{WORKER_BASE_URL}/api/yt/search",
                params={"q": "test"},
                timeout=httpx.Timeout(15.0),
            )
            ms = int((time.monotonic() - t0) * 1000)
            data = resp.json() if resp.status_code == 200 else {}
            ok = resp.status_code == 200 and bool(data.get("results"))
            return {"name": "自作検索API", "ok": ok, "detail": f"{len(data.get('results', []))}件" if ok else f"HTTP {resp.status_code}", "ms": ms}
        except Exception as e:
            return {"name": "自作検索API", "ok": False, "detail": str(e)[:80], "ms": None}

    async def _check_videoinfo() -> dict:
        try:
            client = await get_client()
            t0 = time.monotonic()
            resp = await client.get(
                f"{WORKER_BASE_URL}/api/cache/videoinfo/dQw4w9WgXcQ",
                timeout=httpx.Timeout(10.0),
            )
            ms = int((time.monotonic() - t0) * 1000)
            ok = resp.status_code == 200
            return {"name": "動画情報キャッシュ（Cloudflare）", "ok": ok, "detail": resp.headers.get("X-Cache", "") if ok else f"HTTP {resp.status_code}", "ms": ms}
        except Exception as e:
            return {"name": "動画情報キャッシュ（Cloudflare）", "ok": False, "detail": str(e)[:80], "ms": None}

    # v1.59 (m5): Vercelプレイヤー・GAS検索・ねむ検索を実際に叩くチェックを追加。
    # 既存の 60 秒キャッシュ＋ロックはそのまま。5 件は並行で叩く。
    async def _check_vercel_player() -> dict:
        import os

        base = os.environ.get("VERCEL_API_BASE_URL", "").strip().rstrip("/")
        if not base:
            return {"name": "Vercelプレイヤー", "ok": False, "detail": "未設定", "ms": None}
        try:
            client = await get_client()
            t0 = time.monotonic()
            resp = await client.get(f"{base}/api/yt/player/dQw4w9WgXcQ", timeout=httpx.Timeout(10.0))
            ms = int((time.monotonic() - t0) * 1000)
            if resp.status_code == 200:
                try:
                    data = resp.json()
                except Exception:
                    data = {}
                sd = data.get("streamingData") or {}
                n = len(sd.get("formats") or []) + len(sd.get("adaptiveFormats") or [])
                if n:
                    return {"name": "Vercelプレイヤー", "ok": True, "detail": f"ストリーム {n}件", "ms": ms}
                return {"name": "Vercelプレイヤー", "ok": False, "detail": "ストリームなし", "ms": ms}
            return {"name": "Vercelプレイヤー", "ok": False, "detail": f"HTTP {resp.status_code}", "ms": ms}
        except Exception as e:
            return {"name": "Vercelプレイヤー", "ok": False, "detail": str(e)[:80], "ms": None}

    async def _check_gas_search() -> dict:
        import os

        url = os.environ.get("GAS_INNERTUBE_URL") or ""
        if not url:
            return {"name": "GAS検索", "ok": False, "detail": "未設定", "ms": None}
        try:
            client = await get_client()
            t0 = time.monotonic()
            resp = await client.get(url, params={"search": "test"}, timeout=httpx.Timeout(10.0))
            ms = int((time.monotonic() - t0) * 1000)
            if resp.status_code == 200:
                try:
                    data = resp.json()
                except Exception:
                    data = {}
                results = data.get("results") or []
                if results:
                    return {"name": "GAS検索", "ok": True, "detail": f"{len(results)}件", "ms": ms}
                return {"name": "GAS検索", "ok": False, "detail": "検索結果なし", "ms": ms}
            return {"name": "GAS検索", "ok": False, "detail": f"HTTP {resp.status_code}", "ms": ms}
        except Exception as e:
            return {"name": "GAS検索", "ok": False, "detail": str(e)[:80], "ms": None}

    async def _check_nemu_search() -> dict:
        import os

        base = os.environ.get("WORKER_API_BASE_URL") or "https://yt-api.myproxy0108.workers.dev"
        try:
            client = await get_client()
            t0 = time.monotonic()
            resp = await client.get(f"{base.rstrip('/')}/api/yt/search", params={"q": "test"}, timeout=httpx.Timeout(10.0))
            ms = int((time.monotonic() - t0) * 1000)
            if resp.status_code == 200:
                try:
                    data = resp.json()
                except Exception:
                    data = {}
                results = data.get("results") or []
                if results:
                    return {"name": "ねむ検索", "ok": True, "detail": f"{len(results)}件", "ms": ms}
                return {"name": "ねむ検索", "ok": False, "detail": "検索結果なし", "ms": ms}
            return {"name": "ねむ検索", "ok": False, "detail": f"HTTP {resp.status_code}", "ms": ms}
        except Exception as e:
            return {"name": "ねむ検索", "ok": False, "detail": str(e)[:80], "ms": None}

    checks = list(
        await asyncio.gather(
            _check_selfsearch(),
            _check_videoinfo(),
            _check_vercel_player(),
            _check_gas_search(),
            _check_nemu_search(),
        )
    )
    return {"ok": all(c["ok"] for c in checks), "checks": checks}


@router.get("/health")
async def health_page(request: Request):
    from routers.pages import templates

    return templates.TemplateResponse(request, "health.html", {})


# v1.65: 外部APIに依存しない軽量なヘルスチェック。Render のヘルスチェック用。
# 外部（Worker・Invidious等）が死んでいても常に 200 を返す。
@router.get("/healthz")
async def healthz():
    return {"ok": True}


# v1.61: 玄関プロキシの現在モード（disabled / proxy / fallback）。
# プロキシ有効時もこのパスだけは転送せず、このサーバー自身が応答する。
# 秘密情報（転送先URL・シークレット）は含めない。
@router.get("/api/health/proxy")
async def api_health_proxy():
    import gateway

    return JSONResponse({"ok": True, **gateway.status()})
