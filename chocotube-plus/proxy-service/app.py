"""Webプロキシ別サービス（Scramjet + Bare v3 / HTTPのみ）。

本体サイト（abehiroshi-cheap）とは別ドメインで動く独立サービス。
本体が発行した短寿命の署名付きトークン（token_auth.py 参照）を持つ
VIP以上（VIP/SVIP/owner）だけが閲覧ページ・静的ファイル・/bare/v3/ を使える。
トークンなし・期限切れ・レベル不足は全て拒否し、オープンプロキシに
ならない。PROXY_TOKEN_SECRET 未設定時は認証が一切通らない（休眠状態）。

学校iPad環境ではWebSocketが使えないため、通信はHTTPのみの
Bare v3 プロトコル（bare.py の自前実装）を使う。

環境変数:
- PROXY_TOKEN_SECRET : 本体と共通の共有シークレット（必須）
- MAIN_SITE_URL      : 本体サイトのURL（既定 https://abehiroshi-cheap.onrender.com）
- BARE_BANDWIDTH_KBPS / BARE_CONCURRENCY / BARE_MAX_RESPONSE_MB /
  BARE_MONTHLY_MAX_MB : 帯域・接続制限（詳細は bare.py）

Pi 移行時もこのサービスをそのまま Pi 上で常駐させ、本体側の
WEB_PROXY_SERVICE_URL を差し替えるだけでよい。
"""

from __future__ import annotations

import hmac
import ipaddress
import logging
import os
import time
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse

import aux_api
import bare
import token_auth

logger = logging.getLogger("web-proxy-service")

BASE_DIR = Path(__file__).resolve().parent
VENDOR_DIR = BASE_DIR / "static" / "vendor"
PAGE_PATH = BASE_DIR / "static" / "page.html"
COOKIE_NAME = "web_proxy_session"
DEFAULT_MAIN_SITE_URL = "https://abehiroshi-cheap.onrender.com"

_MEDIA_TYPES = {
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}


def _secret() -> str:
    return (os.environ.get("PROXY_TOKEN_SECRET") or "").strip()


def _main_site_url() -> str:
    raw = (os.environ.get("MAIN_SITE_URL") or "").strip().rstrip("/")
    if raw.startswith(("https://", "http://")):
        return raw
    return DEFAULT_MAIN_SITE_URL


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


# ── 認証 ─────────────────────────────────────────────────────────────

def _session_payload(cookies: dict) -> dict | None:
    return token_auth.verify_token(_secret(), cookies.get(COOKIE_NAME, ""), "session")


def _error_page(status: int, title: str, message: str) -> HTMLResponse:
    main_url = _main_site_url()
    html = f"""<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} | Webプロキシ</title>
<style>
body{{margin:0;background:#0b1220;color:#e5edf7;font-family:system-ui,sans-serif;
display:flex;min-height:100vh;align-items:center;justify-content:center}}
.card{{max-width:480px;padding:32px 28px;background:#111c30;border:1px solid #24365a;
border-radius:16px;margin:16px}}
h1{{font-size:20px;margin:0 0 12px}}p{{line-height:1.7;color:#b9c7dd}}
a.btn{{display:inline-block;margin:8px 8px 0 0;padding:10px 18px;border-radius:999px;
background:#0d9488;color:#fff;text-decoration:none;font-weight:600}}
a.sub{{background:transparent;border:1px solid #35507e;color:#cfe0f5}}
</style></head><body><div class="card">
<h1>{title}</h1><p>{message}</p>
<a class="btn" href="{main_url}/web-proxy">本体サイトで入り直す</a>
<a class="btn sub" href="{main_url}/">本体サイトへ戻る</a>
</div></body></html>"""
    return HTMLResponse(html, status_code=status,
                        headers={"Cache-Control": "no-store",
                                 "Referrer-Policy": "no-referrer"})


# /auth の試行レート制限（IPごと・10分で60回まで。学校NAT共有対策）。
_auth_failures: dict[str, list[float]] = {}


