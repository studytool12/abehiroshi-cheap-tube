import asyncio
import hashlib
import hmac
import json
import os
import re
import time

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse
from starlette.responses import RedirectResponse

import core
from core import templates
from routers.links_data import CATEGORIES, DISTRIBUTION_LINKS, LINKS_CHECKED_DATE
from routers.vip import extract_youtube_video_id

AUTH_COOKIE_NAME = "choco_auth"
AUTH_COOKIE_VALUE = "choco_session_ok"


def _login_client_ip(request: Request) -> str:
    """--proxy-headers 前提で X-Forwarded-For の先頭を使う。なければ接続元。"""
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return (request.client.host if request.client else None) or "unknown"


# ログイン失敗カウンタ：client_ip -> (count, first_at)。
# 10 分のウィンドウで 5 回失敗したら 429 を返す（v2 仕様 §4.5 の一部）。
_LOGIN_RATE_WINDOW_SECONDS = 10 * 60
_LOGIN_RATE_MAX_FAILURES = 5
_login_failures: dict[str, tuple[int, float]] = {}


def _login_rate_limited(ip: str) -> bool:
    entry = _login_failures.get(ip)
    if not entry:
        return False
    count, first_at = entry
    if time.time() - first_at > _LOGIN_RATE_WINDOW_SECONDS:
        del _login_failures[ip]
        return False
    return count >= _LOGIN_RATE_MAX_FAILURES


def _record_login_failure(ip: str) -> None:
    now = time.time()
    if len(_login_failures) > 1000:
        # 偽装IPの大量投入でメモリを食い潰さないよう期限切れを掃除する。
        for stale in [k for k, v in _login_failures.items() if now - v[1] > _LOGIN_RATE_WINDOW_SECONDS]:
            del _login_failures[stale]
        if len(_login_failures) > 1000:
            _login_failures.clear()
    entry = _login_failures.get(ip)
    if not entry or now - entry[1] > _LOGIN_RATE_WINDOW_SECONDS:
        _login_failures[ip] = (1, now)
    else:
        _login_failures[ip] = (entry[0] + 1, entry[1])


def _clear_login_failures(ip: str) -> None:
    _login_failures.pop(ip, None)


async def _worker_check_login(password: str) -> bool | None:
    """Worker の /api/auth/check-login で KV パスワードと照合する。
    200 なら照合結果（True/False）、429 なら False（Worker は生きているが
    絞られているのでフォールバックしない）、それ以外の失敗・届かない場合は
    None（呼び出し側は環境変数へフォールバックする）。"""
    try:
        client = await core.get_client()
        resp = await client.post(
            f"{core._WORKER_BASE_URL}/api/auth/check-login",
            json={"password": password},
            timeout=core._CLIENT_TIMEOUT,
        )
        if resp.status_code == 200:
            return bool(resp.json().get("ok"))
        if resp.status_code == 429:
            return False
    except Exception:
        pass
    return None


async def _check_password(password: str) -> bool:
    """ログインパスワードの照合。
    サイトからパスワードを変更済み（KV にハッシュあり）の場合は KV が正で、
    環境変数の古いパスワードは使えない。未変更の場合は環境変数を見る。
    ただし Worker に届かないときだけは救済として環境変数を見る
    （Worker 障害で誰もログインできなくなるのを防ぐ）。
    環境変数が未設定・空文字の場合はログインを絶対に成功させない。"""
    # 変更直後のハッシュをこのプロセスが覚えている間は、KV の反映待ちを
    # せずにここで照合する（KV の読みは最大 ~60 秒遅れることがあるため）。
    remembered = core.get_login_password_hash()
    if remembered is not None:
        return hmac.compare_digest(
            hashlib.sha256(password.encode("utf-8")).hexdigest(), remembered
        )
    # KV パスワードあり（このプロセスが覚えている、または Worker がそう言う）
    # の場合は Worker で照合する。
    configured = core._login_configured
    if configured is None:
        settings = await core.get_site_settings()
        # get_site_settings が _login_configured を立てる場合があるため、
        # 取得後にグローバルも読み直す（初回ログインの取りこぼし防止）。
        configured = bool(settings.get("login_configured")) or core._login_configured is True
    if configured:
        verdict = await _worker_check_login(password)
        if verdict is not None:
            return verdict
    expected = os.environ.get("LOGIN_PASSWORD")
    if not expected:
        return False
    return hmac.compare_digest(password, expected)
