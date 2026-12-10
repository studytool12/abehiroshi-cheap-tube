import os
import re
import time
from datetime import datetime, timezone

import httpx
from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from core import get_client, get_site_settings

router = APIRouter()


# v1.4 (#5): 検索バックエンドの有効・無効を前端へ知らせる軽量エンドポイント。
# ytapi / Worker API は環境変数がないと毎回 503 を返すだけなので、
# 前端はこれを1回だけ確認し、未設定のものは最初から試さない。
# 外部への問い合わせは一切しない。
# v1.27: 検索で使う API の優先順位（owner が site_config で決める）も返す。
# 既定は ["self", "worker", "piped"]（自作API → ねむのWorker → Piped）。
@router.get("/api/search-config")
async def api_search_config():
    priority = ["self", "worker", "piped"]
    try:
        settings = await get_site_settings()
        prio = settings.get("search_priority")
        if (
            isinstance(prio, list)
            and len(prio) == 3
            and len(set(prio)) == 3
            and all(name in ("self", "worker", "piped") for name in prio)
        ):
            priority = list(prio)
    except Exception:
        pass
    return JSONResponse({
        "ytapi": bool(os.environ.get("YOUTUBE_API_KEY", "").strip()),
        "worker": bool(os.environ.get("WORKER_API_BASE_URL", "").strip()),
        # 自作検索は Cloudflare の Worker ルートが常に生きている（v1.16）。
        "self": True,
        "search_priority": priority,
    })


# ── Piped search / suggestions ────────────────────────────────────────────────

_PIPED_FALLBACK_INSTANCES = [
    "https://pipedapi.wireway.ch",
    "https://api.piped.private.coffee",
    "https://pipedapi.winscloud.net",
]
_PIPED_INSTANCE_CACHE: dict = {}
_PIPED_INSTANCE_TTL = 10 * 60


async def _get_piped_instances(endpoint: str) -> list[str]:
    # かつては本家リポジトリ（kuru-bana/yt-data）から稼働インスタンス一覧を
    # 取得していた。独立に伴い、内蔵のフォールバック一覧のみを使う。
    now = time.time()
    cached = _PIPED_INSTANCE_CACHE.get(endpoint)
    if cached and now - cached["time"] < _PIPED_INSTANCE_TTL:
        return cached["instances"]
    _PIPED_INSTANCE_CACHE[endpoint] = {"instances": _PIPED_FALLBACK_INSTANCES[:], "time": now}
    return _PIPED_FALLBACK_INSTANCES[:]


def _normalize_piped_item(item: dict) -> dict | None:
    t = item.get("type", "")
    url = item.get("url", "") or ""
    if t == "stream":
        video_id = ""
        if "?v=" in url:
            video_id = url.split("?v=")[-1].split("&")[0]
        elif "/watch?v=" in url:
            video_id = url.split("/watch?v=")[-1].split("&")[0]
        if not video_id:
            return None
        uploader_url = item.get("uploaderUrl", "") or ""
        author_id = uploader_url.split("/channel/")[-1].split("/")[0] if "/channel/" in uploader_url else ""
        uploaded = item.get("uploaded", 0) or 0
        thumb = item.get("thumbnail", "") or ""
        return {
            "type": "video",
            "videoId": video_id,
            "title": item.get("title", ""),
            "author": item.get("uploaderName", ""),
            "authorId": author_id,
            "authorUrl": uploader_url,
            "lengthSeconds": item.get("duration", 0) or 0,
            "viewCount": item.get("views", 0) or 0,
            "published": uploaded // 1000 if uploaded else 0,
            "videoThumbnails": [{"quality": "medium", "url": thumb}] if thumb else [],
            "description": item.get("shortDescription", "") or "",
            "_source": "piped",
        }
    elif t == "channel":
        channel_id = url.split("/channel/")[-1].split("/")[0] if "/channel/" in url else ""
        thumb = item.get("thumbnail", "") or ""
        return {
            "type": "channel",
            "authorId": channel_id,
            "author": item.get("name", "") or item.get("title", ""),
            "description": item.get("description", "") or "",
            "authorThumbnails": [{"quality": "medium", "url": thumb}] if thumb else [],
            "subCount": item.get("subscribers", 0) or 0,
            "_source": "piped",
        }
    elif t == "playlist":
        playlist_id = url.split("?list=")[-1].split("&")[0] if "?list=" in url else ""
        thumb = item.get("thumbnail", "") or ""
        return {
            "type": "playlist",
            "playlistId": playlist_id,
            "title": item.get("name", "") or item.get("title", ""),
            "author": item.get("uploaderName", "") or "",
            "videoCount": item.get("videos", 0) or 0,
            "playlistThumbnail": thumb,
            "_source": "piped",
        }
    return None


