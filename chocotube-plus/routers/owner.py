"""owner 専用ルート（v2 owner 機能）。

- POST /api/owner/force-logout：ログイン中の全ユーザーを一斉に強制ログアウト
  する。Worker の KV にある session_generation を +1 し、古い世代番号の
  ログイン Cookie をすべて無効化する。owner 自身の Cookie も古くなるため、
  owner もログアウトされる（仕様書 §4.4「自分だけでなく」）。
- POST /api/owner/set-login-password：サイトからログインパスワードを変える。
  新しいパスワードの SHA-256 ハッシュだけを Worker の KV に保存する。
  変えた後は KV のパスワードが正になり、環境変数の古いパスワードは使えなく
  なる。同時にセッション世代を上げて全員ログアウトさせる。
- POST /api/owner/set-passphrase：VIP / owner 合言葉を変える。ハッシュだけを
  KV に保存し、その側のトークンをすべて無効化する。
- POST /api/owner/site-config：帯域モード・固定壁紙・サムネイル画質・お知らせ
  バナー・検索APIの優先順位・緊急帯域保護モード・キャッシュの保持時間（v1.30）
  を変える（全使用者に適用）。
- GET /api/owner/stats：累計アクセス数を返す（owner 専用）。
- /api/owner/users 系：個人ユーザーの一覧・作成・レベル変更・利用停止・
  個別ログアウト・パスワード再発行（v1.78・owner 専用）。
- GET /api/site-settings：帯域モード・固定壁紙・お知らせバナー・検索APIの優先順位・緊急帯域保護モード・キャッシュの保持時間・累計アクセス数を返す（公開）。
  固定壁紙と帯域モードとお知らせバナーは全員が読むものなので認証なし。
"""

import hashlib
import os
import time

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

import core
from routers.vip import WORKER_BASE_URL, OWNER_COOKIE_NAME, clear_verify_cache, is_owner

router = APIRouter()


def _sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _str_field(data, key: str) -> str:
    """JSON の文字列項目を安全に取り出す。数値・配列等が来ても
    .strip() で 500 にせず空文字として扱う。"""
    if not isinstance(data, dict):
        return ""
    value = data.get(key)
    return value.strip() if isinstance(value, str) else ""


def _valid_secret(value: str) -> bool:
    """パスワード・合言葉の長さチェック（4〜64文字）。"""
    return isinstance(value, str) and 4 <= len(value) <= 64