def _auth_rate_ok(ip: str) -> bool:
    now = time.time()
    hits = [t for t in _auth_failures.get(ip, []) if now - t < 600]
    _auth_failures[ip] = hits
    return len(hits) < 60


def _record_auth_failure(ip: str) -> None:
    _auth_failures.setdefault(ip, []).append(time.time())
    if len(_auth_failures) > 1000:
        # 全消しすると制限が一斉リセットされるため、期限切れだけ間引く。
        now = time.time()
        for key in [k for k, v in _auth_failures.items()
                    if not v or now - v[-1] >= 600]:
            del _auth_failures[key]


_TRUSTED_PROXY_NETWORKS = [
    ipaddress.ip_network(cidr) for cidr in (
        "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8",
        "169.254.0.0/16", "100.64.0.0/10", "fc00::/7", "fe80::/10", "::1/128",
    )
]


def _normalize_ip(raw: str) -> str:
    try:
        return str(ipaddress.ip_address((raw or "").strip()))
    except ValueError:
        return ""


def _client_ip(request: Request) -> str:
    """接続元IP。本体 v1.71 と同じ信頼境界で判定する。

    Render 前段経由だと request.client は前段プロキシのIPになり、
    全利用者で共有される。そのまま /auth の失敗制限キーにすると、
    誰かの期限切れリンク連打で全員が429になって入場できなくなる。
    前段経由のときだけ、偽装できない位置の転送ヘッダーを使う。"""
    peer = _normalize_ip(request.client.host if request.client else "")
    peer_is_proxy = bool(peer) and any(
        ipaddress.ip_address(peer) in net for net in _TRUSTED_PROXY_NETWORKS)
    if peer_is_proxy:
        cf_ip = _normalize_ip(request.headers.get("cf-connecting-ip") or "")
        if cf_ip:
            return cf_ip
        entries = [_normalize_ip(e) for e in
                   (request.headers.get("x-forwarded-for") or "").split(",")]
        entries = [e for e in entries if e]
        if len(entries) >= 2:
            return entries[-2]
        if entries:
            return entries[0]
    return peer or "unknown"


def _is_https(request: Request) -> bool:
    # x-forwarded-proto は "https, http" のように複数値になることがある。
    forwarded = (request.headers.get("x-forwarded-proto") or "")
    proto = forwarded.split(",")[0].strip() or request.url.scheme
    return proto == "https"


@app.get("/session/keepalive")
async def session_keepalive(request: Request):
    """閲覧中にセッションを延命する（60分で切れて見れなくなる対策）。

    有効なセッションがある場合だけ新しいセッションクッキーを発行する。
    切れている場合は401を返し、ページ側が入り直し案内を出す。"""
    payload = _session_payload(request.cookies)
    if payload is None:
        return JSONResponse({"ok": False, "error": "unauthorized"},
                            status_code=401,
                            headers={"Cache-Control": "no-store"})
    orig = payload.get("orig") or payload.get("iat") or int(time.time())
    if time.time() - orig > token_auth.SESSION_MAX_SECONDS:
        # 入り直しで本体側の資格（VIP以上・トグル）を再確認する。
        return JSONResponse({"ok": False, "error": "session_too_old"},
                            status_code=401,
                            headers={"Cache-Control": "no-store"})
    session = token_auth.issue_token(
        _secret(), "session", payload["level"], token_auth.SESSION_TTL_SECONDS,
        orig_iat=orig)
    response = JSONResponse({"ok": True},
                            headers={"Cache-Control": "no-store"})
    secure = _is_https(request)
    response.set_cookie(
        COOKIE_NAME, session,
        max_age=token_auth.SESSION_TTL_SECONDS,
        httponly=True, secure=secure, samesite="lax", path="/",
    )
    return response


@app.get("/healthz")
async def healthz():
    return JSONResponse(
        {"ok": True, "configured": bool(_secret()), "mode": "bare",
         "aux": aux_api.stats()},
        headers={"Cache-Control": "no-store"})


