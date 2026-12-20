import asyncio
import os
import re
import time
from datetime import datetime, timezone

import httpx
from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from core import get_client, get_site_settings
from routers.aux_offload import fetch_aux

router = APIRouter()

# v1.46 帯域改善：検索系の応答は誰が見ても同じ内容なので、ブラウザにも
# 短時間キャッシュさせる。同じ検索のやり直しやページの行き来で Render
# から再送しなくて済み、その分だけ帯域が減る。前端の fetch は通常の
# キャッシュモードなので、このヘッダーだけで効く。権限・視聴回数に
# 絡む API には付けない（そちらは main.py の NoStoreMiddleware が担当）。
_SEARCH_CACHE_HEADERS = {"Cache-Control": "public, max-age=120, s-maxage=600"}
# v1.86: 結果0件は一時的な取得失敗の可能性もあるため、共有キャッシュに
# 残さない（ブラウザだけ30秒）。続きトークンも返さず、空のまま
# 次ページを辿り続けるのを止める（YJ経路の既存修正に揃えた）。
_EMPTY_SEARCH_HEADERS = {"Cache-Control": "private, max-age=30"}
# 全体デッドライン（秒）。フロントの検索打ち切り12秒に収める。
# 従来は selfsearch が Worker15→Vercel15→GAS10 の直列で最大40秒、
# サーバーが成功してもフロントは既に次の経路へ進んでいた。
_SELFSEARCH_BUDGET = 8.0
_YJ_BUDGET = 12.0
_SUGGEST_BUDGET = 2.5


def _remain_timeout(deadline: float, cap: float) -> float | None:
    remain = deadline - time.monotonic()
    if remain <= 0.2:
        return None
    return min(cap, remain)


def _stale_search_response(data: dict) -> JSONResponse:
    # stale-if-error：全経路失敗時に少し古い結果を返す。共有
    # キャッシュには残さず、ブラウザだけ30秒。
    return JSONResponse({**data, "_stale": True},
                        headers=_EMPTY_SEARCH_HEADERS)


def _search_response(data: dict) -> JSONResponse:
    if not data.get("results"):
        data = {**data, "nextpage": None}
        return JSONResponse(data, headers=_EMPTY_SEARCH_HEADERS)
    return JSONResponse(data, headers=_SEARCH_CACHE_HEADERS)


def _suggestions_response(data: dict) -> JSONResponse:
    # v1.87: 候補は results/nextpage を持たないため _search_response を
    # 使うと「0件」扱いで nextpage:null が混ざり共有キャッシュも外れる。
    # 候補専用に分け、空のときだけ共有キャッシュに残さない。
    if not data.get("suggestions"):
        return JSONResponse(data, headers=_EMPTY_SEARCH_HEADERS)
    return JSONResponse(data, headers=_SEARCH_CACHE_HEADERS)