async def _worker_post(path: str, payload: dict) -> tuple[int, dict]:
    """Worker へ POST する。戻り値：(HTTP status, JSON)。"""
    client = await core.get_client()
    try:
        resp = await client.post(
            f"{WORKER_BASE_URL}{path}",
            json=payload,
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        try:
            data = resp.json()
        except Exception:
            return resp.status_code, {"ok": False, "error": "invalid_response"}
        # 呼び出し側は全て dict 前提（.get）なので、非 dict は不正応答に倒す。
        if not isinstance(data, dict):
            return resp.status_code, {"ok": False, "error": "invalid_response"}
        return resp.status_code, data
    except Exception:
        return 502, {"ok": False, "error": "worker_unreachable"}


async def _worker_get(path: str, params: dict) -> tuple[int, dict]:
    """Worker へ GET する。戻り値：(HTTP status, JSON)。"""
    client = await core.get_client()
    try:
        resp = await client.get(
            f"{WORKER_BASE_URL}{path}",
            params=params,
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        try:
            data = resp.json()
        except Exception:
            return resp.status_code, {"ok": False, "error": "invalid_response"}
        # 呼び出し側は全て dict 前提（.get）なので、非 dict は不正応答に倒す。
        if not isinstance(data, dict):
            return resp.status_code, {"ok": False, "error": "invalid_response"}
        return resp.status_code, data
    except Exception:
        return 502, {"ok": False, "error": "worker_unreachable"}


def _reset_site_settings_cache() -> None:
    """サイト設定のプロセス内キャッシュを消す（変更をすぐ反映させる）。"""
    core._site_settings_cache.update({"value": None, "at": 0.0, "fail_at": 0.0})


async def _worker_bump(owner_token: str) -> tuple[int, dict]:
    """Worker の /api/session/bump を呼ぶ。戻り値：(HTTP status, JSON)。"""
    return await _worker_post("/api/session/bump", {"token": owner_token})


@router.get("/api/owner/status")
async def api_owner_status(request: Request):
    return {"ok": True, "owner": await is_owner(request)}


@router.get("/api/owner/ip-debug")
async def api_owner_ip_debug(request: Request):
    """owner診断：このリクエストのIP判定材料をそのまま返す。
    個別パスワード欄の最終接続IPが実IPと違うとき、どのヘッダーが
    届いているかを確認するためのもの（2026-12-21 owner要望）。"""
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    return {"ok": True, **core.client_ip_details(request)}


@router.post("/api/owner/force-logout")
async def api_owner_force_logout(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    status, result = await _worker_bump(token)
    if status != 200 or not result.get("ok"):
        message = "認証サーバーに接続できませんでした" if status == 502 else "強制ログアウトに失敗しました"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    # このプロセスの世代キャッシュも新しい値に更新する。更新しないと
    # キャッシュの有効期間（60秒）の間は古い Cookie が通り続けてしまう。
    core._generation_cache.update({"value": result.get("generation"), "at": time.time()})
    return {"ok": True, "generation": result.get("generation")}


@router.post("/api/owner/set-login-password")
async def api_owner_set_login_password(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    new_password = _str_field(data, "newPassword")
    if not _valid_secret(new_password):
        return JSONResponse({"ok": False, "message": "パスワードは4〜64文字で入力してください"}, status_code=400)
    new_hash = _sha256_hex(new_password)
    status, result = await _worker_post(
        "/api/auth/set-login-hash",
        {"token": token, "hash": new_hash},
    )
    if status != 200 or not result.get("ok"):
        message = "認証サーバーに接続できませんでした" if status == 502 else "パスワードの変更に失敗しました"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    # 変更直後の照合はこのプロセスが覚えたハッシュで行う（KV の反映待ちをしない）。
    core.remember_login_password_hash(new_hash)
    _reset_site_settings_cache()
    core._generation_cache.update({"value": result.get("generation"), "at": time.time()})
    return {"ok": True, "generation": result.get("generation")}


@router.post("/api/owner/set-passphrase")
async def api_owner_set_passphrase(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    role = data.get("role")
    new_passphrase = _str_field(data, "newPassphrase")
    if role not in ("vip", "owner"):
        return JSONResponse({"ok": False, "message": "role が正しくありません"}, status_code=400)
    if not _valid_secret(new_passphrase):
        return JSONResponse({"ok": False, "message": "合言葉は4〜64文字で入力してください"}, status_code=400)
    status, result = await _worker_post(
        "/api/vip/set-passphrase",
        {"token": token, "role": role, "hash": _sha256_hex(new_passphrase)},
    )
    if status != 200 or not result.get("ok"):
        message = "認証サーバーに接続できませんでした" if status == 502 else "合言葉の変更に失敗しました"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    # 失効したトークンが検証キャッシュに残って最大5分通らないよう消す。
    clear_verify_cache()
    return {"ok": True, "role": role, "revoked": result.get("revoked", 0)}


@router.post("/api/owner/site-config")
async def api_owner_site_config(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    payload: dict = {"token": token}
    if "bandwidth_mode" in data:
        if data["bandwidth_mode"] not in ("normal", "limited", "relaxed"):
            return JSONResponse({"ok": False, "message": "帯域モードが正しくありません"}, status_code=400)
        payload["bandwidth_mode"] = data["bandwidth_mode"]
    if "wallpaper" in data:
        wp = data["wallpaper"]
        if wp is None:
            payload["wallpaper"] = None
        elif (
            isinstance(wp, dict)
            and wp.get("type") in ("color", "image")
            and isinstance(wp.get("value"), str)
            and 0 < len(wp["value"]) <= 500
            and (wp["type"] == "color" or wp["value"].startswith(("http://", "https://")))
        ):
            payload["wallpaper"] = {"type": wp["type"], "value": wp["value"]}
        else:
            return JSONResponse({"ok": False, "message": "壁紙の設定が正しくありません"}, status_code=400)
    if "thumb_quality" in data:
        if data["thumb_quality"] not in ("high", "standard", "economy"):
            return JSONResponse({"ok": False, "message": "サムネイル画質が正しくありません"}, status_code=400)
        payload["thumb_quality"] = data["thumb_quality"]
    if "announcement" in data:
        ann = data["announcement"]
        if ann is None:
            payload["announcement"] = None
        elif (
            isinstance(ann, dict)
            and isinstance(ann.get("text"), str)
            and len(ann["text"]) <= 200
            and isinstance(ann.get("enabled"), bool)
        ):
            payload["announcement"] = {"text": ann["text"], "enabled": ann["enabled"]}
        else:
            return JSONResponse({"ok": False, "message": "お知らせバナーの設定が正しくありません"}, status_code=400)
    if "search_priority" in data:
        prio = data["search_priority"]
        if (
            isinstance(prio, list)
            and len(prio) == 2
            and all(isinstance(name, str) and name in ("self", "worker") for name in prio)
            and len(set(prio)) == 2
        ):
            payload["search_priority"] = list(prio)
        else:
            return JSONResponse({"ok": False, "message": "検索APIの優先順位が正しくありません"}, status_code=400)
    if "emergency" in data:
        if not isinstance(data["emergency"], bool):
            return JSONResponse({"ok": False, "message": "緊急帯域保護モードの設定が正しくありません"}, status_code=400)
        payload["emergency"] = data["emergency"]
    if "web_proxy_enabled" in data:
        if not isinstance(data["web_proxy_enabled"], bool):
            return JSONResponse({"ok": False, "message": "Webプロキシの設定が正しくありません"}, status_code=400)
        payload["web_proxy_enabled"] = data["web_proxy_enabled"]
    if "web_proxy_blocked_domains" in data:
        from routers.blocklist import clean_blocklist

        cleaned, error = clean_blocklist(data["web_proxy_blocked_domains"])
        if error:
            return JSONResponse({"ok": False, "message": error}, status_code=400)
        payload["web_proxy_blocked_domains"] = cleaned
    if "bandwidth_guard" in data:
        guard = data["bandwidth_guard"]
        if not isinstance(guard, dict):
            return JSONResponse({"ok": False, "message": "自動帯域ガードの設定が正しくありません"}, status_code=400)
        guard_payload: dict = {}
        if "enabled" in guard:
            if not isinstance(guard["enabled"], bool):
                return JSONResponse({"ok": False, "message": "自動帯域ガードの設定が正しくありません"}, status_code=400)
            guard_payload["enabled"] = guard["enabled"]
        if "monthly_budget_mb" in guard:
            mb = guard["monthly_budget_mb"]
            if not isinstance(mb, int) or isinstance(mb, bool) or mb < 256 or mb > 5120:
                return JSONResponse({"ok": False, "message": "月間予算は256〜5120MBで入力してください"}, status_code=400)
            guard_payload["monthly_budget_mb"] = mb
        if not guard_payload:
            return JSONResponse({"ok": False, "message": "自動帯域ガードの設定が正しくありません"}, status_code=400)
        payload["bandwidth_guard"] = guard_payload
    if "ttl" in data:
        t = data["ttl"]
        if not isinstance(t, dict):
            return JSONResponse({"ok": False, "message": "キャッシュの保持時間の設定が正しくありません"}, status_code=400)
        ttl_payload: dict = {}
        if "videoinfo_hours" in t:
            vh = t["videoinfo_hours"]
            if not isinstance(vh, int) or isinstance(vh, bool) or vh < 1 or vh > 72:
                return JSONResponse({"ok": False, "message": "動画情報の保持時間は1〜72時間で入力してください"}, status_code=400)
            ttl_payload["videoinfo_hours"] = vh
        if "search_hours" in t:
            sh = t["search_hours"]
            if not isinstance(sh, int) or isinstance(sh, bool) or sh < 1 or sh > 24:
                return JSONResponse({"ok": False, "message": "検索結果の保持時間は1〜24時間で入力してください"}, status_code=400)
            ttl_payload["search_hours"] = sh
        if "thumb_max_age" in t:
            ta = t["thumb_max_age"]
            if not isinstance(ta, int) or isinstance(ta, bool) or ta < 3600 or ta > 604800:
                return JSONResponse({"ok": False, "message": "サムネイルの保持時間は1〜168時間で入力してください"}, status_code=400)
            ttl_payload["thumb_max_age"] = ta
        if not ttl_payload:
            return JSONResponse({"ok": False, "message": "キャッシュの保持時間の設定が正しくありません"}, status_code=400)
        payload["ttl"] = ttl_payload
    if len(payload) == 1:
        return JSONResponse({"ok": False, "message": "変更する項目がありません"}, status_code=400)
    status, result = await _worker_post("/api/owner/site-config", payload)
    if status != 200 or not result.get("ok"):
        if status == 400:
            message = result.get("error", "設定が正しくありません")
        elif status == 502:
            message = "認証サーバーに接続できませんでした"
        else:
            message = "設定の変更に失敗しました"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    _reset_site_settings_cache()
    return {
        "ok": True,
        "bandwidth_mode": result.get("bandwidth_mode"),
        "wallpaper": result.get("wallpaper"),
        "thumb_quality": result.get("thumb_quality"),
        "announcement": result.get("announcement"),
        "search_priority": result.get("search_priority"),
        "emergency": result.get("emergency"),
        "ttl": result.get("ttl"),
        "bandwidth_guard": result.get("bandwidth_guard"),
        "web_proxy_enabled": result.get("web_proxy_enabled"),
        "web_proxy_blocked_domains": result.get("web_proxy_blocked_domains"),
    }


# ---- アクセス制限（v1.51・owner 専用） ----
# IPブロックリストと公開／非公開の切替、個人アカウント例外の設定。
# 正は Worker KV の site_config で、ここは検証して中継するだけ。
# ブロック対象IPの平文はこの owner 専用経路でだけ扱い、公開の
# /api/site-settings にはハッシュだけが載る（core.py 参照）。

def _access_control_worker_error(status: int, result: dict, fallback: str):
    if status == 404 and result.get("error") == "not_found":
        return JSONResponse(
            {"ok": False, "message": "アクセス制限はまだ準備中です（認証サーバーの対応待ち）"},
            status_code=503,
        )
    if status == 400:
        return JSONResponse(
            {"ok": False, "message": result.get("error") or "設定が正しくありません"},
            status_code=400,
        )
    if status == 502:
        return JSONResponse({"ok": False, "message": "認証サーバーに接続できませんでした"}, status_code=502)
    return JSONResponse({"ok": False, "message": fallback}, status_code=status)


@router.get("/api/owner/access-control")
async def api_owner_access_control(request: Request):
    """現在の公開状態・ブロック中IP一覧・個人アカウント例外を返す。"""
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    status, result = await _worker_get("/api/owner/access-control", {"token": token})
    if status != 200 or not result.get("ok"):
        return _access_control_worker_error(status, result, "アクセス制限の読み込みに失敗しました")
    return {
        "ok": True,
        "site_public": result.get("site_public") is not False,
        "blocked_ips": result.get("blocked_ips") or [],
        "ip_block_personal_exempt": result.get("ip_block_personal_exempt") is True,
    }


@router.post("/api/owner/access-control")
async def api_owner_access_control_update(request: Request):
    """公開／非公開の切替、IPブロックの追加・解除、個人アカウント例外の切替。
    変更した項目だけを送る。自動で誰かをブロックする挙動はなく、手動のみ。"""
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    payload: dict = {"token": token}
    if "site_public" in data:
        if not isinstance(data["site_public"], bool):
            return JSONResponse({"ok": False, "message": "公開状態の設定が正しくありません"}, status_code=400)
        payload["site_public"] = data["site_public"]
    if "ip_block_personal_exempt" in data:
        if not isinstance(data["ip_block_personal_exempt"], bool):
            return JSONResponse({"ok": False, "message": "個人アカウント例外の設定が正しくありません"}, status_code=400)
        payload["ip_block_personal_exempt"] = data["ip_block_personal_exempt"]
    if "add_blocked_ip" in data:
        add = data["add_blocked_ip"]
        if not isinstance(add, dict):
            return JSONResponse({"ok": False, "message": "IPアドレスが正しくありません"}, status_code=400)
        normalized = core.normalize_block_target(add.get("ip"))
        if normalized is None:
            return JSONResponse(
                {"ok": False, "message": "IPアドレス／範囲の形式が正しくありません（例：203.0.113.10、203.0.113.0/24、203.0.113.）"},
                status_code=400,
            )
        note = add.get("note") or ""
        if not isinstance(note, str) or len(note) > 100:
            return JSONResponse({"ok": False, "message": "メモは100文字までで入力してください"}, status_code=400)
        payload["add_blocked_ip"] = {"ip": normalized, "note": note.strip()}
    if "remove_blocked_ip" in data:
        normalized = core.normalize_block_target(data.get("remove_blocked_ip"))
        if normalized is None:
            return JSONResponse({"ok": False, "message": "IPアドレス／範囲の形式が正しくありません"}, status_code=400)
        payload["remove_blocked_ip"] = normalized
    if len(payload) == 1:
        return JSONResponse({"ok": False, "message": "変更する項目がありません"}, status_code=400)
    status, result = await _worker_post("/api/owner/access-control", payload)
    if status != 200 or not result.get("ok"):
        return _access_control_worker_error(status, result, "アクセス制限の変更に失敗しました")
    # 変更をこのプロセスへすぐ反映させる（60秒キャッシュの待ちをなくす）。
    _reset_site_settings_cache()
    return {
        "ok": True,
        "site_public": result.get("site_public") is not False,
        "blocked_ips": result.get("blocked_ips") or [],
        "ip_block_personal_exempt": result.get("ip_block_personal_exempt") is True,
    }


@router.get("/api/owner/stats")
async def api_owner_stats(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    settings = await core.get_site_settings()
    return {"ok": True, "total_access": settings.get("total_access") or 0}


# ---- 帯域の使用量（v1.40・owner 専用） ----
# Render の API キーなしで Render 側の月合計は取れないため、このサーバーが
# 起動から実際に送った量を数えて表示する。動画の本体は 302 で供給元へ
# 直接飛ばすため数えず、静的ファイルの直接送信分も含まない。
# 起動からの量は再起動すると 0 から数え直すが、v1.47 からは当月の累積を
# Cloudflare KV に記録して引き継ぐため、月次累積（monthly）は再起動を
# またいで継続する（正確な月合計は Render の管理画面）。

@router.get("/api/owner/bandwidth")
async def api_owner_bandwidth(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    # v1.47: 表示前に月次累積の読み戻し・記録を最新化する（失敗しても無視）。
    await core._maintain_bandwidth_usage()
    bw = core.BANDWIDTH
    total = int(bw.get("bytes") or 0)
    limit = int(core.BANDWIDTH_FREE_LIMIT_BYTES)
    by_path = dict(bw.get("by_path") or {})
    top = sorted(by_path.items(), key=lambda kv: kv[1].get("bytes", 0), reverse=True)[:8]
    # v1.46 自動帯域ガードの状態：起動からのペースを月間に換算した推定と、
    # ガードが今まさに発動しているかどうかを owner が確認できるようにする。
    settings = await core.get_site_settings()
    pace = core.estimate_bandwidth_pace()
    guard = core._clean_bandwidth_guard(settings.get("bandwidth_guard"))
    return {
        "ok": True,
        "bytes": total,
        "requests": int(bw.get("requests") or 0),
        "since": core.BANDWIDTH_STARTED_ISO,
        "free_limit_bytes": limit,
        "percent_of_free_limit": round(total / limit * 100, 2) if limit else None,
        "by_path": [{"path": path, "bytes": int(v.get("bytes") or 0), "requests": int(v.get("requests") or 0)} for path, v in top],
        "pace": {
            "elapsed_seconds": pace["elapsed_seconds"],
            "sample_ready": pace["sample_ready"],
            "projected_monthly_bytes": pace["projected_monthly_bytes"],
        },
        # v1.47: 当月（JST）の累積。KV に記録済み分＋このプロセスの未記録分。
        # persisted が False の間は KV の読み戻しが済んでおらず、
        # このプロセスが送った分だけの暫定値。
        "monthly": {
            "month": pace["month"],
            "bytes": pace["monthly_bytes"],
            "requests": pace["monthly_requests"],
            "persisted": pace["monthly_persisted"],
        },
        "bandwidth_guard": {
            "enabled": guard["enabled"],
            "monthly_budget_mb": guard["monthly_budget_mb"],
            "active": core.guard_wants_limited(settings, pace),
            "effective_mode": core.effective_bandwidth_mode(settings.get("bandwidth_mode") or "normal", settings, pace),
        },
        "note": "このサーバーが起動から送った量（圧縮前）と、今月（JST）の累積です。月次累積は Cloudflare KV に記録され、再起動しても引き継がれます。動画の本体は供給元へ直接飛ばすため数えていません。正確な月合計は Render の管理画面で確認してください。月間ペースは起動からの平均と当月累積の両方から推定し、サンプルが6時間分たまるまでは判定に使いません。",
    }


# ---- 診断情報（v1.63・owner 専用＋環境変数ゲート） ----
# 環境変数 YT_META_DEBUG=1 のときだけ応答する診断エンドポイント。
# 既定（未設定）では 404 を返し、存在自体を見せない。owner でない場合は 403。
# キャッシュの中身・visitorId・URL・トークン等の内部情報は出さない。
# 出すのは件数・合計・設定の有無だけ（キャッシュ統計・フォールバック状態）。

@router.get("/api/owner/meta-stats")
async def api_owner_meta_stats(request: Request):
    if os.environ.get("YT_META_DEBUG") != "1":
        return JSONResponse({"ok": False, "message": "not found"}, status_code=404)
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    settings = await core.get_site_settings()
    bw = core.BANDWIDTH
    worker_stats = {}
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if token:
        status, result = await _worker_get("/api/stats/cache", {"token": token})
        if status == 200 and result.get("ok"):
            worker_stats = result.get("stats") or {}
    return {
        "ok": True,
        "version": core.DISPLAY_VERSION,
        "since": core.BANDWIDTH_STARTED_ISO,
        "bandwidth": {
            "bytes": int(bw.get("bytes") or 0),
            "requests": int(bw.get("requests") or 0),
            "free_limit_bytes": int(core.BANDWIDTH_FREE_LIMIT_BYTES),
        },
        "worker_cache_stats": worker_stats,
        "memory_caches": {
            "innertube_continuations": len(getattr(core, "_innertube_cont_cache", {}) or {}),
        },
        "fallback": {
            "companion_configured": bool(os.environ.get("COMPANION_BASE_URL")),
            "companion2_configured": bool(os.environ.get("COMPANION_BASE_URL2")),
            "gas_configured": bool(os.environ.get("GAS_INNERTUBE_URL")),
        },
        "site": {
            "emergency": bool(settings.get("emergency")),
            "bandwidth_mode": settings.get("bandwidth_mode"),
        },
        # v1.85: 休眠設計（Orange Pi移行準備）の有効化状態と、旧形式Cookie
        # 移行期限までの残りを owner 診断で確認できるようにする。
        # 出すのは設定の有無（真偽）と期限だけで、値そのものは出さない。
        "dormant": {
            "gateway_configured": bool((os.environ.get("PROXY_TARGET_URL") or "").strip()),
            "storage_configured": bool((os.environ.get("STORAGE_DIR") or "").strip()),
            "web_proxy_configured": bool((os.environ.get("WEB_PROXY_SERVICE_URL") or "").strip())
            and bool((os.environ.get("WEB_PROXY_TOKEN_SECRET") or "").strip()),
        },
        "legacy_cookie": {
            "until_epoch": core._legacy_cookie_until(),
            "days_left": max(0, int((core._legacy_cookie_until() - time.time()) // 86400)),
        },
    }


# ---- キャッシュのヒット率と削除（v1.28・owner 専用） ----
# Worker が数えた HIT／MISS と保存中の件数を owner だけが読める。
# 削除は Worker の KV（動画情報・プレイヤー・検索の3種類）を全部消す。

@router.get("/api/owner/cache-stats")
async def api_owner_cache_stats(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    status, result = await _worker_get("/api/stats/cache", {"token": token})
    if status != 200 or not result.get("ok"):
        message = "認証サーバーに接続できませんでした" if status == 502 else "キャッシュの状態を読み込めませんでした"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    return {"ok": True, "stats": result.get("stats") or {}, "entries": result.get("entries") or {}}


@router.post("/api/owner/cache/clear")
async def api_owner_cache_clear(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    status, result = await _worker_post("/api/owner/cache/clear", {"token": token})
    if status != 200 or not result.get("ok"):
        message = "認証サーバーに接続できませんでした" if status == 502 else "キャッシュの削除に失敗しました"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    return {"ok": True, "deleted": result.get("deleted") or {}, "total": result.get("total") or 0}


# ---- 要望送信機能（v1.25） ----
# 要望はブラウザから直接 Worker へ送られ、KV に保存される。
# 一覧・返信・既読は owner だけがここ（設定の owner 欄）から読める。
# free／VIP には見えない（送った人にも返信は見せない）。

def _valid_feedback_id(value) -> bool:
    """要望レコードの id 形式（`<時刻ミリ秒>:<乱数8桁>`）かどうか。"""
    import re
    return isinstance(value, str) and re.fullmatch(r"[0-9]+:[0-9a-f]{8}", value) is not None


@router.get("/api/owner/feedback")
async def api_owner_feedback(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    status, result = await _worker_get("/api/owner/feedback", {"token": token})
    if status != 200 or not result.get("ok"):
        message = "認証サーバーに接続できませんでした" if status == 502 else "要望の読み込みに失敗しました"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    return {"ok": True, "items": result.get("items") or []}


@router.post("/api/owner/feedback/reply")
async def api_owner_feedback_reply(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    feedback_id = data.get("id")
    reply = _str_field(data, "reply")
    if not _valid_feedback_id(feedback_id) or not reply or len(reply) > 1000:
        return JSONResponse({"ok": False, "message": "返信は1〜1000文字で入力してください"}, status_code=400)
    status, result = await _worker_post(
        "/api/owner/feedback/reply",
        {"token": token, "id": feedback_id, "reply": reply},
    )
    if status != 200 or not result.get("ok"):
        message = "認証サーバーに接続できませんでした" if status == 502 else "返信に失敗しました"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    return {"ok": True}


@router.post("/api/owner/feedback/read")
async def api_owner_feedback_read(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    feedback_id = data.get("id")
    if not _valid_feedback_id(feedback_id):
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    status, result = await _worker_post(
        "/api/owner/feedback/read",
        {"token": token, "id": feedback_id},
    )
    if status != 200 or not result.get("ok"):
        message = "認証サーバーに接続できませんでした" if status == 502 else "既読に失敗しました"
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    return {"ok": True}


# ---------------------------------------------------------------------------
# チャット管理（v2.54・owner 専用）
# チャットの閉鎖・写真許可・連投間隔・保持件数・お知らせ文の設定と、
# メッセージの個別削除・全削除。実データは Worker の KV にあり、
# ここは owner 認証を確認して中継するだけ。
# ---------------------------------------------------------------------------

def _valid_chat_message_id(value) -> bool:
    """チャットメッセージ id の形式（`<時刻ミリ秒>:<乱数>`）かどうか。"""
    import re
    return isinstance(value, str) and re.fullmatch(
        r"[0-9]{1,16}:[A-Za-z0-9_-]{1,32}", value) is not None


def _chat_worker_error(status: int, fallback: str):
    message = "認証サーバーに接続できませんでした" if status == 502 else fallback
    return JSONResponse({"ok": False, "message": message}, status_code=status)


@router.get("/api/owner/chat")
async def api_owner_chat(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    status, result = await _worker_get("/api/owner/chat", {"token": token})
    if status != 200 or not result.get("ok"):
        return _chat_worker_error(status, "チャット状態の読み込みに失敗しました")
    return {
        "ok": True,
        "config": result.get("config") or {},
        "count": result.get("count") or 0,
        "messages": result.get("messages") or [],
    }


@router.post("/api/owner/chat/config")
async def api_owner_chat_config(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    payload = {"token": token}
    if isinstance(data.get("closed"), bool):
        payload["closed"] = data["closed"]
    if isinstance(data.get("imagesAllowed"), bool):
        payload["imagesAllowed"] = data["imagesAllowed"]
    # v2.58: 投稿の一時停止・最低ロール・投稿禁止一覧・固定解除。
    if isinstance(data.get("readOnly"), bool):
        payload["readOnly"] = data["readOnly"]
    if data.get("postRole") in ("free", "vip", "owner"):
        payload["postRole"] = data["postRole"]
    if isinstance(data.get("mutedNames"), list):
        payload["mutedNames"] = [
            name[:20] for name in data["mutedNames"]
            if isinstance(name, str) and name.strip()
        ][:100]
    if data.get("pinned") is None and "pinned" in data:
        payload["pinned"] = None
    for key in ("rateSeconds", "keepMessages"):
        value = data.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            payload[key] = value
    if isinstance(data.get("notice"), str):
        payload["notice"] = data["notice"][:200]
    status, result = await _worker_post("/api/owner/chat/config", payload)
    if status != 200 or not result.get("ok"):
        return _chat_worker_error(status, "チャット設定の保存に失敗しました")
    return {"ok": True, "config": result.get("config") or {}}


@router.post("/api/owner/chat/delete")
async def api_owner_chat_delete(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    if not _valid_chat_message_id(data.get("id")):
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    status, result = await _worker_post(
        "/api/owner/chat/delete", {"token": token, "id": data["id"]})
    if status != 200 or not result.get("ok"):
        return _chat_worker_error(status, "メッセージの削除に失敗しました")
    return {"ok": True, "deleted": bool(result.get("deleted"))}


@router.post("/api/owner/chat/clear")
async def api_owner_chat_clear(request: Request):
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    status, result = await _worker_post("/api/owner/chat/clear", {"token": token})
    if status != 200 or not result.get("ok"):
        return _chat_worker_error(status, "メッセージの全削除に失敗しました")
    return {"ok": True}


async def _owner_chat_body(request: Request):
    """owner 認証と JSON ボディ取得をまとめる。(token, data, error) を返す。"""
    if not await is_owner(request):
        return None, None, JSONResponse(
            {"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return None, None, JSONResponse(
            {"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return None, None, JSONResponse(
            {"ok": False, "message": "リクエストが無効です"}, status_code=400)
    return token, data, None


@router.post("/api/owner/chat/pin")
async def api_owner_chat_pin(request: Request):
    """メッセージの固定／解除（v2.58・owner 専用）。id が null なら解除。"""
    token, data, error = await _owner_chat_body(request)
    if error is not None:
        return error
    if data.get("id") is not None and not _valid_chat_message_id(data.get("id")):
        return JSONResponse(
            {"ok": False, "message": "リクエストが無効です"}, status_code=400)
    status, result = await _worker_post(
        "/api/owner/chat/pin", {"token": token, "id": data.get("id")})
    if status != 200 or not result.get("ok"):
        message = ("そのメッセージは見つかりませんでした"
                   if result.get("error") == "not_found"
                   else "写真だけの投稿は固定できません"
                   if result.get("error") == "pin_text_only"
                   else "固定の変更に失敗しました")
        return _chat_worker_error(status, message)
    return {"ok": True, "config": result.get("config") or {}}


@router.post("/api/owner/chat/mute")
async def api_owner_chat_mute(request: Request):
    """表示名の投稿禁止／解除（v2.58・owner 専用）。"""
    token, data, error = await _owner_chat_body(request)
    if error is not None:
        return error
    name = data.get("name")
    if (not isinstance(name, str) or not name.strip() or len(name) > 20
            or not isinstance(data.get("muted"), bool)):
        return JSONResponse(
            {"ok": False, "message": "リクエストが無効です"}, status_code=400)
    status, result = await _worker_post(
        "/api/owner/chat/mute",
        {"token": token, "name": name.strip(), "muted": data["muted"]})
    if status != 200 or not result.get("ok"):
        return _chat_worker_error(status, "投稿禁止の変更に失敗しました")
    return {"ok": True, "config": result.get("config") or {}}


# ---------------------------------------------------------------------------
# 個人ユーザー管理（v1.78・owner 専用）
# owner が使う人ごとに個人パスワードを発行し、レベル（0=一般 / 1=VIP /
# 2=プレミアム）を選べる。実データ（名前・レベル・パスワードのハッシュ・
# 活動記録）は Worker の KV にだけあり、このサーバーは中継するだけ。
# パスワードは owner が任意指定でき（v1.76追記・4〜64文字、空欄なら Worker が
# 生成）、作成・再発行の応答で一度だけ返ってくる。共有合言葉・ログイン
# パスワード・他ユーザーのパスワードと衝突する指定は拒否する。
# ここでは表示のためにそのまま返すだけで、保存もログ出力もしない。
# Worker が個人ユーザー API に未対応（404・error "not_found"）の間は
# 503「準備中」を返し、従来機能には一切影響しない。
# 仕様と Worker 側の実装は cloudflare-worker/USERS_API_SPEC.md。
# ---------------------------------------------------------------------------

_USER_NOT_READY = "個人ユーザーはまだ準備中です（認証サーバーの対応待ち）"


def _valid_user_id(value) -> bool:
    """個人ユーザー ID の形式（英数字と _- のみ・64文字まで）。"""
    import re

    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value) is not None


def _valid_user_name(value) -> bool:
    """個人ユーザーの表示名（1〜32文字）。"""
    return isinstance(value, str) and 1 <= len(value.strip()) <= 32


def _users_worker_error(status: int, result: dict, fallback: str):
    """Worker の個人ユーザー API のエラーを利用者向け応答に変換する。"""
    if status == 404 and result.get("error") == "not_found":
        return JSONResponse({"ok": False, "message": _USER_NOT_READY}, status_code=503)
    if status == 404:
        return JSONResponse({"ok": False, "message": "ユーザーが見つかりません"}, status_code=404)
    if status == 502:
        return JSONResponse({"ok": False, "message": "認証サーバーに接続できませんでした"}, status_code=502)
    # v1.76追記: 任意指定パスワードの検証エラー（Worker 側が正）。
    password_messages = {
        "password_too_short": "パスワードは4文字以上で入力してください（空欄なら自動生成します）",
        "password_too_long": "パスワードは64文字以内で入力してください",
        "password_conflict": "そのパスワードは既に使われているため使えません。別のものにしてください",
        "invalid_password": "パスワードの入力が正しくありません",
    }
    message = password_messages.get(result.get("error"))
    if message:
        return JSONResponse({"ok": False, "message": message}, status_code=status)
    return JSONResponse({"ok": False, "message": fallback}, status_code=status)


def _custom_user_password(data: dict):
    """任意指定の個人パスワードを取り出す（v1.76追記）。

    戻り値: (password, error_response)。password が None なら未指定・空欄で
    Worker が自動生成する。指定があれば前後空白を取り除く（ログイン側も
    前後空白を除去して照合するため扱いを一致させる）。長さは 4〜64 文字。
    環境変数のログインパスワード・変更直後のログインハッシュとの衝突は
    ここで弾く（Worker が知らない値のため）。共有合言葉・他ユーザーとの
    衝突は Worker 側でハッシュ比較して弾く。平文は保存もログ出力もしない。
    """
    import hmac

    if "password" not in data or data.get("password") is None:
        return None, None
    raw = data.get("password")
    if not isinstance(raw, str):
        return None, JSONResponse(
            {"ok": False, "message": "パスワードの入力が正しくありません"}, status_code=400
        )
    password = raw.strip()
    if not password:
        return None, None
    if len(password) < 4:
        return None, JSONResponse(
            {"ok": False, "message": "パスワードは4文字以上で入力してください（空欄なら自動生成します）"},
            status_code=400,
        )
    if len(password) > 64:
        return None, JSONResponse(
            {"ok": False, "message": "パスワードは64文字以内で入力してください"}, status_code=400
        )
    env_password = os.environ.get("LOGIN_PASSWORD")
    remembered = core.get_login_password_hash()
    if (env_password and hmac.compare_digest(password, env_password)) or (
        remembered and hmac.compare_digest(_sha256_hex(password), remembered)
    ):
        return None, JSONResponse(
            {"ok": False, "message": "そのパスワードは既に使われているため使えません。別のものにしてください"},
            status_code=409,
        )
    return password, None


@router.get("/api/owner/users")
async def api_owner_users(request: Request):
    """個人ユーザーの一覧（レベル・最終ログイン・ログイン回数・今日の視聴回数）。"""
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    status, result = await _worker_get("/api/owner/users", {"token": token})
    if status != 200 or not result.get("ok"):
        return _users_worker_error(status, result, "ユーザー一覧の読み込みに失敗しました")
    return {"ok": True, "users": result.get("users") or []}


@router.post("/api/owner/users")
async def api_owner_users_create(request: Request):
    """個人ユーザーを作る。パスワードは任意指定でき、空欄なら Worker が
    生成する。どちらもこの応答で一度だけ返す（owner はその場で本人に渡す）。"""
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    from routers.users import valid_level

    name = _str_field(data, "name")
    level = data.get("level")
    if not _valid_user_name(name):
        return JSONResponse({"ok": False, "message": "名前は1〜32文字で入力してください"}, status_code=400)
    if not valid_level(level):
        return JSONResponse({"ok": False, "message": "レベルが正しくありません"}, status_code=400)
    password, error = _custom_user_password(data)
    if error is not None:
        return error
    payload: dict = {"token": token, "name": name, "level": level}
    if password is not None:
        payload["password"] = password
    status, result = await _worker_post("/api/owner/users", payload)
    if status != 200 or not result.get("ok"):
        return _users_worker_error(status, result, "ユーザーの作成に失敗しました")
    return {"ok": True, "user": result.get("user"), "password": result.get("password")}


@router.post("/api/owner/users/update")
async def api_owner_users_update(request: Request):
    """個人ユーザーのレベル変更・利用停止／再開。"""
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    from routers.users import clear_user_verify_cache, valid_level

    user_id = data.get("id")
    if not _valid_user_id(user_id):
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    payload: dict = {"token": token, "id": user_id}
    if "level" in data:
        if not valid_level(data["level"]):
            return JSONResponse({"ok": False, "message": "レベルが正しくありません"}, status_code=400)
        payload["level"] = data["level"]
    if "disabled" in data:
        if not isinstance(data["disabled"], bool):
            return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
        payload["disabled"] = data["disabled"]
    if len(payload) == 2:
        return JSONResponse({"ok": False, "message": "変更する項目がありません"}, status_code=400)
    status, result = await _worker_post("/api/owner/users/update", payload)
    if status != 200 or not result.get("ok"):
        return _users_worker_error(status, result, "ユーザーの変更に失敗しました")
    # 停止・レベル変更をこのプロセスの検証キャッシュへすぐ反映させる。
    clear_user_verify_cache()
    return {"ok": True, "user": result.get("user")}


@router.post("/api/owner/users/revoke")
async def api_owner_users_revoke(request: Request):
    """個人ユーザーの個別ログアウト。その人のトークンだけを無効化し、
    他の利用者には影響しない（全体の一括強制ログアウトとは別）。"""
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    from routers.users import clear_user_verify_cache

    user_id = data.get("id")
    if not _valid_user_id(user_id):
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    status, result = await _worker_post(
        "/api/owner/users/revoke", {"token": token, "id": user_id}
    )
    if status != 200 or not result.get("ok"):
        return _users_worker_error(status, result, "ログアウトに失敗しました")
    clear_user_verify_cache()
    return {"ok": True, "revoked": result.get("revoked", 0)}


@router.post("/api/owner/users/reset-password")
async def api_owner_users_reset_password(request: Request):
    """個人パスワードの再発行。新しいパスワードは任意指定でき、空欄なら
    Worker が生成する。どちらもこの応答で一度だけ返し、その人の既存
    トークンはすべて無効化される（Worker 側）。"""
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    from routers.users import clear_user_verify_cache

    user_id = data.get("id")
    if not _valid_user_id(user_id):
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    password, error = _custom_user_password(data)
    if error is not None:
        return error
    payload = {"token": token, "id": user_id}
    if password is not None:
        payload["password"] = password
    status, result = await _worker_post("/api/owner/users/reset-password", payload)
    if status != 200 or not result.get("ok"):
        return _users_worker_error(status, result, "パスワードの再発行に失敗しました")
    clear_user_verify_cache()
    return {"ok": True, "password": result.get("password")}


@router.post("/api/owner/users/delete")
async def api_owner_users_delete(request: Request):
    """個人ユーザーの削除。レコード・その人の全トークン・視聴／DL回数
    カウンタを Worker 側で消す。削除後はログインできず、既存セッションも
    無効になる。owner 自身や共有合言葉には影響しない。取り消し不可。"""
    if not await is_owner(request):
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    token = request.cookies.get(OWNER_COOKIE_NAME)
    if not token:
        return JSONResponse({"ok": False, "message": "owner 専用です"}, status_code=403)
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    from routers.users import clear_user_verify_cache

    user_id = data.get("id")
    if not _valid_user_id(user_id):
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    status, result = await _worker_post(
        "/api/owner/users/delete", {"token": token, "id": user_id}
    )
    if status != 200 or not result.get("ok"):
        return _users_worker_error(status, result, "ユーザーの削除に失敗しました")
    # 削除をこのプロセスの検証キャッシュへすぐ反映させる（Cookie が
    # 残っていても次回検証で弾かれるように）。
    clear_user_verify_cache()
    return {"ok": True, "deleted": True, "revoked": result.get("revoked", 0)}


# ---------------------------------------------------------------------------
# 要望の送信（中継・v1.30）
# ブラウザはまず Worker（workers.dev）へ直接送る。学校のフィルタなどで
# workers.dev へ届かない環境では通信エラーになるため、その場合だけ同じ
# オリジン（Render）経由でここへ送り、ここから Worker へ転送する。
# 1件数百バイトで、帯域への影響はほぼない。中継にも 1IP あたり 1時間 5件の
# 制限をかける（Worker 側の制限と同じ数）。
# ---------------------------------------------------------------------------

_FEEDBACK_RELAY_RATE: dict[str, list[float]] = {}
_FEEDBACK_RELAY_LIMIT = 5
_FEEDBACK_RELAY_WINDOW = 3600.0


def _client_ip(request: Request) -> str:
    return core.client_ip_from(request)


def _relay_rate_ok(ip: str) -> bool:
    now = time.time()
    if len(_FEEDBACK_RELAY_RATE) > 1000:
        for stale in [k for k, v in _FEEDBACK_RELAY_RATE.items()
                      if not v or now - v[-1] >= _FEEDBACK_RELAY_WINDOW]:
            del _FEEDBACK_RELAY_RATE[stale]
        if len(_FEEDBACK_RELAY_RATE) > 1000:
            _FEEDBACK_RELAY_RATE.clear()
    hits = [t for t in _FEEDBACK_RELAY_RATE.get(ip, []) if now - t < _FEEDBACK_RELAY_WINDOW]
    if len(hits) >= _FEEDBACK_RELAY_LIMIT:
        return False
    hits.append(now)
    _FEEDBACK_RELAY_RATE[ip] = hits
    return True


# v1.59 (n7): GET は POST 専用。405 を返す（404 ではなく）。
@router.get("/api/feedback")
async def api_feedback_get():
    return JSONResponse({"ok": False, "error": "method_not_allowed"}, status_code=405, headers={"Cache-Control": "no-store"})


@router.post("/api/feedback")
async def api_feedback_relay(request: Request):
    """要望を Worker へ中継する（公開・ログイン不要）。
    ブラウザから Worker へ直接届かない環境のための予備ルート。"""
    try:
        data = await request.json()
        if not isinstance(data, dict):
            data = {}
    except Exception:
        return JSONResponse({"ok": False, "message": "リクエストが無効です"}, status_code=400)
    text = _str_field(data, "text")
    if not text or len(text) > 1000:
        return JSONResponse({"ok": False, "message": "要望は1〜1000文字で入力してください"}, status_code=400)
    ip = _client_ip(request)
    if not _relay_rate_ok(ip):
        return JSONResponse({"ok": False, "message": "しばらく時間をおいてからもう一度お試しください"}, status_code=429)
    client = await core.get_client()
    try:
        resp = await client.post(
            f"{WORKER_BASE_URL}/api/feedback",
            json={"text": text},
            headers={"X-Forwarded-For": ip},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        try:
            result = resp.json()
        except Exception:
            result = {"ok": False, "error": "invalid_response"}
        if not isinstance(result, dict):
            result = {"ok": False}
        return JSONResponse(result, status_code=resp.status_code)
    except Exception:
        return JSONResponse({"ok": False, "message": "認証サーバーに接続できませんでした"}, status_code=502)


@router.get("/api/site-settings")
async def api_site_settings(request: Request):
    settings = await core.get_site_settings()
    manual_mode = settings.get("bandwidth_mode") or "normal"
    # v1.46: bandwidth_mode は実効値（自動帯域ガードで節約に倒れた場合は
    # limited）を返す。前端（動画情報の取得・プリフェッチの判定）は今まで
    # 通り bandwidth_mode だけを見れば、ガード発動中も節約動作になる。
    # 手動で選んだ値は bandwidth_mode_manual に併記する（設定画面の表示用）。
    pace = core.estimate_bandwidth_pace()
    guard = core._clean_bandwidth_guard(settings.get("bandwidth_guard"))
    return {
        "ok": True,
        "bandwidth_mode": core.effective_bandwidth_mode(manual_mode, settings, pace),
        "bandwidth_mode_manual": manual_mode,
        "bandwidth_guard": guard,
        "bandwidth_guard_active": core.guard_wants_limited(settings, pace),
        "wallpaper": settings.get("wallpaper"),
        "total_access": settings.get("total_access") or 0,
        "thumb_quality": settings.get("thumb_quality") or "standard",
        "announcement": settings.get("announcement") or {"text": "", "enabled": False},
        "search_priority": settings.get("search_priority") or ["self", "worker"],
        "emergency": settings.get("emergency") is True,
        "ttl": settings.get("ttl") or {"videoinfo_hours": 24, "search_hours": 1, "thumb_max_age": 86400},
        # v1.51: 公開状態だけは公開情報として返す。ブロック対象IP（平文も
        # ハッシュも）はここには出さない。
        "site_public": settings.get("site_public") is not False,
        # v1.63 Webプロキシ別サービスのトグル状態（有効かどうかだけ）。
        "web_proxy_enabled": settings.get("web_proxy_enabled") is True,
    }