# ── 本体からの分散補助API（内部専用・許可リスト方式） ────────────────
# 本体サーバー間呼び出し専用。共有シークレットを定数時間比較し、
# 不一致・未設定は拒否する。任意URL取得は作らない（aux_api.py の
# 固定4種類のみ）。上流エラーは502を返し、本体側がローカル取得へ
# フォールバックする。

def _internal_authorized(request: Request) -> bool:
    secret = _secret()
    if not secret:
        return False
    provided = request.headers.get("x-internal-secret") or ""
    return hmac.compare_digest(provided, secret)


def _internal_reject(request: Request):
    if not _secret():
        return JSONResponse({"ok": False, "error": "not_configured"},
                            status_code=403,
                            headers={"Cache-Control": "no-store"})
    return JSONResponse({"ok": False, "error": "unauthorized"},
                        status_code=401,
                        headers={"Cache-Control": "no-store"})


async def _aux_response(request: Request, coro):
    if not _internal_authorized(request):
        coro.close()
        return _internal_reject(request)
    try:
        data = await coro
    except aux_api.AuxError:
        return JSONResponse({"ok": False, "error": "upstream_error"},
                            status_code=502,
                            headers={"Cache-Control": "no-store"})
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


@app.get("/internal/aux/stats")
async def internal_aux_stats(request: Request):
    if not _internal_authorized(request):
        return _internal_reject(request)
    return JSONResponse({"ok": True, "aux": aux_api.stats()},
                        headers={"Cache-Control": "no-store"})


@app.get("/internal/aux/sponsorblock/{video_id}")
async def internal_aux_sponsorblock(request: Request, video_id: str):
    if not _internal_authorized(request):
        return _internal_reject(request)
    if not aux_api.valid_video_id(video_id):
        return JSONResponse({"ok": False, "error": "invalid_video_id"},
                            status_code=400,
                            headers={"Cache-Control": "no-store"})
    return await _aux_response(request, aux_api.sponsorblock(video_id))


@app.get("/internal/aux/ryd/{video_id}")
async def internal_aux_ryd(request: Request, video_id: str):
    if not _internal_authorized(request):
        return _internal_reject(request)
    if not aux_api.valid_video_id(video_id):
        return JSONResponse({"ok": False, "error": "invalid_video_id"},
                            status_code=400,
                            headers={"Cache-Control": "no-store"})
    return await _aux_response(request, aux_api.ryd(video_id))


@app.get("/internal/aux/dearrow/{video_id}")
async def internal_aux_dearrow(request: Request, video_id: str):
    if not _internal_authorized(request):
        return _internal_reject(request)
    if not aux_api.valid_video_id(video_id):
        return JSONResponse({"ok": False, "error": "invalid_video_id"},
                            status_code=400,
                            headers={"Cache-Control": "no-store"})
    return await _aux_response(request, aux_api.dearrow(video_id))


@app.get("/internal/aux/suggestions")
async def internal_aux_suggestions(request: Request, q: str = ""):
    if not _internal_authorized(request):
        return _internal_reject(request)
    query = (q or "").strip()
    if not query or len(query) > 200:
        return JSONResponse({"ok": False, "error": "invalid_query"},
                            status_code=400,
                            headers={"Cache-Control": "no-store"})
    return await _aux_response(request, aux_api.suggestions(query))


# ブラウザが自動で取りに来るもの。無いとタブのアイコンが壊れ、
# コンソールに404が残るため、最小限のものを返す（認証不要・情報なし）。
_FAVICON_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
    '<rect width="64" height="64" rx="14" fill="#0d9488"/>'
    '<circle cx="32" cy="32" r="16" fill="none" stroke="#fff" stroke-width="5"/>'
    '<path d="M16 32h32M32 16c6 6 6 26 0 32M32 16c-6 6-6 26 0 32" '
    'fill="none" stroke="#fff" stroke-width="4"/></svg>'
)