WELCOME_COOKIE_NAME = "choco_welcome_seen"
CURRENT_VERSION = "1.66"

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
    settings = await core.get_site_settings()
    return templates.TemplateResponse(request, "index.html", {"access_count": _access_counter["count"], "announcement": settings.get("announcement") or {"text": "", "enabled": False}})


@router.get("/trending")
async def trending_page(request: Request):
    return templates.TemplateResponse(request, "trending.html", {"active": "trending"})


@router.get("/dl")
async def dl_page(request: Request):
    return templates.TemplateResponse(request, "dl.html", {"active": "dl"})


# v1.21: 視聴制限。視聴ページを開くたびに Worker で 1 回消費する。
# v1.46 レベル確定仕様：一般は 1 日 5 回まで、VIP（共有・個人とも）は
# 1 日 50 回まで、プレミアム／owner は無制限で数えない。一般の個人
# ユーザーは個人単位、それ以外は IP 単位、VIP はその人の単位で数える。
# Worker に届かないときは通す。
_VIEW_LIMIT_MESSAGES = {
    "general": (
        "一般プランは 1 日 5 回までです。明日また見られます。<br />"
        "VIP にアップグレードすると 1 日 50 回まで、プレミアムなら無制限になります。"
    ),
    "vip": (
        "VIPプランは 1 日 50 回までです。明日また見られます。<br />"
        "プレミアムなら視聴は無制限になります。"
    ),
}


def _view_limit_html(tier: str) -> str:
    message = _VIEW_LIMIT_MESSAGES.get(tier, _VIEW_LIMIT_MESSAGES["general"])
    return f"""<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>視聴回数を使い切りました</title>
<style>body{{font-family:"Hiragino Kaku Gothic ProN","Yu Gothic",Meiryo,Arial,sans-serif;background:#f8f9fa;color:#202124;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}}
.card{{max-width:480px;background:#fff;border:1px solid #dadce0;border-radius:12px;padding:32px;text-align:center}}
h1{{font-size:20px;margin-bottom:12px}}p{{font-size:15px;line-height:1.7;color:#5f6368;margin-bottom:24px}}
a{{display:inline-block;background:#1a73e8;color:#fff;text-decoration:none;border-radius:999px;padding:10px 24px;font-size:14px}}</style>
</head><body><div class="card"><h1>今日の視聴回数を使い切りました</h1>
<p>{message}</p>
<a href="/settings">設定でアップグレード</a></div></body></html>"""


async def _free_view_allowed(request: Request) -> tuple[bool, str]:
    """視聴回数を 1 回消費し、(許可, ティア) を返す。
    プレミアム／owner は無制限で消費しない。一般・VIP は Worker で
    数える（個人ユーザーは個人単位、共有 VIP はその人の単位、一般の
    未ログイン相当は IP 単位）。Worker に届かないときは通す。"""
    from routers.users import USER_COOKIE_NAME
    from routers.videos.download import _worker_view_consume
    from routers.vip import VIP_COOKIE_NAME, _tier_of

    tier = await _tier_of(request)
    if tier in ("owner", "premium"):
        return True, tier
    ip = _login_client_ip(request)
    res = await _worker_view_consume(
        ip,
        user_token=request.cookies.get(USER_COOKIE_NAME),
        vip_token=request.cookies.get(VIP_COOKIE_NAME),
    )
    if res is None:
        return True, tier
    return bool(res.get("allowed")), tier


