import asyncio
import base64 as _b64
import hashlib
import json
import re as _re
import time
from urllib.parse import urlparse as _up

import httpx
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response

from core import get_client
from nas_storage import get_storage
from routers.vip import WORKER_BASE_URL

router = APIRouter()

_THUMB_ALLOWED = (
    "i.ytimg.com", "i9.ytimg.com", "yt3.ggpht.com",
    "yt3.googleusercontent.com", "lh3.googleusercontent.com",
)

# ── NAS サムネイルキャッシュ（v1.62、休眠設計）──────────────────────────
# STORAGE_DIR 未設定時は以下の処理は一切走らず、従来挙動と完全に同一。
#
# 帯域設計: 将来の構成では Render 玄関プロキシ経由で学校へ届くため、
# サムネイル本体をアプリから返すと Render 帯域（月5GB）を消費する。
# 1枚10〜30KB × 一覧表示で数十枚 = 1画面で約1MB級になり、5GBを
# 数千画面で食い尽くす。そこで既定では配信は現行の Worker 307
# リダイレクト（Render帯域ゼロ）を維持し、NAS にはキャッシュ実体を
# 温める（STORAGE_THUMB_WARM、既定ON）だけにする。base64 形式は
# もともとアプリ経由で返す経路なので NAS キャッシュで再取得を省く。
# アプリから直接配信したい場合のみ STORAGE_THUMB_SERVE=1 で明示的に
# 有効化する（その場合は長期キャッシュ＋ETagで再訪時の消費を抑える）。
_THUMB_CACHE_DIR = "cache/thumbs"
_THUMB_CACHE_TTL_SECONDS = 7 * 86400
_THUMB_MAX_BYTES = 2 * 1024 * 1024
_warming: set = set()
_warm_semaphore = asyncio.Semaphore(4)
_store_counter = 0


def _thumb_cache_rel(key_material: str) -> str:
    digest = hashlib.sha256(key_material.encode()).hexdigest()
    return f"{_THUMB_CACHE_DIR}/{digest}.img"