@app.get("/favicon.ico")
async def favicon():
    from fastapi.responses import Response

    return Response(_FAVICON_SVG, media_type="image/svg+xml",
                    headers={"Cache-Control": "public, max-age=86400"})


@app.get("/apple-touch-icon.png")
@app.get("/apple-touch-icon-precomposed.png")
async def apple_touch_icon():
    # iOSがホーム画面追加時に自動で取りに来る。無いと404になる。
    icon = BASE_DIR / "static" / "icon-180.png"
    if icon.is_file():
        return FileResponse(
            icon, media_type="image/png",
            headers={"Cache-Control": "public, max-age=86400"})
    return await favicon()


@app.get("/robots.txt")
async def robots():
    from fastapi.responses import PlainTextResponse

    return PlainTextResponse("User-agent: *\nDisallow: /\n",
                             headers={"Cache-Control": "public, max-age=86400"})


@app.get("/usage")
async def usage(request: Request):
    """今月の転送量（閲覧ページの表示用）。セッション必須。"""
    if _session_payload(request.cookies) is None:
        return JSONResponse({"ok": False, "error": "unauthorized"},
                            status_code=401,
                            headers={"Cache-Control": "no-store"})
    return JSONResponse({"ok": True, **bare.limiter.usage()},
                        headers={"Cache-Control": "no-store"})


def _clean_target_url(raw: str) -> str:
    """入口から引き継ぐ閲覧先URLを検証する（長さ・制御文字のみ制限）。

    実際の正規化（検索ワード判定など）は閲覧ページ側で行う。ここでは
    リダイレクト先クエリへ安全に載せられる形だけを通す。"""
    text = (raw or "").strip()
    if not text or len(text) > 2048:
        return ""
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in text):
        return ""
    return text


@app.get("/auth")
async def auth(request: Request, token: str = "", u: str = ""):
    client_ip = _client_ip(request)
    if not _auth_rate_ok(client_ip):
        return _error_page(429, "試行回数が多すぎます",
                           "しばらく待ってから、本体サイトから入り直してください。")
    payload = token_auth.verify_token(_secret(), token, "entry")
    if payload is None:
        _record_auth_failure(client_ip)
        return _error_page(
            401, "入場できませんでした",
            "リンクの有効期限が切れているか、権限がありません。"
            "本体サイトから入り直すと、新しいリンクが発行されます。")
    session = token_auth.issue_token(
        _secret(), "session", payload["level"], token_auth.SESSION_TTL_SECONDS,
        orig_iat=int(time.time()))
    target = _clean_target_url(u)
    dest = "/"
    if target:
        from urllib.parse import quote
        dest = "/?u=" + quote(target, safe="")
    response = RedirectResponse(url=dest, status_code=302)
    secure = _is_https(request)
    response.set_cookie(
        COOKIE_NAME, session,
        max_age=token_auth.SESSION_TTL_SECONDS,
        httponly=True, secure=secure, samesite="lax", path="/",
    )
    response.headers["Cache-Control"] = "no-store"
    # トークン付きURLがRefererで漏れないようにする。
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


@app.get("/")
async def index(request: Request):
    if _session_payload(request.cookies) is None:
        return _error_page(
            401, "ログインが必要です",
            "このページは本体サイトのVIP以上向け機能です。"
            "本体サイトから入ってください。セッションが切れた場合も、"
            "本体サイトから入り直すと再発行されます。")
    try:
        html = PAGE_PATH.read_text(encoding="utf-8")
    except OSError:
        return _error_page(500, "ページを読み込めませんでした",
                           "サーバー側の問題です。本体サイトへ戻ってください。")
    html = html.replace("__MAIN_SITE_URL__", _main_site_url())
    return HTMLResponse(html, headers={"Cache-Control": "no-store",
                                       "Referrer-Policy": "no-referrer"})