_SEARCH_CACHE: dict = {}
_SEARCH_TTL = 180
_SEARCH_MAX = 200

_SUGGEST_CACHE: dict = {}
_SUGGEST_TTL = 30
_SUGGEST_MAX = 200


@router.get("/api/piped-search")
async def api_piped_search(
    q: str = Query(...),
    filter: str = Query(default="all"),
    nextpage: str | None = Query(default=None),
):
    cache_key = f"{q}:{filter}:{nextpage or ''}"
    now = time.time()
    cached = _SEARCH_CACHE.get(cache_key)
    if cached and now - cached["time"] < _SEARCH_TTL:
        return JSONResponse(cached["data"])

    instances = await _get_piped_instances("search")
    client = await get_client()
    last_err = None
    for instance in instances:
        try:
            params: dict = {"q": q, "filter": filter}
            if nextpage:
                params["nextpage"] = nextpage
            resp = await client.get(
                f"{instance}/search",
                params=params,
                timeout=httpx.Timeout(10.0),
            )
            if not resp.is_success:
                last_err = Exception(f"HTTP {resp.status_code} from {instance}")
                continue
            raw = resp.json()
            items = raw.get("items", [])
            results = [r for item in items if (r := _normalize_piped_item(item)) is not None]
            data = {
                "results": results,
                "nextpage": raw.get("nextpage"),
                "_source": "piped",
                "_instance": instance,
            }
            if results:
                if len(_SEARCH_CACHE) >= _SEARCH_MAX:
                    oldest = min(_SEARCH_CACHE, key=lambda k: _SEARCH_CACHE[k]["time"])
                    _SEARCH_CACHE.pop(oldest, None)
                _SEARCH_CACHE[cache_key] = {"data": data, "time": time.time()}
            return JSONResponse(data)
        except Exception as e:
            last_err = e
    return JSONResponse({"error": str(last_err or "all piped instances failed")}, status_code=502)


# ── YouTube Data API v3 search ────────────────────────────────────────────────
# Enabled only when the YOUTUBE_API_KEY env var is set. Quota strategy:
# search.list costs 100 units, videos.list costs 1 unit, and identical
# queries are cached for 3 hours, so the free 10,000 units/day is ample
# for personal use. Any failure (including quota) returns an error so the
# frontend falls back to Invidious / Piped as before.

_YTAPI_CACHE: dict = {}
_YTAPI_TTL = 3 * 60 * 60
_YTAPI_MAX = 300
_YTAPI_BASE = "https://www.googleapis.com/youtube/v3"

_DURATION_RE = re.compile(r"^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$")


def _parse_duration(iso: str) -> int:
    m = _DURATION_RE.match(iso or "")
    if not m:
        return 0
    days, hours, minutes, seconds = (int(g) if g else 0 for g in m.groups())
    return days * 86400 + hours * 3600 + minutes * 60 + seconds


def _parse_published(text: str) -> int:
    try:
        dt = datetime.fromisoformat((text or "").replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp())
    except Exception:
        return 0


