import asyncio
import re
from urllib.parse import quote

import httpx
from fastapi import APIRouter
from fastapi.responses import JSONResponse

from core import get_client, get_instances

router = APIRouter()

_PUBLIC_CACHE = {"Cache-Control": "public, max-age=120, s-maxage=600"}
_PRIVATE_CACHE = {"Cache-Control": "private, max-age=30"}


def _channel_home_response(data):
    # v1.88: 上流が200でも error / 空セクションを返すことがある（フロントも
    # data.error と空表示を処理している）。そのまま public, s-maxage=600 で
    # 返すと一時的な取得失敗が全員に10分間「取得できません」として残るため、
    # 中身があるときだけ共有キャッシュに乗せ、空・エラーは private 短時間にする
    # （v1.86 検索0件・v1.87 検索候補と同じ方針）。
    sections = []
    if isinstance(data, dict) and not data.get("error"):
        sections = (((data.get("current_tab") or {}).get("content") or {}).get("contents")) or []
    return JSONResponse(data, headers=_PUBLIC_CACHE if sections else _PRIVATE_CACHE)


def _instances_response(all_instances):
    # v1.88: インスタンス一覧は誰が見ても同じで変化も緩やかなので共有
    # キャッシュで帯域を減らす。ただし全カテゴリ取得失敗（空）を public で
    # 残すと復旧後も空一覧が配られ続けるため、空のときは private 短時間。
    headers = _PUBLIC_CACHE if any(all_instances.values()) else _PRIVATE_CACHE
    return JSONResponse({"all": all_instances}, headers=headers)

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
        return _channel_home_response(resp.json())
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
    return _instances_response(all_instances)