@router.get("/watch")
async def watch_page(request: Request, url: str = "", v: str = ""):
    # v1.39：外部URL一発再生。YouTube の URL なら動画IDを抜いて
    # /watch?v=<id> へ飛ばす（視聴回数の消費は飛び先で1回だけ）。
    if url:
        video_id = extract_youtube_video_id(url)
        if video_id:
            return RedirectResponse(url=f"/watch?v={video_id}", status_code=302)
    _view_ok, _view_tier = await _free_view_allowed(request)
    if not _view_ok:
        from fastapi.responses import HTMLResponse

        return HTMLResponse(_view_limit_html(_view_tier), status_code=403)
    # v1.64: サーバー側で動画情報を先取りし、タイトル等を HTML に埋め込む。
    # 取れなければクライアント側の取得（従来通り）に任せる。
    server_videoinfo = None
    if v and re.fullmatch(r"[A-Za-z0-9_-]{11}", v):
        server_videoinfo = await _server_videoinfo(v)
    server_videoinfo_json = (
        json.dumps(server_videoinfo, ensure_ascii=False)
        .replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
        if server_videoinfo else "null"
    )
    return templates.TemplateResponse(request, "watch.html", {
        "server_videoinfo": server_videoinfo,
        "server_videoinfo_json": server_videoinfo_json,
    })


_SERVER_VIDEOINFO_TIMEOUT = 0.9


async def _server_videoinfo(video_id: str) -> dict | None:
    """v1.64: 視聴ページの初回表示用に動画情報をサーバー側で先取りする。
    サーバー側キャッシュか Worker KV の当たれば速い。取れなければ
    諦めてクライアント側の取得（従来通り）に任せる。ストリームURLは
    含まない（動画メタデータだけ）。表示に必要な項目だけに絞る。
    v1.47: 待機の上限を 2.0秒→0.9秒に短縮。動画情報は再生開始を
    ブロックしない（前端は情報なしでもストリーム取得を進める）一方、
    ここで待つ時間はそのまま HTML の TTFB になり、スクリプト読込と
    ストリーム取得の開始を遅らせる。Worker KV ヒットは実測約0.6秒で
    0.9秒に収まるが、ミス時は Worker が Invidious へ取りに行くため
    数秒かかるのが普通で、2秒待ち切る利益が薄かった。"""
    from routers.videos.watch import (
        _VIDEOINFO_CACHE,
        _VIDEOINFO_TTL,
        _fetch_worker_videoinfo,
    )

    now = time.time()
    cached = _VIDEOINFO_CACHE.get(video_id)
    if cached and now - cached["time"] < _VIDEOINFO_TTL:
        data = cached["data"]
    else:
        try:
            data = await asyncio.wait_for(
                _fetch_worker_videoinfo(video_id), timeout=_SERVER_VIDEOINFO_TIMEOUT
            )
        except Exception:
            return None
        # 取れた結果はサーバー側キャッシュにも入れておく（同じ動画の
        # 2回目以降は待たずに描画できる）。
        if isinstance(data, dict) and data.get("title"):
            if len(_VIDEOINFO_CACHE) >= 300:
                _oldest = min(_VIDEOINFO_CACHE, key=lambda k: _VIDEOINFO_CACHE[k]["time"])
                _VIDEOINFO_CACHE.pop(_oldest, None)
            _VIDEOINFO_CACHE[video_id] = {"data": data, "time": time.time()}
    if not isinstance(data, dict) or not data.get("title"):
        return None
    allowed = (
        "videoId", "title", "description", "descriptionHtml", "viewCount",
        "likeCount", "publishedText", "lengthSeconds", "author", "authorId",
        "authorUrl", "authorThumbnails", "subCountText", "subCount",
        "videoThumbnails", "recommendedVideos",
    )
    out = {k: data.get(k) for k in allowed if k in data}
    out["_source"] = "server"
    if isinstance(out.get("recommendedVideos"), list):
        out["recommendedVideos"] = out["recommendedVideos"][:8]
    return out


@router.get("/shorts/{video_id}")
async def shorts_page(request: Request, video_id: str):
    _view_ok, _view_tier = await _free_view_allowed(request)
    if not _view_ok:
        from fastapi.responses import HTMLResponse

        return HTMLResponse(_view_limit_html(_view_tier), status_code=403)
    # v1.46 経路再設計：edu 埋め込みを廃止し、ショートも通常の
    # ストリーム再生（/api/altstream）に統一したため、edu パラメータの
    # 埋め込みは不要になった。
    return templates.TemplateResponse(request, "shorts.html", {})


