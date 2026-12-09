import os
import time
from urllib.parse import quote, urlparse

import httpx
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse

import core
from routers.vip import VIP_COOKIE_NAME, WORKER_BASE_URL, _role_of

router = APIRouter()

# v1.18 VIP 区別化：ダウンロードは VIP 以上だけ。Free は禁止、
# VIP は 1 日 5 回まで（v1.21 で 3 回から変更。回数は Cloudflare Worker
# の KV で数える）、owner は無制限。サムネイル（ytimg）は画像のため対象外。
_DL_UPGRADE_MESSAGE = (
    "ダウンロードはVIP専用です。設定のVIPタブから合言葉で"
    "アップグレードしてください。"
)
_DL_LIMIT_MESSAGE = (
    "今日のダウンロード回数を使い切りました（1日5回まで）。"
    "明日またお試しください。"
)
# v1.29 緊急帯域保護モード：free のダウンロードは止まる。
_DL_EMERGENCY_MESSAGE = (
    "緊急帯域保護モード中のため、今はダウンロードできません。"
    "しばらく経ってからもう一度お試しください。"
)


async def _worker_dl_consume(token: str) -> tuple[bool, dict]:
    """Worker の /api/dl/consume を呼ぶ。戻り値：(通信成功, JSON)。"""
    try:
        client = await core.get_client()
        resp = await client.post(
            f"{WORKER_BASE_URL}/api/dl/consume",
            json={"token": token},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        try:
            return resp.status_code == 200, resp.json()
        except Exception:
            return False, {}
    except Exception:
        return False, {}


async def _worker_dl_status(token: str) -> dict:
    """Worker の /api/dl/status を呼ぶ。失敗時は Free 扱いで返す。"""
    try:
        client = await core.get_client()
        resp = await client.get(
            f"{WORKER_BASE_URL}/api/dl/status",
            params={"token": token},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        if resp.status_code == 200:
            return resp.json()
    except Exception:
        pass
    return {"ok": True, "role": "free", "used": 0, "remaining": 0, "limit": 0}


@router.get("/api/dl/status")
async def api_dl_status(request: Request):
    """今日のダウンロード権限と残り回数を返す（画面表示用）。
    Free は limit 0、owner は unlimited。"""
    role = await _role_of(request)
    emergency = await core.is_emergency()
    if role == "owner":
        return {"ok": True, "role": "owner", "unlimited": True, "used": 0, "remaining": None, "limit": None, "emergency": emergency}
    if role == "vip":
        token = request.cookies.get(VIP_COOKIE_NAME) or ""
        data = await _worker_dl_status(token)
        return {
            "ok": True,
            "role": "vip",
            "used": data.get("used", 0),
            "remaining": data.get("remaining", 0),
            "limit": data.get("limit", 3),
            "emergency": emergency,
        }
    return {"ok": True, "role": "free", "used": 0, "remaining": 0, "limit": 0, "emergency": emergency}


async def _worker_view_consume(ip: str) -> dict | None:
    """Worker の /api/view/consume を呼ぶ。失敗時は None（通す）。"""
    try:
        client = await core.get_client()
        resp = await client.post(
            f"{WORKER_BASE_URL}/api/view/consume",
            json={"ip": ip},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        if resp.status_code == 200:
            return resp.json()
    except Exception:
        pass
    return None


async def _worker_view_status(ip: str) -> dict | None:
    """Worker の /api/view/status を呼ぶ。失敗時は None。"""
    try:
        client = await core.get_client()
        resp = await client.get(
            f"{WORKER_BASE_URL}/api/view/status",
            params={"ip": ip},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        if resp.status_code == 200:
            return resp.json()
    except Exception:
        pass
    return None


@router.get("/api/view/status")
async def api_view_status(request: Request):
    """今日の視聴権限と残り回数を返す（画面表示用）。
    VIP/owner は unlimited、Free は IP 単位で 1 日 10 回まで。"""
    role = await _role_of(request)
    if role is not None:
        return {"ok": True, "role": role, "unlimited": True, "used": 0, "remaining": None, "limit": None}
    forwarded = request.headers.get("x-forwarded-for")
    ip = forwarded.split(",")[0].strip() if forwarded else ((request.client.host if request.client else None) or "unknown")
    data = await _worker_view_status(ip)
    if data is None:
        return {"ok": True, "role": "free", "used": 0, "remaining": 10, "limit": 10}
    return {"ok": True, "role": "free", "used": data.get("used", 0), "remaining": data.get("remaining", 10), "limit": data.get("limit", 10)}

# Public base URL of the user's PC download proxy (ngrok fixed domain).
# When it is reachable, via=pc downloads are 302-redirected straight to the
# PC so the media bytes never pass through this server (Render free-tier
# bandwidth is only 5 GB/month). COMPANION_DL_PUBLIC_BASE overrides it.
_DL_PUBLIC_BASE = os.environ.get(
    "COMPANION_DL_PUBLIC_BASE", "https://hangup-qualm-census.ngrok-free.dev"
).rstrip("/")

# Liveness probe for the public base: short timeout, result cached in
# memory for a short while so /download does not probe on every request.
_DL_PROBE_TTL = 60.0
_dl_probe_cache = {"time": 0.0, "alive": False}


async def _dl_public_alive() -> bool:
    if not _DL_PUBLIC_BASE:
        return False
    now = time.monotonic()
    if now - _dl_probe_cache["time"] < _DL_PROBE_TTL:
        return bool(_dl_probe_cache["alive"])
    alive = False
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=2.0, read=3.0, write=2.0, pool=2.0)) as probe:
            resp = await probe.get(f"{_DL_PUBLIC_BASE}/dl")
            # ngrok answers with its own error page (Ngrok-Error-Code
            # header, e.g. ERR_NGROK_3200) while the tunnel is down; any
            # other response means the PC endpoint itself answered.
            alive = "ngrok-error-code" not in resp.headers
    except Exception:
        alive = False
    _dl_probe_cache.update(time=now, alive=alive)
    return alive

# Downloads use a dedicated client: the shared client's 5s connect timeout
# is too tight for media hosts, and its 18s read timeout can abort slow
# large-file streams.
_DL_TIMEOUT = httpx.Timeout(connect=20.0, read=60.0, write=20.0, pool=20.0)

# This proxy exists so browsers save files with a proper name instead of
# playing them. Only allow the media hosts the app actually produces URLs
# for, so the endpoint cannot be abused as an open proxy.
_ALLOWED_HOST_SUFFIXES = (".googlevideo.com", ".ytimg.com")


def _host_allowed(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host:
        return False
    return any(host == suffix[1:] or host.endswith(suffix) for suffix in _ALLOWED_HOST_SUFFIXES)


@router.get("/download")
async def download(request: Request, url: str = Query(...), filename: str = Query(default="download"), via: str = Query(default="")):
    if not _host_allowed(url):
        return JSONResponse({"error": "host not allowed"}, status_code=400)
    # v1.18 VIP 区別化：メディアのダウンロードは VIP 以上だけ。
    # サムネイル（ytimg）は画像のため対象外。
    host = (urlparse(url).hostname or "").lower()
    is_thumbnail = host.endswith(".ytimg.com") or host == "ytimg.com"
    if not is_thumbnail:
        role = await _role_of(request)
        if role is None:
            # v1.29: 緊急帯域保護モードのときは free のダウンロードは止まる
            # （普段から free は VIP 専用のため止まっているが、理由を分けて伝える）。
            if await core.is_emergency():
                return JSONResponse(
                    {"error": "download_emergency", "message": _DL_EMERGENCY_MESSAGE},
                    status_code=403,
                )
            return JSONResponse(
                {"error": "download_requires_vip", "message": _DL_UPGRADE_MESSAGE},
                status_code=403,
            )
        if role == "vip":
            token = request.cookies.get(VIP_COOKIE_NAME) or ""
            ok, data = await _worker_dl_consume(token)
            if not ok:
                return JSONResponse(
                    {"error": "download_unavailable", "message": "認証サーバーに接続できませんでした。しばらく経ってからもう一度お試しください。"},
                    status_code=502,
                )
            if not data.get("allowed"):
                return JSONResponse(
                    {"error": "download_limit", "message": _DL_LIMIT_MESSAGE},
                    status_code=403,
                )
    if via != "pc":
        # 帯域削減: 動画バイト列をこのサーバー経由で中継しない。
        # ブラウザが供給元（googlevideo / ytimg）から直接取得する。
        # サーバー中継が残るのは via=pc（自宅PC中継）だけ。
        return RedirectResponse(url=url, status_code=302)
    targets = [url]
    if via == "pc":
        from routers.videos.watch import _COMP_EXT_SECRET, _COMP_EXT_URLS

        if await _dl_public_alive():
            # Preferred path (bandwidth saving): hand the browser straight
            # to the PC's public /dl endpoint with a 302. The media bytes
            # flow PC -> browser only; this server just returns the small
            # redirect, so no download traffic counts against Render.
            return RedirectResponse(
                url=f"{_DL_PUBLIC_BASE}/dl?u={quote(url, safe='')}"
                f"&f={quote(filename, safe='')}&t={quote(_COMP_EXT_SECRET, safe='')}",
                status_code=302,
            )
        # Fallback (public tunnel down): the previous Render-relayed stream.
        # The browser never talks to the PC directly here: ts.net is
        # blocked by the user's web filter, and googlevideo refuses this
        # server's own datacenter IP (403). So relay through the download
        # proxy on the user's PC, reached server-side over the Funnel /dl
        # mount; the PC fetches the media from the home IP and we stream it
        # through. This fallback DOES consume Render bandwidth, which is
        # why the redirect above is preferred whenever the tunnel is up.
        # Hosts are tried in order (primary PC, then the fallback PC).
        if not _COMP_EXT_URLS:
            # v1.4 (#4): PC中継がオフであることが分かる文言にする
            return JSONResponse(
                {"error": "PC中継がオフです。自宅PCを起動して中継（companion）を開いてから、もう一度お試しください。PCがオフの間はPC経由ダウンロードは使えません。"},
                status_code=502,
            )
        targets = [
            f"{base}/dl?u={quote(url, safe='')}"
            f"&f={quote(filename, safe='')}&t={quote(_COMP_EXT_SECRET, safe='')}"
            for base in _COMP_EXT_URLS
        ]
    client = httpx.AsyncClient(timeout=_DL_TIMEOUT, follow_redirects=True)
    try:
        headers = {}
        range_header = request.headers.get("range")
        if range_header:
            headers["Range"] = range_header
        upstream = None
        last_status = None
        for target in targets:
            req = client.build_request("GET", target, headers=headers)
            try:
                candidate = await client.send(req, stream=True)
            except Exception:
                continue  # host unreachable: try the next one
            if candidate.is_success:
                upstream = candidate
                break
            last_status = candidate.status_code
            await candidate.aclose()
        if upstream is None:
            await client.aclose()
            if via == "pc":
                # v1.4 (#4): PC中継のホストに届かなかった = PCオフ・中継停止が原因
                return JSONResponse(
                    {"error": "PC中継に接続できませんでした。自宅PCが起動しているか、中継（ngrok / Tailscale）が有効か確認してから、もう一度お試しください。"},
                    status_code=502,
                )
            return JSONResponse(
                {"error": f"HTTP {last_status}" if last_status else "download failed"},
                status_code=502,
            )

        response_headers = {
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
            "Content-Type": upstream.headers.get("content-type", "application/octet-stream"),
        }
        for name in ("content-length", "content-range", "accept-ranges"):
            value = upstream.headers.get(name)
            if value:
                response_headers[name.title()] = value

        async def stream_body():
            try:
                async for chunk in upstream.aiter_bytes():
                    yield chunk
            finally:
                await upstream.aclose()
                await client.aclose()

        return StreamingResponse(stream_body(), status_code=upstream.status_code, headers=response_headers)
    except Exception:
        await client.aclose()
        if via == "pc":
            # v1.4 (#4): 原因がPC中継側であることを明示する
            return JSONResponse(
                {"error": "PC中継経由のダウンロードに失敗しました。自宅PCが起動しているか、中継（ngrok / Tailscale）が有効か確認してから、もう一度お試しください。"},
                status_code=502,
            )
        return JSONResponse({"error": "download failed"}, status_code=502)