# v1.4 (#5): 検索バックエンドの有効・無効を前端へ知らせる軽量エンドポイント。
# ytapi / Worker API は環境変数がないと毎回 503 を返すだけなので、
# 前端はこれを1回だけ確認し、未設定のものは最初から試さない。
# 外部への問い合わせは一切しない。
# v1.27: 検索で使う API の優先順位（owner が site_config で決める）も返す。
# v1.46 経路再設計：Piped を削除し、バックエンドは self / worker の2つに
# なった。既定は ["self", "worker"]（自作API → ねむのWorker）。
@router.get("/api/search-config")
async def api_search_config():
    priority = ["self", "worker"]
    try:
        settings = await get_site_settings()
        prio = settings.get("search_priority")
        if (
            isinstance(prio, list)
            and len(prio) == 2
            and len(set(prio)) == 2
            and all(name in ("self", "worker") for name in prio)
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


# ── Search suggestions ─────────────────────────────────────────────

_SUGGEST_CACHE: dict = {}
# v1.47: ブラウザ側の max-age=120（_SEARCH_CACHE_HEADERS）と揃え、他ユーザー・
# 他セッションからの同一プレフィックスでも Google Suggest を叩き直さない
# ようにする。候補は数分単位では変わらないため鮮度の問題はない。
_SUGGEST_TTL = 120
_SUGGEST_MAX = 200


# ── YouTube Data API v3 search ────────────────────────────────────────────────
# Enabled only when the YOUTUBE_API_KEY env var is set. Quota strategy:
# search.list costs 100 units, videos.list costs 1 unit, and identical
# queries are cached for 3 hours, so the free 10,000 units/day is ample
# for personal use. Any failure (including quota) returns an error so the
# frontend falls back to Invidious as before.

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


def _safe_int(value) -> int:
    try:
        return int(float(value or 0))
    except (TypeError, ValueError):
        return 0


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
        return _search_response(cached["data"])
    deadline = time.monotonic() + 10.0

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
            f"{_YTAPI_BASE}/search", params=params,
            timeout=httpx.Timeout(_remain_timeout(deadline, 7.0) or 0.1),
        )
        if not resp.is_success:
            return JSONResponse(
                {"error": f"ytapi search HTTP {resp.status_code}"}, status_code=502
            )
        raw = resp.json()
        if not isinstance(raw, dict):
            return JSONResponse({"error": "ytapi search invalid response"}, status_code=502)
        items = raw.get("items", [])
        if not isinstance(items, list):
            items = []
        items = [it for it in items if isinstance(it, dict)]
        video_ids = [
            it["id"]["videoId"]
            for it in items
            if isinstance(it.get("id"), dict) and it["id"].get("videoId")
        ]
        details: dict = {}
        if video_ids:
            _t2 = _remain_timeout(deadline, 5.0)
            resp2 = None
            if _t2 is not None:
                resp2 = await client.get(
                    f"{_YTAPI_BASE}/videos",
                    params={
                        "part": "contentDetails,statistics",
                        "id": ",".join(video_ids),
                        "key": api_key,
                    },
                    timeout=httpx.Timeout(_t2),
                )
            if resp2 is not None and resp2.is_success:
                _raw2 = resp2.json()
                for v in (_raw2.get("items", []) if isinstance(_raw2, dict) else []):
                    if isinstance(v, dict):
                        details[v.get("id", "")] = v
        results = []
        for it in items:
            vid = (it.get("id") or {}).get("videoId") if isinstance(it.get("id"), dict) else None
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
                    "viewCount": _safe_int(
                        (det.get("statistics", {}) or {}).get("viewCount", 0)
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
        return _search_response(data)
    except Exception as e:
        if cached and cached["data"].get("results"):
            return _stale_search_response(cached["data"])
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
    if not isinstance(item, dict):
        return None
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
        return _search_response(cached["data"])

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
        if not isinstance(raw, dict):
            return JSONResponse({"error": "worker search invalid response"}, status_code=502)
        items = raw.get("results", [])
        if not isinstance(items, list):
            items = []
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
        return _search_response(data)
    except Exception as e:
        if cached and cached["data"].get("results"):
            return _stale_search_response(cached["data"])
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
    if not isinstance(item, dict):
        return None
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
    elif t == "playlist":
        # Worker 側が playlistRenderer を返すようになったとき／別形状の
        # 自作APIが返したときに落とさない（以前はここで捨てていた）。
        playlist_id = item.get("playlistId", "") or ""
        if not playlist_id:
            return None
        return {
            "type": "playlist",
            "playlistId": playlist_id,
            "title": item.get("title", ""),
            "author": item.get("author", "") or "",
            "authorId": item.get("authorId", "") or "",
            "videoCount": item.get("videoCount"),
            "playlistThumbnail": item.get("playlistThumbnail", "") or "",
            "videoThumbnails": item.get("videoThumbnails") or [],
            "_source": "self",
        }
    return None


_SELFSEARCH_INFLIGHT: dict = {}


async def _self_search_fetch(q, nextpage, sort_v, date_v, duration_v,
                             type_v, has_filter, deadline) -> dict | None:
    """Worker → Vercel → GAS の直列フェイルオーバー（全体予算内）。

    配分：本命 Worker に最大6秒、残りを Vercel／GAS で使う。
    従来は 15+15+10=40秒でフロント12秒打ち切りを大きく超えていた。"""
    client = await get_client()

    async def _try(url, params, cap):
        timeout = _remain_timeout(deadline, cap)
        if timeout is None:
            return None
        try:
            resp = await client.get(url, params=params,
                                    timeout=httpx.Timeout(timeout))
            if resp.is_success:
                data = resp.json()
                if isinstance(data, dict) and not data.get("error"):
                    return data
        except Exception:
            pass
        return None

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
    # 1. 自前 Worker（Cloudflare）へ聞く。絞り込み付きで送る。
    # 1.5. Vercel 予備ルート（設定済みのときだけ）は、Workerが
    # 1.5秒返らなければ並行開始するヘッジにする。直列だとWorkerの
    # 遅い失敗（最大6秒）を毎回踏んでから予備へ進んでいた。
    # Vercel は Cloudflare と同じ /api/yt/search 形を返す（vercel-edge/ 参照）。
    vercel_base = os.environ.get("VERCEL_API_BASE_URL", "").strip().rstrip("/")
    if not vercel_base:
        raw = await _try(f"{_self_worker_base_url()}/api/yt/search", params, 6.0)
    else:
        worker_task = asyncio.ensure_future(
            _try(f"{_self_worker_base_url()}/api/yt/search", params, 6.0))
        done, _pending = await asyncio.wait({worker_task}, timeout=1.5)
        if worker_task in done:
            raw = worker_task.result()
            if raw is None:
                raw = await _try(f"{vercel_base}/api/yt/search", params,
                                 _SELFSEARCH_BUDGET)
        else:
            vercel_task = asyncio.ensure_future(
                _try(f"{vercel_base}/api/yt/search", params,
                     _SELFSEARCH_BUDGET))
            raw = None
            pending = {worker_task, vercel_task}
            while pending and raw is None:
                done, pending = await asyncio.wait(
                    pending, return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    if task.result() is not None:
                        raw = task.result()
            for task in pending:
                task.cancel()
    # 2. Worker が死んだときは GAS 中継（設定済みのときだけ）。
    # GAS は sp 非対応のため、絞り込み付きのときは使わない。
    if raw is None and not has_filter:
        gas_url = os.environ.get("GAS_INNERTUBE_URL", "").strip().rstrip("/")
        if gas_url:
            gas_params = {"search": q}
            if nextpage:
                gas_params["continuation"] = nextpage
            raw = await _try(gas_url, gas_params, _SELFSEARCH_BUDGET)
    if raw is None:
        return None
    items = raw.get("results", [])
    if not isinstance(items, list):
        items = []
    results = [r for item in items if (r := _normalize_self_item(item)) is not None]
    return {
        "results": results,
        "nextpage": raw.get("nextpage") if results else None,
        "_source": "self",
    }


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
        return _search_response(cached["data"])

    deadline = time.monotonic() + _SELFSEARCH_BUDGET
    # single-flight：同一クエリの同時検索は1本に合流させる
    # （Worker のレート制限を Render 出口IP共有で消費し合わないため）。
    inflight = _SELFSEARCH_INFLIGHT.get(cache_key)
    if inflight is not None:
        try:
            data = await asyncio.wait_for(
                asyncio.shield(inflight),
                timeout=max(0.1, deadline - time.monotonic()))
        except Exception:
            data = None
        if data is not None:
            return _search_response(data)
        if cached and cached["data"].get("results"):
            return _stale_search_response(cached["data"])
        return JSONResponse({"error": "self search unavailable"}, status_code=502)

    loop = asyncio.get_event_loop()
    fut: asyncio.Future = loop.create_future()
    _SELFSEARCH_INFLIGHT[cache_key] = fut
    try:
        data = await _self_search_fetch(
            q, nextpage, sort_v, date_v, duration_v, type_v,
            has_filter, deadline)
        if not fut.done():
            fut.set_result(data)
    except asyncio.CancelledError:
        if not fut.done():
            fut.set_result(None)
        raise
    except BaseException as exc:
        if not fut.done():
            fut.set_exception(exc)
            try:
                fut.exception()
            except BaseException:
                pass
        raise
    finally:
        if _SELFSEARCH_INFLIGHT.get(cache_key) is fut:
            _SELFSEARCH_INFLIGHT.pop(cache_key, None)

    if data is None:
        # stale-if-error：期限切れでも結果があればエラーよりまし。
        if cached and cached["data"].get("results"):
            return _stale_search_response(cached["data"])
        return JSONResponse({"error": "self search unavailable"}, status_code=502)
    if data["results"]:
        if len(_SELFSEARCH_CACHE) >= _SELFSEARCH_MAX:
            oldest = min(_SELFSEARCH_CACHE, key=lambda k: _SELFSEARCH_CACHE[k]["time"])
            _SELFSEARCH_CACHE.pop(oldest, None)
        _SELFSEARCH_CACHE[cache_key] = {"data": data, "time": time.time()}
    return _search_response(data)


# ── YouTubei.js search ────────────────────────────────────────────────────────

_YJ_INSTANCES = [
    "https://choco-yt-node-api.onrender.com",
    "https://node-yt-api-2.onrender.com",
]

_YJ_CACHE: dict = {}
_YJ_TTL = 120
_YJ_MAX = 150


def _normalize_yj_item(item: dict) -> dict | None:
    if not isinstance(item, dict):
        return None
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
        return _search_response(cached["data"])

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
    deadline = time.monotonic() + _YJ_BUDGET
    for instance in _YJ_INSTANCES:
        _timeout = _remain_timeout(deadline, _YJ_BUDGET)
        if _timeout is None:
            last_err = "budget_exceeded"
            break
        try:
            resp = await client.get(
                f"{instance}/yj/search",
                params=params,
                timeout=httpx.Timeout(_timeout),
            )
            if not resp.is_success:
                last_err = f"HTTP {resp.status_code}"
                continue
            raw = resp.json()
            if not isinstance(raw, dict):
                last_err = "invalid response"
                continue
            results_raw = raw.get("results", [])
            if not isinstance(results_raw, list):
                results_raw = []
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
                return _search_response(data)
            # 0件: 次のインスタンスを試すため return しない
            last_empty_data = data
        except Exception as e:
            last_err = str(e)
            continue
    if cached and cached["data"].get("results"):
        return _stale_search_response(cached["data"])
    if last_empty_data is not None:
        # 0件は一時的な取得失敗の可能性もあるため、共有キャッシュに
        # 10分残さない（ブラウザだけ30秒）。
        return JSONResponse(
            last_empty_data,
            headers={"Cache-Control": "private, max-age=30"})
    return JSONResponse({"error": last_err or "all instances failed"}, status_code=502)


@router.get("/api/suggestions")
async def api_suggestions(q: str = Query(...)):
    # v1.46 経路再設計：Piped を削除したため、候補は Google Suggest
    # （APIキー不要）のみから取る。失敗時は空リストを返す（前端は
    # Invidious 候補と端末の検索履歴で補う）。
    if len(q) > 200:
        return _suggestions_response({"suggestions": []})
    now = time.time()
    cached = _SUGGEST_CACHE.get(q)
    if cached and now - cached["time"] < _SUGGEST_TTL:
        return _suggestions_response(cached["data"])

    # v2.32: 別Renderアカウントの補助APIを第一候補にし、失敗・遅延時は
    # 従来の Google Suggest 直接取得へ落とす。
    aux = await fetch_aux("/internal/aux/suggestions", params={"q": q},
                          suggest=True)
    if aux is not None and isinstance(aux.get("suggestions"), list):
        items = [str(x)[:200] for x in aux["suggestions"][:20]
                 if isinstance(x, str) and x]
        result = {"suggestions": items}
        if items:
            if len(_SUGGEST_CACHE) >= _SUGGEST_MAX:
                oldest = min(_SUGGEST_CACHE,
                             key=lambda k: _SUGGEST_CACHE[k]["time"])
                _SUGGEST_CACHE.pop(oldest, None)
            _SUGGEST_CACHE[q] = {"data": result, "time": time.time()}
        return _suggestions_response(result)

    try:
        client = await get_client()
        resp = await client.get(
            "https://suggestqueries.google.com/complete/search",
            params={"client": "firefox", "ds": "yt", "q": q},
            timeout=httpx.Timeout(_SUGGEST_BUDGET),
        )
        if resp.is_success:
            raw = resp.json()
            if isinstance(raw, list) and len(raw) > 1 and isinstance(raw[1], list):
                result = {"suggestions": [str(s) for s in raw[1]]}
                # v1.87: 空の候補は一時的な失敗の可能性もあるため
                # サーバー側にも残さない（次回すぐ取り直せる）。
                if result["suggestions"]:
                    if len(_SUGGEST_CACHE) >= _SUGGEST_MAX:
                        oldest = min(_SUGGEST_CACHE, key=lambda k: _SUGGEST_CACHE[k]["time"])
                        _SUGGEST_CACHE.pop(oldest, None)
                    _SUGGEST_CACHE[q] = {"data": result, "time": time.time()}
                return _suggestions_response(result)
    except Exception:
        pass
    return _suggestions_response({"suggestions": []})