@router.get("/api/ytapi-search")
async def api_ytapi_search(
    q: str = Query(...),
    nextpage: str | None = Query(default=None),
):
    api_key = os.environ.get("YOUTUBE_API_KEY", "").strip()
    if not api_key:
        return JSONResponse({"error": "ytapi not configured"}, status_code=503)

    cache_key = f"ytapi:{q}:{nextpage or ''}"
    now = time.time()
    cached = _YTAPI_CACHE.get(cache_key)
    if cached and now - cached["time"] < _YTAPI_TTL:
        return JSONResponse(cached["data"])

    client = await get_client()
    try:
        params: dict = {
            "part": "snippet",
            "type": "video",
            "maxResults": 20,
            "q": q,
            "regionCode": "JP",
            "key": api_key,
        }
        if nextpage:
            params["pageToken"] = nextpage
        resp = await client.get(
            f"{_YTAPI_BASE}/search", params=params, timeout=httpx.Timeout(10.0)
        )
        if not resp.is_success:
            return JSONResponse(
                {"error": f"ytapi search HTTP {resp.status_code}"}, status_code=502
            )
        raw = resp.json()
        items = raw.get("items", [])
        video_ids = [
            it["id"]["videoId"]
            for it in items
            if it.get("id", {}).get("videoId")
        ]
        details: dict = {}
        if video_ids:
            resp2 = await client.get(
                f"{_YTAPI_BASE}/videos",
                params={
                    "part": "contentDetails,statistics",
                    "id": ",".join(video_ids),
                    "key": api_key,
                },
                timeout=httpx.Timeout(10.0),
            )
            if resp2.is_success:
                for v in resp2.json().get("items", []):
                    details[v.get("id", "")] = v
        results = []
        for it in items:
            vid = it.get("id", {}).get("videoId")
            if not vid:
                continue
            sn = it.get("snippet", {}) or {}
            det = details.get(vid, {})
            thumb = (
                (sn.get("thumbnails", {}) or {}).get("medium", {}) or {}
            ).get("url", "")
            channel_id = sn.get("channelId", "") or ""
            results.append(
                {
                    "type": "video",
                    "videoId": vid,
                    "title": sn.get("title", ""),
                    "author": sn.get("channelTitle", ""),
                    "authorId": channel_id,
                    "authorUrl": f"/channel/{channel_id}" if channel_id else "",
                    "lengthSeconds": _parse_duration(
                        (det.get("contentDetails", {}) or {}).get("duration", "")
                    ),
                    "viewCount": int(
                        (det.get("statistics", {}) or {}).get("viewCount", 0) or 0
                    ),
                    "published": _parse_published(sn.get("publishedAt", "")),
                    "videoThumbnails": (
                        [{"quality": "medium", "url": thumb}] if thumb else []
                    ),
                    "description": sn.get("description", "") or "",
                    "_source": "ytapi",
                }
            )
        data = {
            "results": results,
            "nextpage": raw.get("nextPageToken"),
            "_source": "ytapi",
        }
        if results:
            if len(_YTAPI_CACHE) >= _YTAPI_MAX:
                oldest = min(_YTAPI_CACHE, key=lambda k: _YTAPI_CACHE[k]["time"])
                _YTAPI_CACHE.pop(oldest, None)
            _YTAPI_CACHE[cache_key] = {"data": data, "time": time.time()}
        return JSONResponse(data)
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)


# ── Cloudflare Workers metadata API search ────────────────────────────────────
# Self-hosted copy of the "api.worker" Invidious-compatible metadata API
# (originally from myproxy0108-prog/YouTube-api-original; the author's own
# deployed Worker must not be used, so the base URL is injected via the
# WORKER_API_BASE_URL env var). Enabled only when that env var is set.
# The Worker returns metadata only (no streams); identical queries are
# cached for 3 hours like the YouTube Data API path above.

_WORKER_CACHE: dict = {}
_WORKER_TTL = 3 * 60 * 60
_WORKER_MAX = 300


def _worker_base_url() -> str:
    return os.environ.get("WORKER_API_BASE_URL", "").strip().rstrip("/")


