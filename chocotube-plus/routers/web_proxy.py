"""Webプロキシ別サービスへの入口と認証トークン発行（v1.63）。

Scramjet + Bare v3（HTTPのみ）の閲覧機能は、本体とは別のサービス
（proxy-service/、別Renderアカウント想定）で動かす。帯域を本体の
Render無料枠（月5GB）から切り離すため。本体は入口リンクと、
短寿命の署名付きトークン発行だけを担う。

有効化条件（全て満たしたときだけ入口を出し、トークンを発行する）:
- 環境変数 WEB_PROXY_SERVICE_URL と WEB_PROXY_TOKEN_SECRET が設定済み
- owner が管理パネルで web_proxy_enabled をオンにしている（既定オフ）
- 利用者がVIP（level1、共有VIP含む）以上または owner

本体の帯域モード（limited/緊急）では停止しない。別サービスは別
Renderアカウントで帯域枠が本体と分離されており、本体の帯域逼迫を
理由に閲覧できなくなるのは本末転倒なため（v1.66）。帯域保護は
別サービス側の速度・転送量上限と owner トグルで行う。
- アクセス制限（IPブロック・非公開）は既存ミドルウェアが先に判定する

未設定・オフの間は入口リンクを出さず、従来挙動と完全に同一。
トークン形式は proxy-service/token_auth.py と同一仕様。変えるときは
両方を揃えること（test/test_web_proxy.py が相互検証する）。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

import core

router = APIRouter()

ENTRY_TTL_SECONDS = 300


def _service_url() -> str | None:
    raw = (os.environ.get("WEB_PROXY_SERVICE_URL") or "").strip().rstrip("/")
    if not raw:
        return None
    try:
        parts = urlsplit(raw)
    except ValueError:
        return None
    # ホスト無し・userinfo・クエリ・フラグメント付きは設定ミスとして
    # 弾く（そのまま使うと壊れたリダイレクト先になる）。
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.username or parts.password or parts.query or parts.fragment:
        return None
    return raw


def _secret() -> str:
    return (os.environ.get("WEB_PROXY_TOKEN_SECRET") or "").strip()


def configured() -> bool:
    return _service_url() is not None and bool(_secret())


def _b64encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def issue_entry_token(level, now: float | None = None) -> str:
    issued = int(now if now is not None else time.time())
    payload = {
        "v": 1,
        "kind": "entry",
        "level": level,
        "iat": issued,
        "exp": issued + ENTRY_TTL_SECONDS,
    }
    body = _b64encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(_secret().encode("utf-8"), body.encode("ascii"),
                   hashlib.sha256).digest()
    return f"{body}.{_b64encode(sig)}"


async def _eligible_level(request: Request):
    """VIP以上ならレベル（1/2）、owner なら "owner"、それ以外は None。

    判定は個人レベルを直接見てから共有VIPを確認する。共有VIP＋個人
    SVIPなら 2、共有VIP＋個人一般でも共有VIPとして 1 になる。"""
    from routers.users import LEVEL_VIP, current_user, valid_level
    from routers.vip import _role_of, is_owner

    if await is_owner(request):
        return "owner"
    user = await current_user(request)
    if user is not None and valid_level(user.get("level")) \
            and user["level"] >= LEVEL_VIP:
        return user["level"]
    if await _role_of(request) == "vip":
        return LEVEL_VIP
    return None


async def web_proxy_state(request: Request) -> dict:
    """入口表示・発行可否の判定。秘密情報は含めない。"""
    settings = await core.get_site_settings()
    toggle = settings.get("web_proxy_enabled") is True
    manual_mode = settings.get("bandwidth_mode") or "normal"
    effective_mode = core.effective_bandwidth_mode(manual_mode, settings)
    emergency = settings.get("emergency") is True
    level = await _eligible_level(request)
    reason = None
    if not configured():
        reason = "not_configured"
    elif not toggle:
        reason = "disabled"
    elif level is None:
        reason = "not_eligible"
    return {
        "configured": configured(),
        "toggle_enabled": toggle,
        "bandwidth_mode": effective_mode,
        "emergency": emergency,
        "eligible": level is not None,
        "level": level,
        "available": reason is None,
        "reason": reason,
    }


@router.get("/api/web-proxy/status")
async def api_web_proxy_status(request: Request):
    state = await web_proxy_state(request)
    # トグル切替直後に古い状態がキャッシュ表示されないよう no-store。
    return JSONResponse({
        "ok": True,
        "available": state["available"],
        "eligible": state["eligible"],
        "reason": state["reason"],
    }, headers={"Cache-Control": "no-store"})


@router.get("/api/owner/web-proxy")
async def api_owner_web_proxy(request: Request):
    from routers.vip import is_owner

    if not await is_owner(request):
        return {"ok": False, "message": "owner 専用です"}
    state = await web_proxy_state(request)
    from routers.blocklist import DEFAULT_BLOCKED_DOMAINS, effective_domains

    settings = await core.get_site_settings()
    return {
        "ok": True,
        "configured": state["configured"],
        "toggle_enabled": state["toggle_enabled"],
        "bandwidth_mode": state["bandwidth_mode"],
        "emergency": state["emergency"],
        "available": state["available"],
        "reason": state["reason"],
        "blocked_domains": effective_domains(settings),
        "blocked_domains_is_default":
            settings.get("web_proxy_blocked_domains") is None,
        "blocked_domains_default": list(DEFAULT_BLOCKED_DOMAINS),
    }


@router.get("/api/web-proxy/blocklist")
async def api_web_proxy_blocklist():
    """別サービスが60秒ごとに読む有効ブロックリスト（公開・秘密なし）。"""
    from routers.blocklist import effective_domains

    settings = await core.get_site_settings()
    return JSONResponse(
        {"ok": True, "domains": effective_domains(settings)},
        headers={"Cache-Control": "public, max-age=30"})


_REASON_MESSAGES = {
    "not_configured": "Webプロキシはまだ準備中です（別サービスの接続設定が入っていません）。",
    "disabled": "Webプロキシは現在オフになっています。",
    "not_eligible": "WebプロキシはVIP以上の機能です。",
}


@router.get("/web-proxy")
async def web_proxy_entry(request: Request, u: str = ""):
    state = await web_proxy_state(request)
    if not state["available"]:
        message = _REASON_MESSAGES.get(state["reason"], "現在利用できません。")
        html = f"""<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Webプロキシ | abehiroshi-cheap</title>
