import asyncio
import json
import time

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse
from starlette.responses import RedirectResponse

import core
from core import templates
from routers.links_data import CATEGORIES, DISTRIBUTION_LINKS, LINKS_CHECKED_DATE
from routers.videos.watch import _EDU_PARAMS_CACHE

HARDCODED_PASSWORD = "kouyou"
AUTH_COOKIE_NAME = "choco_auth"
AUTH_COOKIE_VALUE = "choco_session_ok"
WELCOME_COOKIE_NAME = "choco_welcome_seen"
CURRENT_VERSION = "1.42"

router = APIRouter()

ACCESS_COUNTER_URL = "https://choco-access-counter.onrender.com/api/count"


async def _fetch_access_count() -> int:
    try:
        resp = await core.http_client.get(
            ACCESS_COUNTER_URL,
            timeout=4.0,
            headers={
                "Cache-Control": "no-store, no-cache",
                "Pragma": "no-cache",
            },
            extensions={"cache_disabled": True},
        )
        if resp.status_code == 200:
            return resp.json().get("count", 0)
    except Exception:
        pass
    return 0


@router.get("/")
async def index_page(request: Request):
    self_url = str(request.base_url).rstrip("/")
    if not core._keepalive_self_url:
        core._keepalive_self_url = self_url
    asyncio.create_task(core._ping_keepalive(self_url))
    access_count = await _fetch_access_count()
    return templates.TemplateResponse(request, "index.html", {"access_count": access_count})


@router.get("/trending")
async def trending_page(request: Request):
    return templates.TemplateResponse(request, "trending.html", {"active": "trending"})


@router.get("/dl")
async def dl_page(request: Request):
    return templates.TemplateResponse(request, "dl.html", {"active": "dl"})


@router.get("/watch")
async def watch_page(request: Request):
    return templates.TemplateResponse(request, "watch.html")


@router.get("/shorts/{video_id}")
async def shorts_page(request: Request, video_id: str):
    cached = _EDU_PARAMS_CACHE.get("data")
    edu_params_json = json.dumps(cached["json"] if cached else [])
    return templates.TemplateResponse(request, "shorts.html", {"edu_params_json": edu_params_json})


@router.get("/search")
async def search_page(request: Request):
    return templates.TemplateResponse(request, "search.html")


@router.get("/channel")
async def channel_page(request: Request):
    return templates.TemplateResponse(request, "channel.html")


@router.get("/playlist")
async def playlist_page(request: Request):
    return templates.TemplateResponse(request, "playlist.html")


@router.get("/hashtag")
async def hashtag_page(request: Request):
    return templates.TemplateResponse(request, "hashtag.html")


@router.get("/mix")
async def mix_page(request: Request):
    return templates.TemplateResponse(request, "mix.html")


@router.get("/library")
async def library_page(request: Request):
    return templates.TemplateResponse(request, "library.html", {"active": "library"})


@router.get("/settings")
async def settings_page(request: Request):
    return templates.TemplateResponse(request, "settings.html", {"active": "settings"})


@router.get("/links")
async def links_page(request: Request):
    link_groups = [
        {
            "id": cat["id"],
            "label": cat["label"],
            "links": [link for link in DISTRIBUTION_LINKS if link["category"] == cat["id"]],
        }
        for cat in CATEGORIES
    ]
    return templates.TemplateResponse(
        request,
        "links.html",
        {
            "active": "links",
            "link_groups": link_groups,
            "links_checked_date": LINKS_CHECKED_DATE,
        },
    )


_LINKS_STATUS_CACHE = {"time": 0.0, "data": None}
_LINKS_STATUS_TTL = 6 * 3600


async def _check_one_link(client, url: str) -> dict:
    try:
        async with client.stream("GET", url, timeout=8.0) as resp:
            return {"alive": resp.status_code < 400, "status": resp.status_code}
    except Exception:
        return {"alive": False, "status": None}


@router.get("/api/links-status")
async def links_status():
    now = time.time()
    cached = _LINKS_STATUS_CACHE["data"]
    if cached is not None and now - _LINKS_STATUS_CACHE["time"] < _LINKS_STATUS_TTL:
        return cached
    client = core.http_client
    urls = [link["url"] for link in DISTRIBUTION_LINKS]
    results = await asyncio.gather(*[_check_one_link(client, url) for url in urls])
    data = {url: result for url, result in zip(urls, results)}
    _LINKS_STATUS_CACHE["data"] = data
    _LINKS_STATUS_CACHE["time"] = now
    return data


@router.get("/about")
async def about_page(request: Request):
    is_first_visit = not request.cookies.get(WELCOME_COOKIE_NAME)
    resp = templates.TemplateResponse(
        request, "about.html",
        {"active": "about", "current_version": CURRENT_VERSION, "is_first_visit": is_first_visit},
    )
    resp.set_cookie(WELCOME_COOKIE_NAME, "1", httponly=True, samesite="lax", max_age=86400 * 365)
    return resp


@router.get("/contact")
async def contact_page(request: Request):
    return templates.TemplateResponse(request, "contact.html", {"active": "contact"})


@router.get("/login")
async def login_page(request: Request):
    return templates.TemplateResponse(request, "login.html")


@router.get("/forgot")
async def forgot_page(request: Request):
    return templates.TemplateResponse(request, "forgot.html")


@router.post("/api/quiz-login")
async def api_quiz_login(request: Request):
    try:
        data = await request.json()
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)

    score = data.get("score", 0)
    total = data.get("total", 5)

    if score < 3:
        return JSONResponse({"ok": False, "message": "正解数が足りません"}, status_code=401)

    seen_welcome = request.cookies.get(WELCOME_COOKIE_NAME)
    redirect_url = "/" if seen_welcome else "/about"
    response = JSONResponse({"ok": True, "redirect": redirect_url})
    response.set_cookie(
        AUTH_COOKIE_NAME,
        AUTH_COOKIE_VALUE,
        httponly=True,
        samesite="lax",
        max_age=86400 * 30,
    )
    return response


@router.post("/api/login")
async def api_login(request: Request):
    try:
        data = await request.json()
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)

    password = (data.get("password") or "").strip()

    if password != HARDCODED_PASSWORD:
        return JSONResponse({"ok": False, "message": "パスワードが正しくありません"}, status_code=401)

    seen_welcome = request.cookies.get(WELCOME_COOKIE_NAME)
    redirect_url = "/" if seen_welcome else "/about"
    response = JSONResponse({"ok": True, "redirect": redirect_url})
    response.set_cookie(
        AUTH_COOKIE_NAME,
        AUTH_COOKIE_VALUE,
        httponly=True,
        samesite="lax",
        max_age=86400 * 30,
    )
    return response


@router.get("/logout")
async def logout():
    response = RedirectResponse(url="/login")
    response.delete_cookie(AUTH_COOKIE_NAME)
    return response


@router.get("/chat")
async def chat_page():
    return FileResponse("templates/chat-page.html")


@router.get("/chat-raw")
async def chat_raw():
    return FileResponse("templates/chat-test.html")