def _read_cached_thumb(storage, rel: str):
    """(bytes, content_type) or None。期限切れ・壊れたメタはミス扱い。"""
    meta_rel = rel[: -len(".img")] + ".json"
    raw_meta = storage.read_bytes(meta_rel, max_bytes=64 * 1024)
    if raw_meta is None:
        return None
    try:
        meta = json.loads(raw_meta.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(meta, dict):
        return None
    created_at = meta.get("created_at")
    if not isinstance(created_at, (int, float)):
        return None
    if time.time() - created_at > _THUMB_CACHE_TTL_SECONDS:
        return None
    content_type = meta.get("content_type")
    if not (isinstance(content_type, str) and content_type.startswith("image/")):
        return None
    data = storage.read_bytes(rel, max_bytes=_THUMB_MAX_BYTES)
    if not data:
        return None
    return data, content_type


def _store_thumb(storage, rel: str, data: bytes, content_type: str) -> None:
    global _store_counter
    if not data or len(data) > _THUMB_MAX_BYTES:
        return
    if not storage.write_bytes(rel, data):
        return
    meta = {"content_type": content_type, "created_at": int(time.time())}
    storage.write_bytes(
        rel[: -len(".img")] + ".json",
        json.dumps(meta).encode("utf-8"),
    )
    _store_counter += 1
    if _store_counter % 50 == 0:
        # 毎回走査すると SMB 上で重いため、50件ごとに上限掃除する。
        storage.prune_cache()


async def _fetch_thumb_bytes(fetch_url: str):
    """(bytes, content_type) or None。失敗しても例外を投げない。"""
    try:
        client = await get_client()
        resp = await client.get(fetch_url, timeout=httpx.Timeout(10.0))
        if not resp.is_success:
            return None
        data = resp.content
        if not data or len(data) > _THUMB_MAX_BYTES:
            return None
        ct = resp.headers.get("content-type", "image/jpeg").split(";")[0].strip()
        if not ct.startswith("image/"):
            return None
        return data, ct
    except Exception:
        return None


async def _warm_thumb_cache(storage, rel: str, fetch_url: str) -> None:
    try:
        async with _warm_semaphore:
            cached = await asyncio.to_thread(_read_cached_thumb, storage, rel)
            if cached is not None:
                return
            fetched = await _fetch_thumb_bytes(fetch_url)
            if fetched is None:
                return
            data, ct = fetched
            await asyncio.to_thread(_store_thumb, storage, rel, data, ct)
    except Exception:
        pass
    finally:
        _warming.discard(rel)


def _schedule_warm(storage, rel: str, fetch_url: str) -> None:
    if rel in _warming:
        return
    _warming.add(rel)
    try:
        asyncio.get_running_loop().create_task(
            _warm_thumb_cache(storage, rel, fetch_url)
        )
    except RuntimeError:
        _warming.discard(rel)


@router.get("/api/thumb")
async def thumb_proxy(
    request: Request,
    url: str = Query(...),
    w: int = Query(default=None),
    fmt: str = Query(default="img"),
):
    parsed = _up(url)
    if parsed.scheme != "https" or parsed.hostname not in _THUMB_ALLOWED:
        return JSONResponse({"error": "disallowed host"}, status_code=403)

    storage = get_storage()
    m = _re.search(r"i\.ytimg\.com/vi/([A-Za-z0-9_-]{11})/", url)
    worker_thumb_url = (
        f"{WORKER_BASE_URL}/api/thumb/{m.group(1)}" if m else None
    )

    # 仕様 8.4: base64 形式（データ URI が要る場面）以外は Render を経由せず、
    # Worker のサムネイル配信（Cloudflare Cache）へ転送する。Render の帯域は使わない。
    if fmt != "b64":
        redirect_url = worker_thumb_url or url
        if storage.enabled and storage.config.thumb_serve:
            # 明示有効化時のみ NAS から配信する。失敗したら従来のリダイレクトへ。
            rel = _thumb_cache_rel(worker_thumb_url or url)
            cached = await asyncio.to_thread(_read_cached_thumb, storage, rel)
            if cached is None:
                fetched = await _fetch_thumb_bytes(redirect_url)
                if fetched is not None:
                    data, ct = fetched
                    await asyncio.to_thread(_store_thumb, storage, rel, data, ct)
                    cached = (data, ct)
            if cached is not None:
                data, ct = cached
                etag = '"' + hashlib.sha256(data).hexdigest()[:32] + '"'
                headers = {
                    "Cache-Control": "public, max-age=86400",
                    "ETag": etag,
                    "Access-Control-Allow-Origin": "*",
                    "X-Content-Type-Options": "nosniff",
                }
                if request.headers.get("if-none-match") == etag:
                    return Response(status_code=304, headers=headers)
                return Response(content=data, media_type=ct, headers=headers)
            return RedirectResponse(url=redirect_url, status_code=307)
        if storage.enabled and storage.config.thumb_warm:
            # 配信は Worker のまま、NAS のキャッシュ実体だけ裏で温める。
            rel = _thumb_cache_rel(worker_thumb_url or url)
            _schedule_warm(storage, rel, redirect_url)
        return RedirectResponse(url=redirect_url, status_code=307)

    fetch_url = url
    if w and 16 <= w <= 1920:
        sep = "&" if "?" in fetch_url else "?"
        fetch_url = f"{fetch_url}{sep}w={w}"

    rel = None
    if storage.enabled:
        rel = _thumb_cache_rel(fetch_url)
        cached = await asyncio.to_thread(_read_cached_thumb, storage, rel)
        if cached is not None:
            data, ct = cached
            encoded = _b64.b64encode(data).decode()
            return JSONResponse(
                {"src": f"data:{ct};base64,{encoded}"},
                headers={"Cache-Control": "public, max-age=86400"},
            )

    try:
        client = await get_client()
        resp = await client.get(fetch_url, timeout=httpx.Timeout(10.0))
        if not resp.is_success:
            return JSONResponse({"error": f"upstream {resp.status_code}"}, status_code=502)
        data = resp.content
        ct = resp.headers.get("content-type", "image/jpeg").split(";")[0].strip().lower()
        # v1.90: 上流が200でも非画像（HTMLエラー等）や空ボディを返すことが
        # ある。そのまま data URI 化して1日 public キャッシュすると壊れた
        # サムネイルが全員に残るため、_fetch_thumb_bytes と同じく画像で
        # 中身があるときだけ成功にする。失敗はキャッシュさせない。
        if not data or not ct.startswith("image/"):
            return JSONResponse(
                {"error": "upstream not image"}, status_code=502,
                headers={"Cache-Control": "no-store"},
            )
        if rel is not None:
            await asyncio.to_thread(_store_thumb, storage, rel, data, ct)
        encoded = _b64.b64encode(data).decode()
        data_uri = f"data:{ct};base64,{encoded}"
        # v1.46 帯域改善：b64 変換は Render が画像を取得して約1.4倍の
        # 文字列で返す重い経路。同じサムネイルの再変換が毎回 Render を
        # 通らないよう、ブラウザに1日キャッシュさせる（従来はヘッダー
        # なしで再利用が効かなかった）。
        return JSONResponse({"src": data_uri}, headers={"Cache-Control": "public, max-age=86400"})
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)