def _normalize_worker_item(item: dict) -> dict | None:
    t = item.get("type", "")
    if t in ("video", "short"):
        video_id = item.get("videoId", "")
        if not video_id:
            return None
        thumb = item.get("thumbnail", "") or ""
        thumbs = item.get("videoThumbnails") or (
            [{"quality": "medium", "url": thumb}] if thumb else []
        )
        channel_id = item.get("authorId", "") or ""
        return {
            "type": "video",
            "videoId": video_id,
            "title": item.get("title", ""),
            "author": item.get("author", ""),
            "authorId": channel_id,
            "authorUrl": f"/channel/{channel_id}" if channel_id else "",
            "lengthSeconds": item.get("lengthSeconds", 0) or 0,
            "viewCount": item.get("viewCount", 0) or 0,
            "publishedText": item.get("publishedText", "") or "",
            "videoThumbnails": thumbs,
            "description": item.get("description", "") or "",
            "isShort": bool(item.get("isShort")) or t == "short",
            "_source": "worker",
        }
    elif t == "channel":
        channel_id = item.get("authorId", "") or ""
        if not channel_id:
            return None
        thumb = item.get("thumbnail", "") or ""
        return {
            "type": "channel",
            "authorId": channel_id,
            "author": item.get("author", "") or item.get("title", ""),
            "description": item.get("description", "") or "",
            "authorThumbnails": (
                [{"quality": "medium", "url": thumb}] if thumb else []
            ),
            "subCount": item.get("subCount", 0) or 0,
            "_source": "worker",
        }
    elif t == "playlist":
        playlist_id = item.get("playlistId", "")
        if not playlist_id:
            return None
        thumb = item.get("thumbnail", "") or ""
        return {
            "type": "playlist",
            "playlistId": playlist_id,
            "title": item.get("title", ""),
            "author": item.get("author", "") or "",
            "videoCount": item.get("videoCount", 0) or 0,
            "playlistThumbnail": thumb,
            "_source": "worker",
        }
    return None


@router.get("/api/worker-search")
async def api_worker_search(
    q: str = Query(...),
    nextpage: str | None = Query(default=None),
):
    base = _worker_base_url()
    if not base:
        return JSONResponse({"error": "worker api not configured"}, status_code=503)

    cache_key = f"worker:{q}:{nextpage or ''}"
    now = time.time()
    cached = _WORKER_CACHE.get(cache_key)
    if cached and now - cached["time"] < _WORKER_TTL:
        return JSONResponse(cached["data"])

    client = await get_client()
    try:
        params: dict = {"q": q, "limit": 20}
        if nextpage:
            params["continuation"] = nextpage
        resp = await client.get(
            f"{base}/api/v1/search", params=params, timeout=httpx.Timeout(10.0)
        )
        if not resp.is_success:
            return JSONResponse(
                {"error": f"worker search HTTP {resp.status_code}"}, status_code=502
            )
        raw = resp.json()
        items = raw.get("results", [])
        results = [
            r for item in items if (r := _normalize_worker_item(item)) is not None
        ]
        data = {
            "results": results,
            "nextpage": raw.get("continuation"),
            "_source": "worker",
        }
        if results:
            if len(_WORKER_CACHE) >= _WORKER_MAX:
                oldest = min(_WORKER_CACHE, key=lambda k: _WORKER_CACHE[k]["time"])
                _WORKER_CACHE.pop(oldest, None)
            _WORKER_CACHE[cache_key] = {"data": data, "time": time.time()}
        return JSONResponse(data)
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)


# ── 自作検索 API（v1.16・Cloudflare 優先） ─────────────────────────────────────
# 検索は Cloudflare の Worker（/api/yt/search）へまず聞く。Worker は
# Cloudflare から YouTube の Innertube search API へ ANDROID で直結する。
# Render から youtubei へは接続層で弾かれるため、Worker が自作検索の本命。
# Worker が死んだときは GAS 中継（GAS_INNERTUBE_URL の検索ブランチ）が
# フォールバック。どちらも無理なら 502。同一クエリは 3 時間キャッシュ。

_SELFSEARCH_CACHE: dict = {}
_SELFSEARCH_TTL = 3 * 60 * 60
_SELFSEARCH_MAX = 300