<style>body{{margin:0;background:#0b1220;color:#e5edf7;font-family:system-ui,sans-serif;
display:flex;min-height:100vh;align-items:center;justify-content:center}}
.card{{max-width:480px;padding:32px 28px;background:#111c30;border:1px solid #24365a;
border-radius:16px;margin:16px}}h1{{font-size:20px;margin:0 0 12px}}
p{{line-height:1.7;color:#b9c7dd}}a.btn{{display:inline-block;margin-top:8px;
padding:10px 18px;border-radius:999px;background:#0d9488;color:#fff;
text-decoration:none;font-weight:600}}</style></head>
<body><div class="card"><h1>Webプロキシ</h1><p>{message}</p>
<a class="btn" href="/">本体サイトへ戻る</a></div></body></html>"""
        return HTMLResponse(html, status_code=403,
                            headers={"Cache-Control": "no-store"})
    token = issue_entry_token(state["level"])
    target = f"{_service_url()}/auth?token={quote(token, safe='')}"
    # ブラウジング画面からURLを引き継いで、そのまま開けるようにする。
    target_url = (u or "").strip()
    if target_url and len(target_url) <= 2048 and not any(
            ord(ch) < 0x20 or ord(ch) == 0x7F for ch in target_url):
        target += f"&u={quote(target_url, safe='')}"
    response = RedirectResponse(url=target, status_code=302)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response
