"""VIP / owner 昇格フロー（v2 Step 5＋owner）。

設定画面から合言葉を入力すると、Cloudflare Worker
（https://abe.abehiroshi-cheap.workers.dev）の /api/vip/upgrade へ
合言葉を転送して照合する。合言葉そのものはこのサーバーに保存しない。
Worker が合言葉で role を判定する：VIP 合言葉なら "vip"、owner 合言葉なら
"owner"。成功したら Worker が発行したトークンを HttpOnly Cookie
（VIP は choco_vip、owner は choco_owner・どちらも 30 日）に保存する。
owner は VIP の特典も使える（is_vip は owner でも True）。

状態の確認は Worker の /api/vip/verify に問い合わせ、role を受け取る。
確認結果はプロセス内で 5 分だけキャッシュし、専用ルートのたびに
Worker へ問い合わせないようにする（Render 帯域の節約）。

レートリミット：Worker 側は IP 単位で失敗 5 回/10 分だが、Render 経由では
全ユーザーが同じ送信元 IP になるため、アプリ側でもクライアント IP 単位で
失敗 5 回/10 分を数え、先に 429 を返す。
"""

import os
import re
import time
from urllib.parse import parse_qs, urlparse

import httpx
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse

import core

router = APIRouter()

# v1.39 VIP特典：外部URL一発クリーン再生。
# YouTube の URL（watch / youtu.be / shorts / embed / live / music）から
# 動画ID（11文字）を抜き出す。抜けないものは None を返す。
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_YT_HOSTS = ("youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be")


def extract_youtube_video_id(raw_url: str) -> str | None:
    """YouTube URL から動画IDを抜き出す。URL でなければ None。"""
    if not raw_url:
        return None
    text = raw_url.strip()
    # 生の11文字IDを貼った場合も受け付ける。
    if _VIDEO_ID_RE.match(text):
        return text
    if not text.startswith(("http://", "https://")):
        text = "https://" + text
    try:
        parsed = urlparse(text)
    except Exception:
        return None
    host = (parsed.hostname or "").lower()
    if host not in _YT_HOSTS:
        return None
    if host.endswith("youtu.be"):
        candidate = parsed.path.strip("/").split("/")[0] if parsed.path.strip("/") else ""
        return candidate if _VIDEO_ID_RE.match(candidate) else None
    # /shorts/<id> / /embed/<id> / /live/<id> / /v/<id>
    parts = [p for p in parsed.path.split("/") if p]
    if len(parts) >= 2 and parts[0] in ("shorts", "embed", "live", "v"):
        return parts[1] if _VIDEO_ID_RE.match(parts[1]) else None
    qs = parse_qs(parsed.query)
    for value in qs.get("v", []):
        if _VIDEO_ID_RE.match(value):
            return value
    return None

# VIP 用 Worker の URL は専用の環境変数 VIP_WORKER_URL から読む。
# WORKER_API_BASE_URL は検索・動画情報用の ねむ Worker を指すため、
# ここで流用すると VIP 昇格が別サービスへ飛んでしまう（2026-12-08 修正）。
WORKER_BASE_URL = os.environ.get(
    "VIP_WORKER_URL", "https://abe.abehiroshi-cheap.workers.dev"
).rstrip("/")

VIP_COOKIE_NAME = "choco_vip"
OWNER_COOKIE_NAME = "choco_owner"
VIP_COOKIE_MAX_AGE = 86400 * 30  # Worker のトークン有効期間（30日）と一致させる。

# 確認結果のプロセス内キャッシュ：token -> (role, cached_at)。
# role は "vip" / "owner" / None（無効）。5 分で失効する。
_VERIFY_CACHE_TTL = 300
_verify_cache: dict[str, tuple[str | None, float]] = {}

# 昇格失敗カウンタ：client_ip -> (count, first_at)。
# 10 分のウィンドウで 5 回失敗したら 429 を返す。
_RATE_WINDOW_SECONDS = 10 * 60
_RATE_MAX_FAILURES = 5
_rate_failures: dict[str, tuple[int, float]] = {}


def _client_ip(request: Request) -> str:
    """--proxy-headers 前提で X-Forwarded-For の先頭を使う。なければ接続元。"""
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return (request.client.host if request.client else None) or "unknown"


def _rate_limited(ip: str) -> bool:
    entry = _rate_failures.get(ip)
    if not entry:
        return False
    count, first_at = entry
    if time.time() - first_at > _RATE_WINDOW_SECONDS:
        del _rate_failures[ip]
        return False
    return count >= _RATE_MAX_FAILURES


def _record_rate_failure(ip: str) -> None:
    now = time.time()
    entry = _rate_failures.get(ip)
    if not entry or now - entry[1] > _RATE_WINDOW_SECONDS:
        _rate_failures[ip] = (1, now)
    else:
        _rate_failures[ip] = (entry[0] + 1, entry[1])


def _clear_rate_failures(ip: str) -> None:
    _rate_failures.pop(ip, None)