def _self_worker_base_url() -> str:
    return os.environ.get("VIP_WORKER_URL", "").strip().rstrip("/") or "https://abe.abehiroshi-cheap.workers.dev"


def _normalize_self_item(item: dict) -> dict | None:
    t = item.get("type", "")
    if t in ("video", "short"):
        video_id = item.get("videoId", "")
        if not video_id:
            return None
        channel_id = item.get("authorId", "") or ""
        return {
            "type": "video",
            "videoId": video_id,
            "title": item.get("title", ""),
            "author": item.get("author", ""),
            "authorId": channel_id,
            "authorUrl": item.get("authorUrl", "") or (f"/channel/{channel_id}" if channel_id else ""),
            "lengthSeconds": item.get("lengthSeconds", 0) or 0,
            "viewCount": item.get("viewCount", 0) or 0,
            "publishedText": item.get("publishedText", "") or "",
            "videoThumbnails": item.get("videoThumbnails") or [],
            "description": item.get("description", "") or "",
            "isShort": bool(item.get("isShort")) or t == "short",
            "_source": "self",
        }
    elif t == "channel":
        channel_id = item.get("authorId", "") or ""
        if not channel_id:
            return None
        return {
            "type": "channel",
            "authorId": channel_id,
            "author": item.get("author", "") or item.get("title", ""),
            "description": item.get("description", "") or "",
            "authorThumbnails": item.get("authorThumbnails") or [],
            "subCount": item.get("subCount", 0) or 0,
            "_source": "self",
        }
    return None


@router.get("/api/selfsearch")
async def api_self_search(
    q: str = Query(...),
    nextpage: str | None = Query(default=None),
    sort: str | None = Query(default=None),
    date: str | None = Query(default=None),
    duration: str | None = Query(default=None),
    type: str | None = Query(default=None),
):
    if not q or len(q) > 200:
        return JSONResponse({"error": "invalid query"}, status_code=400)

    # v1.56 検索絞り込み：許可値だけ Worker へ転送する（無効な値は無視）。
    # sort は date（投稿日順）/ views（再生回数順）/ rating（評価順）。
    # type の show は Worker 側に対応値がないため付けない。
    _SORTS = {"date", "views", "rating"}
    _DATES = {"hour", "today", "week", "month", "year"}
    _DURATIONS = {"short", "medium", "long"}
    _TYPES = {"video", "channel", "playlist", "movie"}
    sort_v = sort if sort in _SORTS else None
    date_v = date if date in _DATES else None
    duration_v = duration if duration in _DURATIONS else None
    type_v = type if type in _TYPES else None
    has_filter = bool(sort_v or date_v or duration_v or type_v)

    cache_key = f"self:{q}:{nextpage or ''}:{sort_v or ''}:{date_v or ''}:{duration_v or ''}:{type_v or ''}"
    now = time.time()
    cached = _SELFSEARCH_CACHE.get(cache_key)
    if cached and now - cached["time"] < _SELFSEARCH_TTL:
        return JSONResponse(cached["data"])

    client = await get_client()
    raw = None
    # 1. 自前 Worker（Cloudflare）へ聞く。絞り込み付きで送る。
    try:
        params: dict = {"q": q}
        if nextpage:
            params["nextpage"] = nextpage
        if sort_v:
            params["sort"] = sort_v
        if date_v:
            params["date"] = date_v
        if duration_v:
            params["duration"] = duration_v
        if type_v:
            params["type"] = type_v
        resp = await client.get(
            f"{_self_worker_base_url()}/api/yt/search",
            params=params, timeout=httpx.Timeout(15.0),
        )
        if resp.is_success:
            data = resp.json()
            if not data.get("error"):
                raw = data
    except Exception:
        raw = None
    # 1.5. Worker が死んだときは Vercel 予備ルート（設定済みのときだけ）。
    # Vercel は Cloudflare と同じ /api/yt/search 形を返す（vercel-edge/ 参照）。
    # 絞り込みにも対応しているため、絞り込み付きでも使える。
    # 環境変数 VERCEL_API_BASE_URL が未設定の間はこの経路は動かない。
    if raw is None:
        vercel_base = os.environ.get("VERCEL_API_BASE_URL", "").strip().rstrip("/")
        if vercel_base:
            try:
                params = {"q": q}
                if nextpage:
                    params["nextpage"] = nextpage
                if sort_v:
                    params["sort"] = sort_v
                if date_v:
                    params["date"] = date_v
                if duration_v:
                    params["duration"] = duration_v
                if type_v:
                    params["type"] = type_v
                resp = await client.get(
                    f"{vercel_base}/api/yt/search",
                    params=params, timeout=httpx.Timeout(15.0),
                )
                if resp.is_success:
                    data = resp.json()
                    if not data.get("error"):
                        raw = data
            except Exception:
                raw = None
    # 2. Worker が死んだときは GAS 中継（設定済みのときだけ）。
    # GAS は sp 非対応のため、絞り込み付きのときは使わない。
    if raw is None and not has_filter:
        gas_url = os.environ.get("GAS_INNERTUBE_URL", "").strip().rstrip("/")
        if gas_url:
            try:
                params = {"search": q}
                if nextpage:
                    params["continuation"] = nextpage
                resp = await client.get(
                    gas_url, params=params, timeout=httpx.Timeout(10.0),
                )
                if resp.is_success:
                    data = resp.json()
                    if not data.get("error"):
                        raw = data
            except Exception:
                raw = None
    if raw is None:
        return JSONResponse({"error": "self search unavailable"}, status_code=502)

    items = raw.get("results", [])
    results = [r for item in items if (r := _normalize_self_item(item)) is not None]
    data = {
        "results": results,
        "nextpage": raw.get("nextpage"),
        "_source": "self",
    }
    if results:
        if len(_SELFSEARCH_CACHE) >= _SELFSEARCH_MAX:
            oldest = min(_SELFSEARCH_CACHE, key=lambda k: _SELFSEARCH_CACHE[k]["time"])
            _SELFSEARCH_CACHE.pop(oldest, None)
        _SELFSEARCH_CACHE[cache_key] = {"data": data, "time": time.time()}
    return JSONResponse(data)


