"""NAS保存機能の API（v1.62、休眠設計）。

STORAGE_DIR が未設定の環境（現在の Render）では、状態確認は
enabled:false を返し、アップロードは 503、配信は 404 になるだけで、
既存機能には一切影響しない。設定画面のアップロードUIも出ない。

将来 Orange Pi（NAS を SMB マウント）で有効化すると、ログイン済み
ユーザーがカスタム背景画像を NAS に保存できる。配信URLは推測困難な
ランダムIDで、長期キャッシュヘッダーを付けて Render 玄関プロキシの
帯域消費を初回だけに抑える。
"""

import asyncio
import hashlib
import json
import os
import re
import secrets
import time

from fastapi import APIRouter, File, Request, UploadFile
from fastapi.responses import JSONResponse, Response

import storage_backup
from nas_storage import get_storage
from routers.vip import OWNER_COOKIE_NAME, VIP_COOKIE_NAME, _role_of, is_owner

router = APIRouter()

_BG_DIR = "uploads/backgrounds"
_BG_ID_RE = re.compile(r"^[A-Za-z0-9_-]{16,40}$")
# 一般（共有合言葉）ユーザーには個人IDが無いため、ブラウザ単位の識別用
# Cookie を使う。既存の Cookie 名・localStorage キーは変更しない。
_BG_IDENTITY_COOKIE = "choco_bg_id"

# マジックバイトで判定する（拡張子・Content-Type は信用しない）。
# SVG はスクリプト混入の恐れがあるため受け付けない。
_IMAGE_TYPES = (
    (b"\xff\xd8\xff", "image/jpeg", "jpg"),
    (b"\x89PNG\r\n\x1a\n", "image/png", "png"),
    (b"GIF87a", "image/gif", "gif"),
    (b"GIF89a", "image/gif", "gif"),
)


def _detect_image(data: bytes):
    for magic, content_type, ext in _IMAGE_TYPES:
        if data.startswith(magic):
            return content_type, ext
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp", "webp"
    return None


def _upload_total_max() -> int:
    """アップロード全体の上限（Cookie を消して容量制限を回避されても
    NAS を埋め尽くされないための最終防衛）。"""
    try:
        value = int(os.environ.get("STORAGE_UPLOAD_TOTAL_MAX_BYTES", ""))
    except ValueError:
        value = 0
    if value <= 0:
        value = 2 * 1024 * 1024 * 1024
    return max(10 * 1024 * 1024, min(value, 100 * 1024 * 1024 * 1024))


async def _identity(request: Request):
    """容量制限・置き換えの単位になる識別子を返す。

    個人ユーザー > owner > 共有VIPトークン > ブラウザCookie の順。
    戻り値は (identity, 新規発行したCookie値 or None)。
    """
    from routers.users import current_user

    user = await current_user(request)
    if user is not None and user.get("id"):
        return f"user:{user['id']}", None
    role = await _role_of(request)
    if role == "owner":
        return "owner", None
    vip_token = request.cookies.get(VIP_COOKIE_NAME)
    if role == "vip" and vip_token:
        digest = hashlib.sha256(vip_token.encode()).hexdigest()[:16]
        return f"vip:{digest}", None
    cookie_value = request.cookies.get(_BG_IDENTITY_COOKIE, "")
    if _BG_ID_RE.match(cookie_value):
        return f"browser:{cookie_value}", None
    new_value = secrets.token_urlsafe(18)
    return f"browser:{new_value}", new_value


def _list_background_metas(storage) -> list:
    """保存済み背景のメタデータ一覧（壊れたものは読み飛ばす）。"""
    metas = []
    for entry in storage.list_files(_BG_DIR):
        rel = entry["rel"]
        if not rel.endswith(".json"):
            continue
        raw = storage.read_bytes(rel, max_bytes=64 * 1024)
        if raw is None:
            continue
        try:
            meta = json.loads(raw.decode("utf-8"))
        except Exception:
            continue
        if isinstance(meta, dict) and isinstance(meta.get("id"), str):
            metas.append(meta)
    return metas


@router.get("/api/storage/status")
async def storage_status():
    storage = get_storage()
    status = await asyncio.to_thread(storage.status)
    return {
        "enabled": status["enabled"],
        "available": status["available"],
        "upload_enabled": bool(status["enabled"] and status["available"]),
        "thumb_serve": status["thumb_serve"],
        "upload_max_bytes": status["upload_max_bytes"],
        "upload_user_max_bytes": status["upload_user_max_bytes"],
    }


