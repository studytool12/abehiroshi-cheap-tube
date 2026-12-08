import hmac
import json
import os

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse
from starlette.responses import RedirectResponse

import core
from core import templates
from routers.links_data import CATEGORIES, DISTRIBUTION_LINKS, LINKS_CHECKED_DATE
from routers.videos.watch import _EDU_PARAMS_CACHE

AUTH_COOKIE_NAME = "choco_auth"
AUTH_COOKIE_VALUE = "choco_session_ok"


def _check_password(password: str) -> bool:
    """環境変数 LOGIN_PASSWORD と比較する。未設定・空文字の場合は
    ログインを絶対に成功させない（fail closed）。"""
    expected = os.environ.get("LOGIN_PASSWORD")
    if not expected:
        return False
    return hmac.compare_digest(password, expected)
WELCOME_COOKIE_NAME = "choco_welcome_seen"
CURRENT_VERSION = "1.13"

router = APIRouter()

# 自前アクセスカウンタ（プロセス内メモリ）。
# かつては作者のカウンタサービスへ毎回 fetch していたが、独立に伴い撤去。
# 起動時 0 から開始し、ホーム表示のたびに加算する（再起動でリセット）。
_access_counter = {"count": 0}


@router.get("/")
async def index_page(request: Request):
    self_url = str(request.base_url).rstrip("/")
    if not core._keepalive_self_url:
        core._keepalive_self_url = self_url
    _access_counter["count"] += 1
    return templates.TemplateResponse(request, "index.html", {"access_count": _access_counter["count"]})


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


# 配布リンクの状態は、確認日（LINKS_CHECKED_DATE）時点の記録を静的に返す。
# かつて /api/links-status は生存側の全URL（約300件）へ実測アクセスしていたが、
# Render 無料枠の月間帯域（5GB）を圧迫するため実測を廃止した。
# このエンドポイントは外部への HTTP リクエストを一切行わない。
# 死亡枠は 2026-12-07 の方針転換で廃止されたため、掲載中の全リンクを
# 確認日時点の生存として返す（到達不可になるのは未掲載URLのみ）。
_LINKS_STATUS_STATIC = {
    link["url"]: {"alive": link["category"] != "dead", "status": None}
    for link in DISTRIBUTION_LINKS
}


@router.get("/api/links-status")
async def links_status():
    return _LINKS_STATUS_STATIC


@router.get("/about")
async def about_page(request: Request):
    is_first_visit = not request.cookies.get(WELCOME_COOKIE_NAME)
    resp = templates.TemplateResponse(
        request, "about.html",
        {"active": "about", "current_version": CURRENT_VERSION, "is_first_visit": is_first_visit},
    )
    resp.set_cookie(WELCOME_COOKIE_NAME, "1", httponly=True, samesite="lax", max_age=86400 * 365, secure=request.url.scheme == "https")
    return resp


@router.get("/contact")
async def contact_page(request: Request):
    return templates.TemplateResponse(request, "contact.html", {"active": "contact"})


@router.get("/login")
async def login_page(request: Request):
    return templates.TemplateResponse(request, "login.html")


@router.post("/api/login")
async def api_login(request: Request):
    try:
        data = await request.json()
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)

    password = (data.get("password") or "").strip()

    if not _check_password(password):
        return JSONResponse({"ok": False, "message": "パスワードが正しくありません"}, status_code=401)

    seen_welcome = request.cookies.get(WELCOME_COOKIE_NAME)
    redirect_url = "/" if seen_welcome else "/about"
    response = JSONResponse({"ok": True, "redirect": redirect_url})
    # ログイン Cookie には現在のセッション世代番号を埋め込む。
    # owner の一括強制ログアウトで世代が上がると、この Cookie は無効になる。
    # Worker に届かなければ世代 0 として発行する（世代検査は素通り扱い）。
    generation = await core.get_session_generation()
    cookie_value = f"{AUTH_COOKIE_VALUE}:{generation if generation is not None else 0}"
    response.set_cookie(
        AUTH_COOKIE_NAME,
        cookie_value,
        httponly=True,
        samesite="lax",
        max_age=86400 * 30,
        # Render では --proxy-headers により https と判定される。
        # ローカル http では False になり従来通り動作する。
        secure=request.url.scheme == "https",
    )
    return response


@router.get("/logout")
async def logout(request: Request):
    response = RedirectResponse(url="/login")
    response.delete_cookie(AUTH_COOKIE_NAME, secure=request.url.scheme == "https")
    # VIP クッキーも一緒に消す。消さないと再ログイン時に VIP が残ったままになる。
    from routers.vip import OWNER_COOKIE_NAME, VIP_COOKIE_NAME

    response.delete_cookie(VIP_COOKIE_NAME, secure=request.url.scheme == "https")
    response.delete_cookie(OWNER_COOKIE_NAME, secure=request.url.scheme == "https")
    return response


@router.get("/chat")
async def chat_page():
    return FileResponse("templates/chat-page.html")


@router.get("/chat-raw")
async def chat_raw():
    return FileResponse("templates/chat-test.html")