async def _worker_upgrade(passphrase: str) -> tuple[int, dict]:
    """Worker の /api/vip/upgrade を呼ぶ。戻り値：(HTTP status, JSON)。"""
    client = await core.get_client()
    try:
        resp = await client.post(
            f"{WORKER_BASE_URL}/api/vip/upgrade",
            json={"passphrase": passphrase},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        try:
            return resp.status_code, resp.json()
        except Exception:
            return resp.status_code, {"ok": False, "error": "invalid_response"}
    except Exception:
        return 502, {"ok": False, "error": "worker_unreachable"}


async def _worker_verify(token: str) -> str | None:
    """Worker の /api/vip/verify でトークンの role を確認する（5分キャッシュつき）。
    有効なら "vip" / "owner"、無効なら None を返す。"""
    now = time.time()
    cached = _verify_cache.get(token)
    if cached and now - cached[1] < _VERIFY_CACHE_TTL:
        return cached[0]
    role = None
    try:
        client = await core.get_client()
        resp = await client.get(
            f"{WORKER_BASE_URL}/api/vip/verify",
            params={"token": token},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        if resp.status_code == 200:
            role = resp.json().get("role")
            if role not in ("vip", "owner"):
                role = "vip"
    except Exception:
        role = None
    _verify_cache[token] = (role, now)
    return role


async def _role_of(request: Request) -> str | None:
    """このブラウザの権限を返す。"owner" / "vip" / None（Free）。"""
    owner_token = request.cookies.get(OWNER_COOKIE_NAME)
    if owner_token and await _worker_verify(owner_token) == "owner":
        return "owner"
    vip_token = request.cookies.get(VIP_COOKIE_NAME)
    if vip_token and await _worker_verify(vip_token) in ("vip", "owner"):
        return "vip"
    return None


async def is_vip(request: Request) -> bool:
    """VIP 専用ルートから呼ぶ。VIP または owner なら True。"""
    return await _role_of(request) is not None


async def is_owner(request: Request) -> bool:
    """owner 専用ルートから呼ぶ。owner トークンが有効なら True。"""
    return await _role_of(request) == "owner"


@router.post("/api/vip/upgrade")
async def api_vip_upgrade(request: Request):
    ip = _client_ip(request)
    if _rate_limited(ip):
        return JSONResponse(
            {"ok": False, "error": "rate_limited",
             "message": "しばらく時間をおいてからもう一度お試しください"},
            status_code=429,
        )
    try:
        data = await request.json()
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)

    passphrase = (data.get("passphrase") or "").strip()
    if not passphrase:
        _record_rate_failure(ip)
        return JSONResponse({"ok": False, "message": "合言葉を入力してください"}, status_code=403)

    status, result = await _worker_upgrade(passphrase)
    if status != 200 or not result.get("ok") or not result.get("token"):
        _record_rate_failure(ip)
        if status == 429:
            message = "しばらく時間をおいてからもう一度お試しください"
        elif status == 503:
            message = "VIP 昇格はまだ準備中です"
        elif status == 502:
            message = "認証サーバーに接続できませんでした"
        else:
            message = "合言葉が正しくありません"
        return JSONResponse({"ok": False, "message": message}, status_code=status)

    _clear_rate_failures(ip)
    role = result.get("role") or "vip"
    response = JSONResponse({"ok": True, "role": role, "expiresAt": result.get("expiresAt")})
    if role == "owner":
        # owner 昇格：owner Cookie を発行し、VIP Cookie は消して役割を1つにする。
        response.set_cookie(
            OWNER_COOKIE_NAME,
            result["token"],
            httponly=True,
            samesite="lax",
            max_age=VIP_COOKIE_MAX_AGE,
            secure=request.url.scheme == "https",
        )
        response.delete_cookie(VIP_COOKIE_NAME, secure=request.url.scheme == "https")
    else:
        response.set_cookie(
            VIP_COOKIE_NAME,
            result["token"],
            httponly=True,
            samesite="lax",
            max_age=VIP_COOKIE_MAX_AGE,
            secure=request.url.scheme == "https",
        )
    return response


@router.get("/api/vip/status")
async def api_vip_status(request: Request):
    role = await _role_of(request)
    return {"ok": True, "vip": role is not None, "owner": role == "owner", "role": role or "free"}


@router.get("/api/vip/open-url")
async def api_vip_open_url(request: Request, url: str = Query(default="")):
    """v1.39 VIP特典：外部URL一発クリーン再生（VIP専用ルート）。
    YouTube の URL を渡すと動画IDを返し、視聴ページへ飛べる。
    Free は 403（合言葉でのアップグレード案内つき）。"""
    role = await _role_of(request)
    if role is None:
        return JSONResponse(
            {"ok": False, "error": "vip_required",
             "message": "URLから開くのはVIP専用です。設定のVIPタブから合言葉でアップグレードしてください。"},
            status_code=403,
        )
    video_id = extract_youtube_video_id(url)
    if not video_id:
        return JSONResponse(
            {"ok": False, "error": "invalid_url",
             "message": "YouTube の動画URLを貼ってください（watch / youtu.be / shorts など）。"},
            status_code=400,
        )
    return {"ok": True, "videoId": video_id, "watchUrl": f"/watch?v={video_id}"}


@router.post("/api/vip/downgrade")
async def api_vip_downgrade(request: Request):
    response = JSONResponse({"ok": True})
    response.delete_cookie(VIP_COOKIE_NAME, secure=request.url.scheme == "https")
    response.delete_cookie(OWNER_COOKIE_NAME, secure=request.url.scheme == "https")
    return response