# v2: keepalive応答とルーティング自己診断を追加。内容が変わることで
# 旧方式（Wisp時代）のSWが残っているブラウザでも更新が走る。
_SW_JS = """// web-proxy service worker v2
importScripts("/static/vendor/controller/controller.sw.js");
self.addEventListener("fetch", (event) => {
  if ($scramjetController.shouldRoute(event)) {
    event.respondWith($scramjetController.route(event));
  }
});
self.addEventListener("message", (event) => {
  const data = event.data;
  if (data === "keepalive") return; // アイドル終了を防ぐための生存信号
  if (data && typeof data === "object" && typeof data.sjCheckPrefix === "string") {
    let ok = false;
    try {
      ok = $scramjetController.shouldRoute({
        request: { url: self.location.origin + data.sjCheckPrefix + "check" },
      });
    } catch (e) { ok = false; }
    if (event.ports && event.ports[0]) event.ports[0].postMessage({ sjRouteOk: ok });
  }
});
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
"""


@app.get("/sw.js")
async def service_worker(request: Request):
    if _session_payload(request.cookies) is None:
        return JSONResponse({"ok": False, "error": "unauthorized"},
                            status_code=401,
                            headers={"Cache-Control": "no-store"})
    return HTMLResponse(_SW_JS, media_type="text/javascript; charset=utf-8",
                        headers={"Cache-Control": "no-store",
                                 "Service-Worker-Allowed": "/"})


@app.get("/static/vendor/{path:path}")
async def vendor_static(request: Request, path: str):
    if _session_payload(request.cookies) is None:
        return JSONResponse({"ok": False, "error": "unauthorized"},
                            status_code=401,
                            headers={"Cache-Control": "no-store"})
    target = (VENDOR_DIR / path).resolve()
    if VENDOR_DIR.resolve() not in target.parents or not target.is_file():
        return JSONResponse({"ok": False, "error": "not_found"},
                            status_code=404,
                            headers={"Cache-Control": "no-store"})
    return FileResponse(
        target,
        media_type=_MEDIA_TYPES.get(target.suffix, "application/octet-stream"),
        headers={"Cache-Control": "private, max-age=300, must-revalidate"},
    )


@app.api_route("/bare/v3/", methods=["GET", "POST", "PUT", "PATCH", "DELETE",
                                     "HEAD", "OPTIONS"])
@app.api_route("/bare/v3", methods=["GET", "POST", "PUT", "PATCH", "DELETE",
                                    "HEAD", "OPTIONS"])
async def bare_endpoint(request: Request):
    if _session_payload(request.cookies) is None:
        return JSONResponse(
            {"code": "UNAUTHORIZED",
             "message": "本体サイトから入り直してください。"},
            status_code=401, headers={"Cache-Control": "no-store"})
    return await bare.handle_bare_request(request)


# ── Service Worker が拾えなかった場合の受け皿 ────────────────────────
# 通常、/~/sj/ 配下への遷移はブラウザ内のService Workerが横取りして
# Scramjetが描画する。SWがアイドル終了から復帰した直後などに横取り
# できなかった場合、リクエストがここへ届く。生の404 JSON
# （{"detail":"Not Found"}）を見せず、SWの再初期化を待って自動で
# 再読み込みする案内ページを返す（回数制限付きで無限ループ防止）。

