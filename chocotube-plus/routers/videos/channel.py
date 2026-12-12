import asyncio
import re
from urllib.parse import quote

import httpx
from fastapi import APIRouter
from fastapi.responses import JSONResponse

from core import get_client, get_instances

router = APIRouter()

# ── Channel home ──────────────────────────────────────────────────────────────

_CHANNEL_HOME_BASE = "https://choco-youtube-js.onrender.com"


@router.get("/api/channel-home/{channel_id}")
async def api_channel_home(channel_id: str):
    # チャンネルIDは UC... 形式（ハンドル解決後のIDも同形式）。
    # そのまま埋め込むと ../ 等で意図しない上流パスを叩けるため検証する。
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", channel_id or ""):
        return JSONResponse({"error": "invalid channel id"}, status_code=400)
    try:
        client = await get_client()
        resp = await client.get(f"{_CHANNEL_HOME_BASE}/channel/{quote(channel_id, safe='')}", timeout=15)
        resp.raise_for_status()
        # v1.46 帯域改善：チャンネルのトップ内容は誰が見ても同じなので、
        # ブラウザに短時間キャッシュさせて再送を減らす（検索系と同じ方針）。
        return JSONResponse(resp.json(), headers={"Cache-Control": "public, max-age=120, s-maxage=600"})
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)


# ── Instances list ────────────────────────────────────────────────────────────

@router.get("/api/instances")
async def api_instances():
    categories = [
        "video", "search", "trending", "trending_music", "trending_gaming",
        "trending_news", "trending_movies", "channel", "channel_videos",
        "channel_shorts", "channel_streams", "channel_latest", "channel_playlists",
        "channel_comments", "channel_search", "playlist", "mix", "hashtag",
        "comments", "transcripts", "captions", "annotations", "clip",
        "resolveurl", "popular", "stats", "search_suggestions", "search_filters",
    ]
    results = await asyncio.gather(
        *[get_instances(cat) for cat in categories],
        return_exceptions=True,
    )
    all_instances = {
        cat: result
        for cat, result in zip(categories, results)
        if not isinstance(result, Exception)
    }
    return JSONResponse({"all": all_instances})