@router.get("/search")
async def search_page(request: Request):
    settings = await core.get_site_settings()
    return templates.TemplateResponse(request, "search.html", {"announcement": settings.get("announcement") or {"text": "", "enabled": False}})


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


@router.get("/subscriptions")
async def subscriptions_page(request: Request):
    # 登録チャンネル専用ページ。登録リストと新着フィードはどちらも
    # ブラウザの localStorage が正で、このサーバーはページ表示だけを担う
    # （新着の取得もブラウザから既存の /api/channels/{id}/latest を叩く）。
    return templates.TemplateResponse(request, "subscriptions.html", {"active": "subscriptions"})


@router.get("/settings")
async def settings_page(request: Request):
    # v1.62 NAS保存（休眠設計）: STORAGE_DIR 設定時のみ背景アップロードUIを
    # 出す。未設定時は従来と完全に同じ見た目。
    from nas_storage import get_storage

    return templates.TemplateResponse(
        request,
        "settings.html",
        {"active": "settings", "storage_upload_enabled": get_storage().enabled},
    )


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
    # Turnstile が有効な環境だけウィジェット用のサイトキーを渡す。
    # 未設定の環境では空文字になり、テンプレート側はウィジェットを出さない。
    return templates.TemplateResponse(
        request,
        "login.html",
        {"turnstile_site_key": core.TURNSTILE_SITE_KEY if core.turnstile_enabled() else ""},
    )


# v1.59 (n7): GET は POST 専用。405 を返す（404 ではなく）。
@router.get("/api/login")
async def api_login_get():
    return JSONResponse({"ok": False, "error": "method_not_allowed"}, status_code=405, headers={"Cache-Control": "no-store"})


@router.post("/api/login")
async def api_login(request: Request):
    try:
        data = await request.json()
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)

    if not isinstance(data, dict):
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    password = data.get("password")
    password = password.strip() if isinstance(password, str) else ""
    ip = _login_client_ip(request)
    if _login_rate_limited(ip):
        return JSONResponse(
            {"ok": False, "message": "しばらく時間をおいてからもう一度お試しください"},
            status_code=429,
        )

    # Turnstile が有効な環境では、パスワード照合の前に bot 検証を通す。
    # 未設定の環境では verify_turnstile が常に True を返し従来動作になる。
    if core.turnstile_enabled():
        _tt = data.get("turnstile_token")
        turnstile_token = _tt.strip() if isinstance(_tt, str) else ""
        if not await core.verify_turnstile(turnstile_token, ip):
            _record_login_failure(ip)
            return JSONResponse(
                {"ok": False, "message": "認証に失敗しました。もう一度お試しください"},
                status_code=403,
            )

    if not await _check_password(password):
        _record_login_failure(ip)
        return JSONResponse({"ok": False, "message": "パスワードが正しくありません"}, status_code=401)

    _clear_login_failures(ip)
    # ログイン成功を累計アクセス数に数える（失敗してもログインは止めない）。
    asyncio.create_task(core.record_access())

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
    from routers.users import USER_COOKIE_NAME
    from routers.vip import OWNER_COOKIE_NAME, VIP_COOKIE_NAME

    response.delete_cookie(VIP_COOKIE_NAME, secure=request.url.scheme == "https")
    response.delete_cookie(OWNER_COOKIE_NAME, secure=request.url.scheme == "https")
    # v1.78：個人ログインのクッキーも一緒に消す。
    response.delete_cookie(USER_COOKIE_NAME, secure=request.url.scheme == "https")
    return response


@router.get("/chat")
async def chat_page():
    # 独自チャット（旧「ちょこちゃっと」は外部サービス依存のため廃止）。
    # メッセージの読み書きはブラウザから Cloudflare Worker へ直接行い、
    # このサーバーはページ表示だけを担う。
    return FileResponse("templates/chat.html")