# ── YouTubei.js search ────────────────────────────────────────────────────────

_YJ_INSTANCES = [
    "https://choco-yt-node-api.onrender.com",
    "https://node-yt-api-2.onrender.com",
]

_YJ_CACHE: dict = {}
_YJ_TTL = 120
_YJ_MAX = 150


def _normalize_yj_item(item: dict) -> dict | None:
    t = item.get("type", "")
    item_id = item.get("id", "")
    if not item_id:
        return None
    thumb = item.get("thumbnail", "")
    if t in ("video", "short"):
        return {
            "type": "video",
            "videoId": item_id,
            "title": item.get("title", ""),
            "author": item.get("author", ""),
            "authorId": "",
            "lengthSeconds": item.get("duration", 0) or 0,
            "viewCount": item.get("views", 0) or 0,
            "publishedText": str(item.get("published", "") or ""),
            "videoThumbnails": [{"quality": "medium", "url": thumb}] if thumb else [],
            "isShort": t == "short",
            "_source": "youtubei",
        }
    elif t == "channel":
        return {
            "type": "channel",
            "authorId": item_id,
            "author": item.get("title", "") or item.get("author", ""),
            "description": "",
            "authorThumbnails": [{"quality": "medium", "url": thumb}] if thumb else [],
            "subCount": 0,
            "_source": "youtubei",
        }
    elif t == "playlist":
        return {
            "type": "playlist",
            "playlistId": item_id,
            "title": item.get("title", ""),
            "author": item.get("author", ""),
            "videoCount": 0,
            "playlistThumbnail": thumb,
            "_source": "youtubei",
        }
    return None


