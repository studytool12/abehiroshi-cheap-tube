"""VIP 昇格フロー（v2 Step 5）。

設定画面から VIP 合言葉を入力すると、Cloudflare Worker
（https://abe.abehiroshi-cheap.workers.dev）の /api/vip/upgrade へ
合言葉を転送して照合する。合言葉そのものはこのサーバーに保存しない。
成功したら Worker が発行した VIP トークンを HttpOnly Cookie
（choco_vip・30日）に保存し、以降の VIP 専用ルートで使う。

VIP 状態の確認は Worker の /api/vip/verify に問い合わせる。
確認結果はプロセス内で 5 分だけキャッシュし、VIP ルートのたびに
Worker へ問い合わせないようにする（Render 帯域の節約）。

レートリミット：Worker 側は IP 単位で失敗 5 回/10 分だが、Render 経由では
全ユーザーが同じ送信元 IP になるため、アプリ側でもクライアント IP 単位で
失敗 5 回/10 分を数え、先に 429 を返す。
"""

import os
import time

import httpx
import os
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

import core

router = APIRouter()

# VIP 用 Worker の URL は専用の環境変数 VIP_WORKER_URL から読む。
# WORKER_API_BASE_URL は検索・動画情報用の ねむ Worker を指すため、
# ここで流用すると VIP 昇格が別サービスへ飛んでしまう（2026-12-08 修正）。
WORKER_BASE_URL = os.environ.get(
    "VIP_WORKER_URL", "https://abe.abehiroshi-cheap.workers.dev"
).rstrip("/")

VIP_COOKIE_NAME = "choco_vip"
VIP_COOKIE_MAX_AGE = 86400 * 30  # Worker のトークン有効期間（30日）と一致させる。

# VIP 確認結果のプロセス内キャッシュ：token -> (valid, cached_at)。
# 5 分で失効し、失効後は Worker へ再確認する。
_VERIFY_CACHE_TTL = 300
_verify_cache: dict[str, tuple[bool, float]] = {}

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


async def _worker_verify(token: str) -> bool:
    """Worker の /api/vip/verify でトークンの有効性を確認する（5分キャッシュつき）。"""
    now = time.time()
    cached = _verify_cache.get(token)
    if cached and now - cached[1] < _VERIFY_CACHE_TTL:
        return cached[0]
    valid = False
    try:
        client = await core.get_client()
        resp = await client.get(
            f"{WORKER_BASE_URL}/api/vip/verify",
            params={"token": token},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        valid = resp.status_code == 200
    except Exception:
        valid = False
    _verify_cache[token] = (valid, now)
    return valid


async def is_vip(request: Request) -> bool:
    """VIP 専用ルートから呼ぶ。Cookie の VIP トークンが有効なら True。

    セッション世代（強制ログアウト）の検査は owner パネル実装時に
    ここへ追加する（Step 5 では VIP トークンの有効性のみ）。
    """
    token = request.cookies.get(VIP_COOKIE_NAME)
    if not token:
        return False
    return await _worker_verify(token)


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
    response = JSONResponse({"ok": True, "expiresAt": result.get("expiresAt")})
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
    return {"ok": True, "vip": await is_vip(request)}


@router.post("/api/vip/downgrade")
async def api_vip_downgrade(request: Request):
    response = JSONResponse({"ok": True})
    response.delete_cookie(VIP_COOKIE_NAME, secure=request.url.scheme == "https")
    return response
