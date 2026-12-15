"""ライブラリ同期の中継 API（v2.19）。

履歴・お気に入り・登録チャンネル・プレイリスト・再生位置などを、
個人アカウント（個人パスワード）または owner の棚として Worker KV に
保存し、端末をまたいで同期する。共有VIP合言葉は複数人で同じ棚に
なってしまうため対象外（403 sync_not_available）。

トークンは Cookie から取り、Worker へだけ渡す。応答にトークンは含めない。
マージ（統合・削除の墓標処理）はフロント側 library.js が行い、ここは
サイズと形の検証だけをして中継する。
"""

import json

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from routers.users import USER_COOKIE_NAME, _worker_post
from routers.vip import OWNER_COOKIE_NAME

router = APIRouter()

_SYNC_MAX_BYTES = 512 * 1024
_NO_STORE = {"Cache-Control": "no-store"}


def _tokens(request: Request) -> dict:
    payload = {}
    user_token = request.cookies.get(USER_COOKIE_NAME)
    if user_token:
        payload["userToken"] = user_token
    owner_token = request.cookies.get(OWNER_COOKIE_NAME)
    if owner_token:
        payload["token"] = owner_token
    return payload


@router.post("/api/library/pull")
async def library_pull(request: Request):
    payload = _tokens(request)
    if not payload:
        return JSONResponse(
            {"ok": False, "error": "sync_not_available"}, status_code=403,
            headers=_NO_STORE,
        )
    status, result = await _worker_post("/api/library/pull", payload)
    return JSONResponse(result, status_code=status, headers=_NO_STORE)


@router.post("/api/library/push")
async def library_push(request: Request):
    payload = _tokens(request)
    if not payload:
        return JSONResponse(
            {"ok": False, "error": "sync_not_available"}, status_code=403,
            headers=_NO_STORE,
        )
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(
            {"ok": False, "error": "invalid_request"}, status_code=400,
            headers=_NO_STORE,
        )
    if not isinstance(body, dict):
        return JSONResponse(
            {"ok": False, "error": "invalid_request"}, status_code=400,
            headers=_NO_STORE,
        )
    data = body.get("data")
    updated_at = body.get("updatedAt")
    if not isinstance(data, dict) or not isinstance(updated_at, (int, float)) \
            or isinstance(updated_at, bool) or updated_at <= 0:
        return JSONResponse(
            {"ok": False, "error": "invalid_data"}, status_code=400,
            headers=_NO_STORE,
        )
    if len(json.dumps(data, ensure_ascii=False).encode("utf-8")) > _SYNC_MAX_BYTES:
        return JSONResponse(
            {"ok": False, "error": "too_large"}, status_code=413,
            headers=_NO_STORE,
        )
    payload["data"] = data
    payload["updatedAt"] = updated_at
    base = body.get("baseUpdatedAt")
    payload["baseUpdatedAt"] = base if isinstance(base, (int, float)) \
        and not isinstance(base, bool) else 0
    status, result = await _worker_post("/api/library/push", payload)
    return JSONResponse(result, status_code=status, headers=_NO_STORE)
