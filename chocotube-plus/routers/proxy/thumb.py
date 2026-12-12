import base64 as _b64
import re as _re
from urllib.parse import urlparse as _up

import httpx
from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse

from core import get_client
from routers.vip import WORKER_BASE_URL

router = APIRouter()

_THUMB_ALLOWED = (
    "i.ytimg.com", "i9.ytimg.com", "yt3.ggpht.com",
    "yt3.googleusercontent.com", "lh3.googleusercontent.com",
)


@router.get("/api/thumb")
async def thumb_proxy(
    url: str = Query(...),
    w: int = Query(default=None),
    fmt: str = Query(default="img"),
):
    parsed = _up(url)
    if parsed.scheme != "https" or parsed.hostname not in _THUMB_ALLOWED:
        return JSONResponse({"error": "disallowed host"}, status_code=403)
    # 仕様 8.4: base64 形式（データ URI が要る場面）以外は Render を経由せず、
    # Worker のサムネイル配信（Cloudflare Cache）へ転送する。Render の帯域は使わない。
    if fmt != "b64":
        m = _re.search(r"i\.ytimg\.com/vi/([A-Za-z0-9_-]{11})/", url)
        if m:
            return RedirectResponse(url=f"{WORKER_BASE_URL}/api/thumb/{m.group(1)}", status_code=307)
        return RedirectResponse(url=url, status_code=307)
    try:
        client = await get_client()
        fetch_url = url
        if w and 16 <= w <= 1920:
            sep = "&" if "?" in fetch_url else "?"
            fetch_url = f"{fetch_url}{sep}w={w}"
        resp = await client.get(fetch_url, timeout=httpx.Timeout(10.0))
        if not resp.is_success:
            return JSONResponse({"error": f"upstream {resp.status_code}"}, status_code=502)
        data = resp.content
        ct = resp.headers.get("content-type", "image/jpeg").split(";")[0].strip()
        if fmt == "b64":
            encoded = _b64.b64encode(data).decode()
            data_uri = f"data:{ct};base64,{encoded}"
            # v1.46 帯域改善：b64 変換は Render が画像を取得して約1.4倍の
            # 文字列で返す重い経路。同じサムネイルの再変換が毎回 Render を
            # 通らないよう、ブラウザに1日キャッシュさせる（従来はヘッダー
            # なしで再利用が効かなかった）。
            return JSONResponse({"src": data_uri}, headers={"Cache-Control": "public, max-age=86400"})
        return StreamingResponse(
            iter([data]),
            media_type=ct,
            headers={"Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*"},
        )
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)