@router.post("/api/storage/background")
async def upload_background(request: Request, file: UploadFile = File(...)):
    storage = get_storage()
    if not storage.enabled:
        return JSONResponse(
            {"detail": "NAS保存はまだ有効化されていません"}, status_code=503
        )
    status = await asyncio.to_thread(storage.status)
    if not status["available"]:
        return JSONResponse(
            {"detail": "保存先（NAS）に接続できません。時間をおいて試してください"},
            status_code=503,
        )

    max_bytes = min(
        storage.config.upload_max_bytes, storage.config.upload_user_max_bytes
    )
    data = await file.read(max_bytes + 1)
    if not data:
        return JSONResponse({"detail": "ファイルが空です"}, status_code=400)
    if len(data) > max_bytes:
        limit_mb = max_bytes / (1024 * 1024)
        return JSONResponse(
            {"detail": f"ファイルが大きすぎます（{limit_mb:.0f}MBまで）"},
            status_code=413,
        )
    detected = _detect_image(data)
    if detected is None:
        return JSONResponse(
            {"detail": "対応していない画像形式です（JPEG / PNG / WebP / GIF のみ）"},
            status_code=400,
        )
    content_type, ext = detected

    identity, new_cookie = await _identity(request)

    def _store():
        # 全体上限（自分の旧ファイル置き換え分は差し引いて考える）
        metas = _list_background_metas(storage)
        own = [m for m in metas if m.get("owner") == identity]
        own_bytes = sum(int(m.get("size") or 0) for m in own)
        total_bytes, _ = storage.usage("uploads")
        if total_bytes - own_bytes + len(data) > _upload_total_max():
            return None, "full"
        bg_id = secrets.token_urlsafe(18)
        image_rel = f"{_BG_DIR}/{bg_id}.{ext}"
        meta = {
            "id": bg_id,
            "owner": identity,
            "ext": ext,
            "content_type": content_type,
            "size": len(data),
            "created_at": int(time.time()),
        }
        if not storage.write_bytes(image_rel, data):
            return None, "write_failed"
        meta_bytes = json.dumps(meta, ensure_ascii=False).encode("utf-8")
        if not storage.write_bytes(f"{_BG_DIR}/{bg_id}.json", meta_bytes, True):
            storage.delete(image_rel)
            return None, "write_failed"
        # 背景は1人1枚。新しい保存に成功してから旧ファイルを消す
        # （失敗時に今の背景を失わないため）。
        for old in own:
            old_id = old.get("id")
            old_ext = old.get("ext")
            if isinstance(old_id, str) and _BG_ID_RE.match(old_id):
                if isinstance(old_ext, str) and old_ext.isalnum():
                    storage.delete(f"{_BG_DIR}/{old_id}.{old_ext}")
                storage.delete(f"{_BG_DIR}/{old_id}.json")
        return bg_id, None

    bg_id, error = await asyncio.to_thread(_store)
    if error == "full":
        return JSONResponse(
            {"detail": "保存容量の上限に達しています"}, status_code=507
        )
    if bg_id is None:
        return JSONResponse(
            {"detail": "保存先（NAS）へ書き込めませんでした"}, status_code=503
        )

    response = JSONResponse(
        {"ok": True, "url": f"/api/storage/background/{bg_id}", "size": len(data)}
    )
    if new_cookie:
        response.set_cookie(
            _BG_IDENTITY_COOKIE,
            new_cookie,
            httponly=True,
            samesite="lax",
            max_age=86400 * 365,
            secure=request.url.scheme == "https",
        )
    return response


@router.get("/api/storage/background/{bg_id}")
async def serve_background(request: Request, bg_id: str):
    storage = get_storage()
    if not storage.enabled or not _BG_ID_RE.match(bg_id):
        return JSONResponse({"detail": "見つかりません"}, status_code=404)

    def _load():
        raw = storage.read_bytes(f"{_BG_DIR}/{bg_id}.json", max_bytes=64 * 1024)
        if raw is None:
            return None, None
        try:
            meta = json.loads(raw.decode("utf-8"))
        except Exception:
            return None, None
        ext = meta.get("ext") if isinstance(meta, dict) else None
        content_type = meta.get("content_type") if isinstance(meta, dict) else None
        if not (isinstance(ext, str) and ext.isalnum()):
            return None, None
        if content_type not in (
            "image/jpeg",
            "image/png",
            "image/gif",
            "image/webp",
        ):
            return None, None
        data = storage.read_bytes(
            f"{_BG_DIR}/{bg_id}.{ext}",
            max_bytes=storage.config.upload_max_bytes,
        )
        return data, content_type

    data, content_type = await asyncio.to_thread(_load)
    if data is None:
        return JSONResponse({"detail": "見つかりません"}, status_code=404)

    etag = '"' + hashlib.sha256(data).hexdigest()[:32] + '"'
    headers = {
        # URL はアップロードごとに変わるため長期キャッシュでよい。
        # Render 玄関プロキシ経由でも帯域消費は初回だけになる。
        "Cache-Control": "private, max-age=31536000, immutable",
        "ETag": etag,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
    }
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=data, media_type=content_type, headers=headers)


@router.post("/api/owner/storage/backup")
async def owner_run_backup(request: Request):
    """owner が手動で今すぐ KV バックアップを取る（Pi 移行直後の確認用）。"""
    if not await is_owner(request):
        return JSONResponse({"detail": "owner専用です"}, status_code=403)
    storage = get_storage()
    if not storage.enabled:
        return JSONResponse(
            {"detail": "NAS保存はまだ有効化されていません"}, status_code=503
        )
    result = await storage_backup.run_backup(
        storage, owner_token=request.cookies.get(OWNER_COOKIE_NAME)
    )
    if not result.get("ok"):
        return JSONResponse(
            {"detail": "バックアップに失敗しました", "error": result.get("error")},
            status_code=502,
        )
    return result
