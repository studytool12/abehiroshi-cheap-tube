import asyncio
import io
import json
import os
import pathlib
import re
import time

import httpx
import segno
from fastapi import APIRouter
from fastapi.responses import JSONResponse, Response

from core import APP_VERSION, DISPLAY_NAME, get_client

router = APIRouter()


@router.get("/whats")
async def whats():
    return {"name": DISPLAY_NAME}


@router.get("/version")
async def version():
    return {"ver": APP_VERSION}


# ── QRコード（v1.33）─────────────────────────────────────────────────────────
# 視聴中の動画の YouTube URL を QRコード（SVG）で返す。スマホで読み取って
# その場で開くためのもの。videoId（11文字）以外は受け付けないので、任意の
# URL を QR化する抜け道にはならない。QR は決定的な内容なので1日キャッシュ可。
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")


@router.get("/api/qr")
async def qr_code(v: str = ""):
    if not _VIDEO_ID_RE.match(v or ""):
        return JSONResponse({"ok": False, "error": "invalid_video_id"}, status_code=400)
    url = f"https://www.youtube.com/watch?v={v}"
    buf = io.BytesIO()
    segno.make(url, error="m").save(buf, kind="svg", scale=8, border=2)
    return Response(
        content=buf.getvalue(),
        media_type="image/svg+xml",
        headers={"Cache-Control": "public, max-age=86400"},
    )


# ── Choco chat (内蔵データ) ───────────────────────────────────────────────────
# かつては本家リポジトリ（kuru-bana/choco-chat-tool）から最新URLと利用規約を
# 取得していた。独立に伴い、最終時点の内容をアプリ内に内蔵して返す。

_CHAT_SERVER_URL = "https://choco-chats-production.up.railway.app"
_TOS_PATH = pathlib.Path(__file__).with_name("chat_tos.json")


def _load_tos() -> dict:
    try:
        return json.loads(_TOS_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {"lastUpdated": "", "blocks": []}


_TOS_DATA = _load_tos()


@router.get("/api/tos")
async def api_tos():
    return JSONResponse(_TOS_DATA)


@router.get("/choco-chat-new")
async def choco_chat_new():
    return JSONResponse({"url": _CHAT_SERVER_URL})


# ── Backend status ────────────────────────────────────────────────────────────
# 概要ページの「接続状態」表示用。companion / Worker API / Invidious の
# 到達性をサーバー側で確認する。結果は3分キャッシュし、確認自体も
# 短いタイムアウトで打ち切るため、表示側は非同期に読み込む前提。

_STATUS_CACHE = {"time": 0.0, "data": None}
_STATUS_TTL = 180


async def _probe(url: str, method: str = "GET") -> bool:
    try:
        client = await get_client()
        resp = await client.request(method, url, timeout=httpx.Timeout(5.0))
        return resp.status_code < 500
    except Exception:
        return False


async def _collect_backend_status() -> dict:
    results = {}

    comp_bases = [
        b.rstrip("/")
        for b in (
            os.environ.get("COMPANION_BASE_URL", ""),
            os.environ.get("COMPANION_BASE_URL2", ""),
        )
        if b.strip()
    ]
    if comp_bases:
        probes = await asyncio.gather(*[_probe(base + "/") for base in comp_bases])
        results["companion"] = {
            "configured": True,
            "ok": any(probes),
            "detail": f"{sum(probes)}/{len(probes)} ホスト到達可",
        }
    else:
        results["companion"] = {
            "configured": False,
            "ok": False,
            "detail": "外部ホスト未設定（内蔵companionは本番環境では利用不可）",
        }

    worker_base = os.environ.get("WORKER_API_BASE_URL", "").strip().rstrip("/")
    if worker_base:
        ok = await _probe(f"{worker_base}/api/v1/trending")
        results["worker"] = {
            "configured": True,
            "ok": ok,
            "detail": "到達可" if ok else "到達不可",
        }
    else:
        results["worker"] = {
            "configured": False,
            "ok": False,
            "detail": "WORKER_API_BASE_URL 未設定",
        }

    ritoge_ok = await _probe("https://invidious.ritoge.com/api/v1/stats")
    results["invidious"] = {
        "configured": True,
        "ok": ritoge_ok,
        "detail": "invidious.ritoge.com " + ("到達可" if ritoge_ok else "到達不可"),
    }

    return {"backends": results, "checked_at": int(time.time())}


@router.get("/api/backend-status")
async def backend_status():
    now = time.time()
    cached = _STATUS_CACHE["data"]
    if cached is not None and now - _STATUS_CACHE["time"] < _STATUS_TTL:
        return cached
    data = await _collect_backend_status()
    _STATUS_CACHE["data"] = data
    _STATUS_CACHE["time"] = now
    return data
