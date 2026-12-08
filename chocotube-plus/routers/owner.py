"""owner 専用ルート（v2 owner 機能）。

- POST /api/owner/force-logout：ログイン中の全ユーザーを一斉に強制ログアウト
  する。Worker の KV にある session_generation を +1 し、古い世代番号の
  ログイン Cookie をすべて無効化する。owner 自身の Cookie も古くなるため、
  owner もログアウトされる（仕様書 §4.4「自分だけでなく」）。
- GET /api/owner/status：このブラウザが owner かどうかを返す。
"""

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

import core
from routers.vip import WORKER_BASE_URL, OWNER_COOKIE_NAME, is_owner

router = APIRouter()


async def _worker_bump(owner_token: str) -> tuple[int, dict]:
    """Worker の /api/session/bump を呼ぶ。戻り値：(HTTP status, JSON)。"""
    client = await core.get_client()
    try:
        resp = await client.post(
            f"{WORKER_BASE_URL}/api/session/bump",
            json={"token": owner_token},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        try:
            return resp.status_code, resp.json()
        except Exception:
            return resp.status_code, {"ok": False, "error": "invalid_response"}
    except Exception:
        return 502, {"ok": False, "error": "worker_unreachable"}


@router.get("/api/owner/status")
async def api_owner_status(request: Request):
    return {"ok": True, "owner": await is_owner(request)}


@router.post("/api/owner/force-logout")
async def api_owner_force_logout(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    status, result = await _worker_bump(token)
    if status != 200 or not result.get("ok"):
        message = "認証サーバーに接続できませんでした" if status == 502 else "強制ログアウトに失敗しました"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    # このプロセスの世代キャッシュも新しい値に更新する。更新しないと
    # キャッシュの有効期間（60秒）の間は古い Cookie が通り続けてしまう。
    import time

    core._generation_cache.update({"value": result.get("generation"), "at": time.time()})
    return {"ok": True, "generation": result.get("generation")}