@router.get("/api/yj-search")
async def api_yj_search(
    q: str = Query(...),
    page: int = Query(default=1),
    filter: str = Query(default="all"),
):
    cache_key = f"yj:{q}:{page}:{filter}"
    now = time.time()
    cached = _YJ_CACHE.get(cache_key)
    if cached and now - cached["time"] < _YJ_TTL:
        return JSONResponse(cached["data"])

    client = await get_client()
    params: dict = {"q": q, "page": page}
    if filter and filter != "all":
        params[filter] = "true"

    # B6修正: 2件のインスタンスを順に試す（以前は1件をランダム選択し、
    # 失敗時に他方を試さず502を返していた）。
    # v1.4修正(#3): 1件目が200を返しても結果0件なら即returnせず、
    # もう一方のインスタンスを試す。両方0件の場合は最後の0件応答を
    # 200で返す（検索結果なしとして表示する）。
    last_err: str | None = None
    last_empty_data: dict | None = None
    for instance in _YJ_INSTANCES:
        try:
            resp = await client.get(
                f"{instance}/yj/search",
                params=params,
                timeout=httpx.Timeout(15.0),
            )
            if not resp.is_success:
                last_err = f"HTTP {resp.status_code}"
                continue
            raw = resp.json()
            results_raw = raw.get("results", [])
            results = [r for item in results_raw if (r := _normalize_yj_item(item)) is not None]
            data = {
                "results": results,
                "page": raw.get("page", page),
                "count": raw.get("count", len(results)),
                "_source": "youtubei",
                "_instance": instance,
            }
            if results:
                if len(_YJ_CACHE) >= _YJ_MAX:
                    oldest = min(_YJ_CACHE, key=lambda k: _YJ_CACHE[k]["time"])
                    _YJ_CACHE.pop(oldest, None)
                _YJ_CACHE[cache_key] = {"data": data, "time": time.time()}
                return JSONResponse(data)
            # 0件: 次のインスタンスを試すため return しない
            last_empty_data = data
        except Exception as e:
            last_err = str(e)
            continue
    if last_empty_data is not None:
        return JSONResponse(last_empty_data)
    return JSONResponse({"error": last_err or "all instances failed"}, status_code=502)


@router.get("/api/piped-suggestions")
async def api_piped_suggestions(q: str = Query(...)):
    now = time.time()
    cached = _SUGGEST_CACHE.get(q)
    if cached and now - cached["time"] < _SUGGEST_TTL:
        return JSONResponse(cached["data"])

    # Google Suggest (no API key required) is far more stable than the
    # public Piped instances, so try it first and keep Piped as fallback.
    try:
        client = await get_client()
        resp = await client.get(
            "https://suggestqueries.google.com/complete/search",
            params={"client": "firefox", "ds": "yt", "q": q},
            timeout=httpx.Timeout(5.0),
        )
        if resp.is_success:
            raw = resp.json()
            if isinstance(raw, list) and len(raw) > 1 and isinstance(raw[1], list):
                result = {"suggestions": [str(s) for s in raw[1]]}
                if len(_SUGGEST_CACHE) >= _SUGGEST_MAX:
                    oldest = min(_SUGGEST_CACHE, key=lambda k: _SUGGEST_CACHE[k]["time"])
                    _SUGGEST_CACHE.pop(oldest, None)
                _SUGGEST_CACHE[q] = {"data": result, "time": time.time()}
                return JSONResponse(result)
    except Exception:
        pass

    instances = await _get_piped_instances("suggestions")
    client = await get_client()
    last_err = None
    for instance in instances:
        try:
            resp = await client.get(
                f"{instance}/suggestions",
                params={"query": q},
                timeout=httpx.Timeout(6.0),
            )
            if not resp.is_success:
                last_err = Exception(f"HTTP {resp.status_code} from {instance}")
                continue
            data = resp.json()
            result = {"suggestions": data if isinstance(data, list) else []}
            if len(_SUGGEST_CACHE) >= _SUGGEST_MAX:
                oldest = min(_SUGGEST_CACHE, key=lambda k: _SUGGEST_CACHE[k]["time"])
                _SUGGEST_CACHE.pop(oldest, None)
            _SUGGEST_CACHE[q] = {"data": result, "time": time.time()}
            return JSONResponse(result)
        except Exception as e:
            last_err = e
    return JSONResponse({"suggestions": []})