_SW_FALLBACK_HTML = """<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>読み込み中… | Webプロキシ</title>
<style>
body{margin:0;background:#0b1220;color:#e5edf7;font-family:system-ui,sans-serif;
display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{max-width:480px;padding:32px 28px;background:#111c30;border:1px solid #24365a;
border-radius:16px;margin:16px;line-height:1.7}
a.btn{display:inline-block;margin:8px 8px 0 0;padding:10px 18px;border-radius:999px;
background:#0d9488;color:#fff;text-decoration:none;font-weight:600}
</style></head><body><div class="card">
<h1 style="font-size:19px;margin:0 0 10px">ページを準備しています</h1>
<p id="msg">ブラウザ内の仕組み（Service Worker）を再起動しています。
数秒で自動的に表示されます。</p>
<p><a class="btn" href="__MAIN_SITE_URL__/web-proxy">本体サイトから入り直す</a>
<a class="btn" href="__MAIN_SITE_URL__/">本体サイトへ戻る</a></p>
</div>
<script>
(function () {
  var KEY = "sjFallbackRetries";
  var tries = 0;
  try { tries = parseInt(sessionStorage.getItem(KEY) || "0", 10) || 0; } catch (e) {}
  if (tries >= 3) {
    document.getElementById("msg").textContent =
      "自動表示に失敗しました。上のボタンから本体サイトへ戻り、" +
      "もう一度Webプロキシを開いてください。ブラウザの再読み込みでも直ることがあります。";
    try { sessionStorage.removeItem(KEY); } catch (e) {}
    return;
  }
  try { sessionStorage.setItem(KEY, String(tries + 1)); } catch (e) {}
  var wait = ("serviceWorker" in navigator)
    ? navigator.serviceWorker.ready.catch(function () {})
    : Promise.resolve();
  // ready はアクティブなSWが無いと永久に解決しないため、5秒で
  // 打ち切って再読み込みへ進める（回数上限があるので無限ループしない）。
  var timeout = new Promise(function (resolve) {
    setTimeout(resolve, 5000);
  });
  Promise.race([wait, timeout]).then(function () {
    setTimeout(function () { location.reload(); }, 900);
  });
})();
</script>
</body></html>"""


# フォーム送信（POST）がSWに拾われなかった場合も、生の405ではなく
# 同じ案内ページを返す。再読み込みはGETになるため送信内容は戻らないが、
# 真っ白・エラーJSONよりは入り直し導線がある分だけましになる。
@app.api_route("/~/sj/{path:path}",
               methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])
async def scramjet_fallback(request: Request, path: str):
    if _session_payload(request.cookies) is None:
        return _error_page(
            401, "ログインが必要です",
            "このページは本体サイトのVIP以上向け機能です。"
            "本体サイトから入ってください。")
    html = _SW_FALLBACK_HTML.replace("__MAIN_SITE_URL__", _main_site_url())
    return HTMLResponse(html, status_code=200,
                        headers={"Cache-Control": "no-store",
                                 "Referrer-Policy": "no-referrer"})


@app.exception_handler(405)
async def method_not_allowed_handler(request: Request, exc):
    """生の {"detail":"Method Not Allowed"} をユーザーに見せない。"""
    # HTTP仕様上405にはAllowヘッダーが必須。元の値を引き継ぐ。
    allow = (getattr(exc, "headers", None) or {}).get("Allow", "")
    extra = {"Allow": allow} if allow else {}
    if request.url.path.startswith(("/bare/", "/static/", "/session/", "/internal/")) \
            or request.url.path == "/usage":
        return JSONResponse(
            {"code": "METHOD_NOT_ALLOWED",
             "message": "この方法では開けません。本体サイトから入り直してください。"},
            status_code=405,
            headers={"Cache-Control": "no-store", **extra})
    response = _error_page(
        405, "この方法では開けません",
        "URLが間違っているか、セッションが切れています。"
        "本体サイトから入り直してください。")
    for name, value in extra.items():
        response.headers[name] = value
    return response


@app.exception_handler(404)
async def not_found_handler(request: Request, exc):
    """生の {"detail":"Not Found"} をユーザーに見せない。"""
    if request.url.path.startswith(("/bare/", "/static/", "/session/", "/internal/")) \
            or request.url.path == "/usage":
        return JSONResponse(
            {"code": "NOT_FOUND",
             "message": "見つかりませんでした。本体サイトから入り直してください。"},
            status_code=404, headers={"Cache-Control": "no-store"})
    return _error_page(
        404, "ページが見つかりません",
        "URLが間違っているか、セッションが切れています。"
        "本体サイトから入り直してください。")
