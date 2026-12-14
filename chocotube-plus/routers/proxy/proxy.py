import asyncio
from urllib.parse import urlencode

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

import core
from core import (
    CHANNEL_VIDEO_CATEGORIES, _CH_TAB_RE,
    _apply_enrichment, _innertube_cont_get, _innertube_cont_set,
    _innertube_to_invidious, fetch_innertube_continuation,
    fetch_innertube_videos, get_instances, get_video_back_instances,
    map_path, proxy_parallel,
)
from routers.vip import _tier_of, is_vip

router = APIRouter()


async def _limit_video_data(request: Request, data, delay: bool = False):
    """動画データ（formatStreams / adaptiveFormats 持ち）にレベル制限を
    適用する。v1.57: プロキシ経由の動画データだけ制限が掛かっておらず、
    一般でも上限超えの画質・音質が取得できていた漏れを塞ぐ。"""
    if not isinstance(data, dict):
        return data
    if "formatStreams" not in data and "adaptiveFormats" not in data:
        return data
    from routers.videos.watch import _free_stream_delay, _limit_formats_for_role

    tier = await _tier_of(request)
    if delay:
        await _free_stream_delay(tier)
    return _limit_formats_for_role(data, tier, emergency=await core.is_emergency())


@router.get("/proxy/main/{path:path}")
async def proxy_main(path: str, request: Request):
    qs = request.url.query
    app_path = "/" + path + ("?" + qs if qs else "")
    category, invidious_path = map_path(app_path)

    ch_match = _CH_TAB_RE.match(app_path) if category in CHANNEL_VIDEO_CATEGORIES else None
    channel_id = ch_match.group(1) if ch_match else None
    tab = ch_match.group(2) if ch_match else None

    if ch_match:
        inv_cont_in = request.query_params.get("continuation")
        innertube_cont_key = _innertube_cont_get(channel_id, tab, inv_cont_in) if inv_cont_in else None

        invidious_task = asyncio.create_task(
            proxy_parallel(category, invidious_path, prefer_valid_videos=True, budget=15.0)
        )
        if innertube_cont_key:
            innertube_task = asyncio.create_task(fetch_innertube_continuation(innertube_cont_key))
        else:
            innertube_task = asyncio.create_task(fetch_innertube_videos(channel_id, tab))

        innertube_result = ([], None)
        try:
            innertube_result = await asyncio.wait_for(innertube_task, timeout=8.0)
        except (asyncio.TimeoutError, Exception):
            innertube_result = ([], None)

        try:
            inv_result = await invidious_task
        except Exception as e:
            inv_result = e

        innertube_items, new_innertube_cont_key = (
            innertube_result if isinstance(innertube_result, tuple) else (innertube_result, None)
        )

        if isinstance(inv_result, Exception):
            if innertube_items:
                fallback = _innertube_to_invidious(innertube_items, channel_id)
                return JSONResponse(fallback if tab == "latest" else {"videos": fallback, "continuation": None})
            return JSONResponse({"error": str(inv_result)}, status_code=502)

        if new_innertube_cont_key:
            inv_data = inv_result["data"]
            inv_cont_out = inv_data.get("continuation") if isinstance(inv_data, dict) else None
            if inv_cont_out:
                _innertube_cont_set(channel_id, tab, inv_cont_out, new_innertube_cont_key)

        data = _apply_enrichment(inv_result["data"], innertube_items, channel_id)
        return JSONResponse(data)

    try:
        result = await proxy_parallel(category, invidious_path)
        data = result["data"]
        if category == "video":
            data = await _limit_video_data(request, data)
        return JSONResponse(data)
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)


@router.get("/proxy/stream/{path:path}")
async def proxy_stream(path: str, request: Request):
    # 帯域制限モード（節約）のときは Render 経由の再生中継を VIP・owner だけに
    # 絞る。Free の人は直接のインスタンス経由（altstream）を使う。
    # 中継は動画データを Render 経由で運ぶため、帯域の一番の消費どころ。
    # v1.46: 手動モードではなく実効モード（自動帯域ガード込み）で判定する。
    if await core.get_effective_bandwidth_mode() == "limited" and not await is_vip(request):
        return JSONResponse(
            {"error": "bandwidth_limited",
             "message": "帯域制限モードのため、Render 経由の再生は VIP・owner のみです"},
            status_code=403,
        )
    try:
        params = dict(request.query_params)
        exclude_list = [s.strip() for s in params.pop("exclude", "").split(",") if s.strip()]
        qs = urlencode(params) if params else ""
        app_path = "/" + path + ("?" + qs if qs else "")
        _, invidious_path = map_path(app_path)

        try:
            vb_instances = await get_video_back_instances()
        except Exception:
            vb_instances = []
        if not vb_instances:
            vb_instances = await get_instances("video")

        result = await proxy_parallel(
            "video", invidious_path, exclude_list,
            prefer_valid_stream=True, override_instances=vb_instances,
            budget=45.0,
        )
        headers = {}
        if result.get("used_instance"):
            headers["X-Instance-Used"] = result["used_instance"]
        data = await _limit_video_data(request, result["data"], delay=True)
        return JSONResponse(data, headers=headers)
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=502)
