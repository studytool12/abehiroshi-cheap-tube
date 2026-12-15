import asyncio
import os
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import RedirectResponse

import core
import gateway
from routers import browse, chat, chatroom, health, library_sync, owner, pages, static, storage_api, vip, web_proxy
from routers.proxy import proxy, thumb
from routers.videos import watch, channel, shorts, search, download
from routers.tool import game as tool_game
from routers.tool import programing as tool_programing

AUTH_COOKIE_NAME = "choco_auth"

# パスを完全一致 or prefix で許可するリスト（ログイン不要）
# /api/chat/introspect は Worker が proof2 の有効性を照会する入口で、
# 未認証公開（答えるのはハッシュの有効可否だけ。IP単位レート制限つき）。
_PUBLIC_EXACT = {"/login", "/api/login", "/whats", "/version", "/api/site-settings", "/health", "/healthz", "/api/health", "/api/health/deep", "/api/health/proxy", "/api/feedback", "/robots.txt", "/favicon.ico",
                 "/api/chat/introspect",
                 # v2.32: 別サービスが読む動画配信ブロックリスト（秘密なし）
                 "/api/web-proxy/blocklist",
                 "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"}
# B10修正: /proxy/ を公開リストから外した（未認証で Invidious プロキシを
# 使えてしまい、無料枠の帯域を消費される恐れがあった）。前端は同一オリジン
# fetch で Cookie を送るため影響なし。/thumb/ も実在するルートがなく、
# 未認証で Wista ページが漏れる抜け道になっていたため外した。
_PUBLIC_PREFIX = ("/static/", "/photo/")
# v1.82: /api/videoinfo/{id} は公開メタデータとして認証対象から外す。
# 応答は _public_videoinfo で形式URL除去済み・public キャッシュ済みで、
# Worker 経由では既に無認証公開のため露出は増えない。従来 Worker が
# 旧・無署名Cookieで問い合わせていたが、2026-12-17 の移行期限後は
# 拒否され KV キャッシュ補充が止まるため、依存自体を切る。
# Render 帯域保護のレート制限は routers/videos/watch.py 側（未認証ミスのみ）。
# IPブロック／非公開（AccessControlMiddleware）は従来どおり効く。
import re as _re

_PUBLIC_VIDEOINFO_RE = _re.compile(r"^/api/videoinfo/[A-Za-z0-9_-]{6,20}$")


# ── アクセス制限（v1.51：IPブロック＋公開／非公開） ─────────────────────────
# owner が管理パネルで設定する。ブロック中のIP・非公開中は owner 以外に
# サイト内容を出さない（403 の制限画面）。ただし締め出し防止のため、
# ログイン画面まわり（/login・/api/login・静的アセット）と、合言葉・個人
# パスワードの入力に使う設定画面＋昇格API、見回り用の /health 系と
# /version は制限中でも到達できる。owner でログイン済みなら常に全て閲覧可。
# 設定は core.get_site_settings の 60 秒キャッシュに乗るため、通常アクセス
# では追加の問い合わせは発生しない。
_ACCESS_ALLOW_EXACT = {
    "/login", "/api/login", "/logout", "/settings",
    "/api/vip/upgrade", "/api/vip/status", "/api/owner/status",
    "/api/site-settings", "/version",
    # v2.32: 非公開中でも別サービスがブロックリストを読めるようにする
    "/api/web-proxy/blocklist",
    # Worker の proof2 照会。非公開中・IPブロック中でも止まると
    # チャット認証が全滅するため videoinfo と同じく許可する
    # （サイト内容は出ず、有効可否だけを答える）。
    "/api/chat/introspect",
    "/health", "/healthz", "/api/health", "/api/health/deep", "/api/health/proxy",
    "/robots.txt", "/favicon.ico",
    "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png",
}
_ACCESS_ALLOW_PREFIX = ("/static/",)


def _access_restricted_response(request, client_ip=None):
    """IPブロック／非公開時の制限画面を返す。

    見た目は学校フィルタのブロック画面らしい古典的な構成（白背景、青い
    明朝体の見出し、小さい禁止アイコン、紺色の罫線、青い枠のラベル箱が
    並ぶ表）に寄せるが、会社名は実在の商標素材を使わず、文字表記も
    変えた自前のHTML/CSS/SVGだけで描画する。外部画像は使わない。
    """
    from html import escape

    from fastapi.responses import HTMLResponse, JSONResponse

    if request.url.path.startswith("/api/"):
        return JSONResponse(
            {"ok": False, "error": "access_restricted",
             "message": "現在このサイトは利用できません"},
            status_code=403,
            headers={"Cache-Control": "no-store"},
        )
    display_ip = escape(client_ip) if client_ip else "School-Network"
    html = f"""<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>ブロックされました</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    background: #ffffff;
    color: #111111;
    font-family: "Hiragino Mincho ProN", "Hiragino Mincho Pro",
      "Yu Mincho", "YuMincho", "MS PMincho", "ＭＳ Ｐ明朝", serif;
    font-size: 17px;
    line-height: 1.8;
  }}
  .page {{ padding: 22px 16px 28px; }}
  h1 {{
    margin: 0 0 8px 53px;
    color: #1c337f;
    font-size: 20px;
    font-weight: 700;
    line-height: 1.45;
    letter-spacing: 0.01em;
  }}
  .message {{
    display: grid;
    grid-template-columns: 40px minmax(0, 1fr);
    column-gap: 13px;
    align-items: start;
  }}
  .block-icon {{
    width: 40px;
    height: 26px;
    margin-top: 4px;
  }}
  .message p {{ margin: 0; }}
  .rule {{
    border: none;
    border-top: 5px solid #1a3481;
    margin: 12px 0 0;
  }}
  table {{
    border-collapse: separate;
    border-spacing: 0 4px;
    font-size: 16px;
    line-height: 1.45;
    margin-top: 40px;
  }}
  th {{
    width: 122px;
    height: 25px;
    padding: 1px 6px;
    border: 1px solid #283464;
    background: #f2f5fa;
    color: #283464;
    font-weight: normal;
    text-align: center;
    vertical-align: middle;
    white-space: nowrap;
  }}
  td {{
    padding: 0;
    vertical-align: bottom;
    overflow-wrap: anywhere;
  }}
  .value-line {{
    display: inline-block;
    padding: 0 8px 5px 5px;
    border-bottom: 1px solid #283464;
  }}
  .value-url {{ min-width: 120px; }}
  .value-reason {{ min-width: 52px; }}
  .value-ip {{ min-width: 76px; }}
  .value-user {{ min-width: 132px; }}
  .rule-thin {{
    border-top-width: 1px;
    margin-top: 30px;
  }}
  .footer {{
    margin-top: 12px;
    font-size: 14px;
    line-height: 1.57;
  }}
  .footer .copyright {{
    font-family: "Courier New", Courier, monospace;
    letter-spacing: 0.02em;
  }}
  @media (max-width: 560px) {{
    body {{ font-size: 16px; }}
    .page {{ padding: 16px 12px 24px; }}
    h1 {{ margin-left: 47px; font-size: 18px; }}
    .message {{ grid-template-columns: 36px minmax(0, 1fr); column-gap: 11px; }}
    .block-icon {{ width: 36px; height: 24px; }}
    table {{ margin-top: 30px; font-size: 15px; }}
    th {{ width: 112px; padding: 1px 4px; }}
    .value-url {{ min-width: 104px; }}
    .value-user {{ min-width: 120px; }}
  }}
</style>
</head>
<body>
  <main class="page">
    <h1>このWebサイトへのアクセスが禁止されています。</h1>

    <div class="message">
      <svg class="block-icon" viewBox="0 0 40 26" role="img" aria-label="アクセス禁止">
        <rect x="0.75" y="0.75" width="38.5" height="24.5" rx="1.5" fill="#ffffff" stroke="#6f6f6f" stroke-width="1.5" />
        <path d="M0.75 6.5 H39.25" stroke="#9a9a9a" stroke-width="1" />
        <circle cx="4.5" cy="3.6" r="1.3" fill="#d94b4b" />
        <circle cx="9" cy="3.6" r="1.3" fill="#63a35c" />
        <circle cx="20" cy="16" r="6.2" fill="none" stroke="#d40000" stroke-width="2.2" />
        <path d="M15.6 11.6 L24.4 20.4" stroke="#d40000" stroke-width="2.2" stroke-linecap="round" />
      </svg>
      <p>このサイト（さいと）は勉強（べんきょう）に使（つか）うものではありません。<br />
      もしどうしても見（み）たい場合（ばあい）は、先生（せんせい）に伝（つた）えましょう。</p>
    </div>

    <hr class="rule" />

    <table id="blockDetails">
      <tbody>
        <tr><th scope="row">URL</th><td><span class="value-line value-url" id="blockedUrl">https://example.com/</span></td></tr>
        <tr><th scope="row">ブロック理由</th><td><span class="value-line value-reason">動画配信</span></td></tr>
        <tr><th scope="row">IPアドレス</th><td><span class="value-line value-ip">{display_ip}</span></td></tr>
        <tr><th scope="row">認証ユーザー名</th><td><span class="value-line value-user" id="blockedUser">j10724821@giga-kobe.jp</span></td></tr>
      </tbody>
    </table>

    <hr class="rule rule-thin" />

    <footer class="footer">
      <div class="copyright">i-FI1TER / © 1999 Degital Λrts Inc.</div>
      <div>DateTime: <span id="blockedDateTime"></span></div>
    </footer>
  </main>
  <script>
    (function () {{
      var urlEl = document.getElementById('blockedUrl');
      try {{
        if (window.location && window.location.href) {{
          urlEl.textContent = window.location.href;
        }}
      }} catch (_e) {{}}
      var digits = null;
      try {{
        digits = window.localStorage.getItem('blockedAuthUserDigits');
        if (!/^\\d{{4}}$/.test(digits || '')) {{
          digits = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
          window.localStorage.setItem('blockedAuthUserDigits', digits);
        }}
      }} catch (_e) {{
        if (!/^\\d{{4}}$/.test(digits || '')) {{
          digits = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
        }}
      }}
      document.getElementById('blockedUser').textContent =
        'j1072' + digits + '@giga-kobe.jp';
      var now = new Date();
      function pad(value) {{ return String(value).padStart(2, '0'); }}
      document.getElementById('blockedDateTime').textContent =
        now.getFullYear() + '/' + pad(now.getMonth() + 1) + '/' + pad(now.getDate()) +
        ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
    }})();
  </script>
</body>
</html>"""
    return HTMLResponse(
        html,
        status_code=403,
        headers={"Cache-Control": "no-store"},
    )


def _owner_only_enabled():
    """サービス単位の owner 専用フラグ（環境変数 OWNER_ONLY）。

    サイト設定（site_public 等）は Worker KV で全サービス共有のため、
    同じコードを別サービス（移転先の準備中サイト等）で動かすときに
    そのサービスだけを閉じたい場合はこちらを使う。有効時は KV の
    site_public に関わらず非公開（owner のみ閲覧可）として扱い、
    個人アカウント例外も適用しない。未設定のサービスでは従来通り。
    """
    return os.environ.get("OWNER_ONLY", "").strip().lower() in {
        "1", "true", "yes", "on",
    }


class AccessControlMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        path = request.url.path
        if path in _ACCESS_ALLOW_EXACT or path.startswith(_ACCESS_ALLOW_PREFIX) \
                or _PUBLIC_VIDEOINFO_RE.match(path):
            # videoinfo は形式URL除去済みの公開メタデータで Worker 経由では
            # 既に無認証公開。非公開中・IPブロック中でもキャッシュ補充が
            # 止まらないよう許可する（サイト内容は出ない）。
            return await call_next(request)
        settings = await core.get_site_settings()
        # OWNER_ONLY 有効なサービスは KV の公開設定に関わらず非公開扱い。
        # 個人アカウント例外は site_public が前提のため自動的に効かなくなる。
        site_public = settings.get("site_public") is not False \
            and not _owner_only_enabled()
        normalized = core.normalize_ip(core.client_ip_from(request))
        ip_blocked = normalized is not None and core.is_ip_blocked(normalized, settings)
        if site_public and not ip_blocked:
            return await call_next(request)
        # 制限がかかっている場合だけ権限を確認する（通常時は確認しない）。
        from routers.vip import is_owner

        if await is_owner(request):
            return await call_next(request)
        # 個人アカウント例外：IPブロック中でも、個人ログイン済みの人は通す
        # 設定（既定オフ）。非公開中は例外の対象外で owner のみ閲覧可。
        if site_public and ip_blocked and settings.get("ip_block_personal_exempt") is True:
            from routers.users import current_user

            if await current_user(request) is not None:
                return await call_next(request)
        return _access_restricted_response(request, normalized)


def _unauthenticated_response(request):
    """未ログイン時の応答。API はログイン画面HTMLへ飛ばさない。

    fetch() はリダイレクトを追ってログイン画面のHTMLを200で受け取るため、
    JSONとして読めず「原因不明の失敗」になっていた。API には401 JSONを
    返し、画面側がログイン切れとして扱えるようにする。"""
    if request.url.path.startswith("/api/"):
        from fastapi.responses import JSONResponse

        return JSONResponse(
            {"ok": False, "error": "unauthorized",
             "message": "ログインが必要です"},
            status_code=401,
            headers={"Cache-Control": "no-store"},
        )
    return RedirectResponse(url="/login")


class AuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        path = request.url.path
        if path in _PUBLIC_EXACT or path.startswith(_PUBLIC_PREFIX) \
                or _PUBLIC_VIDEOINFO_RE.match(path):
            return await call_next(request)
        token = request.cookies.get(AUTH_COOKIE_NAME)
        # v1.71: 署名付き Cookie だけを正とする。旧・無署名形式は移行期限内
        # だけ受け付け、応答で署名付きへ再発行する（期限後は偽装を拒否）。
        parsed = core.parse_session_cookie(token)
        if parsed is None:
            return _unauthenticated_response(request)
        generation, is_legacy = parsed
        current = await core.get_session_generation()
        if current is not None and generation != current:
            response = _unauthenticated_response(request)
            response.delete_cookie(AUTH_COOKIE_NAME, secure=request.url.scheme == "https")
            return response
        response = await call_next(request)
        if is_legacy:
            response.set_cookie(
                AUTH_COOKIE_NAME,
                core.make_session_cookie(
                    current if current is not None else generation),
                httponly=True,
                samesite="lax",
                max_age=core.SESSION_COOKIE_MAX_AGE,
                secure=request.url.scheme == "https",
            )
        return response


@asynccontextmanager
async def lifespan(app: FastAPI):
    core.http_client = httpx.AsyncClient(
        timeout=core._CLIENT_TIMEOUT,
        limits=core._CLIENT_LIMITS,
        follow_redirects=True,
    )
    task = asyncio.create_task(core._periodic_keepalive())
    # v1.62 NAS保存（休眠設計）: STORAGE_DIR と STORAGE_BACKUP_SECRET が
    # 両方設定された環境でのみ KV バックアップを定期実行する。未設定の
    # Render ではタスク自体を起動せず、従来挙動と完全に同一。
    backup_task = None
    try:
        import storage_backup
        from nas_storage import get_storage

        if get_storage().enabled and storage_backup.backup_secret_configured():
            backup_task = asyncio.create_task(
                storage_backup.periodic_backup_loop()
            )
    except Exception:
        backup_task = None
    yield
    tasks = [task] + ([backup_task] if backup_task is not None else [])
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await core.http_client.aclose()


# API仕様書（/docs・/openapi.json）は出さない。ログイン済みの一般ユーザーに
# owner専用APIを含む全エンドポイント一覧が見えてしまうため（別サービスと同様）。
app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None,
              openapi_url=None)

app.include_router(proxy.router)
app.include_router(thumb.router)
app.include_router(shorts.router)
app.include_router(watch.router)
app.include_router(channel.router)
app.include_router(search.router)
app.include_router(download.router)
app.include_router(static.router)
app.include_router(pages.router)
app.include_router(chatroom.router)
app.include_router(chat.router)
app.include_router(browse.router)
app.include_router(vip.router)
app.include_router(owner.router)
app.include_router(storage_api.router)
app.include_router(library_sync.router)
app.include_router(web_proxy.router)
app.include_router(health.router)
app.include_router(tool_game.router)
app.include_router(tool_programing.router)

app.mount("/static", StaticFiles(directory="templates/static"), name="static")
app.mount("/photo", StaticFiles(directory="photo"), name="photo")


def _not_found_response(request, status: int = 404):
    """不明パス・メソッド違いの応答。真っ白な空応答や生の
    {"detail": ...} をユーザーに見せない。"""
    from fastapi.responses import HTMLResponse, JSONResponse

    path = request.url.path
    if path.startswith(("/api/", "/static/", "/photo/", "/proxy/")):
        return JSONResponse(
            {"ok": False, "error": "not_found" if status == 404
             else "method_not_allowed",
             "message": "見つかりませんでした" if status == 404
             else "この方法では開けません"},
            status_code=status,
            headers={"Cache-Control": "no-store"},
        )
    title = "ページが見つかりません" if status == 404 else "この方法では開けません"
    html = f"""<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} | abehiroshi-cheap</title>
<style>body{{margin:0;background:#0b1220;color:#e5edf7;font-family:system-ui,sans-serif;
display:flex;min-height:100vh;align-items:center;justify-content:center}}
.card{{max-width:480px;padding:32px 28px;background:#111c30;border:1px solid #24365a;
border-radius:16px;margin:16px}}h1{{font-size:20px;margin:0 0 12px}}
p{{line-height:1.7;color:#b9c7dd}}a.btn{{display:inline-block;margin:8px 8px 0 0;
padding:10px 18px;border-radius:999px;background:#0d9488;color:#fff;
text-decoration:none;font-weight:600}}</style></head>
<body><div class="card"><h1>{title}</h1>
<p>URLが間違っているか、ページが移動・削除されています。</p>
<a class="btn" href="/">トップへ戻る</a>
<a class="btn" href="/browse">ブラウジングへ</a>
</div></body></html>"""
    return HTMLResponse(html, status_code=status,
                        headers={"Cache-Control": "no-store"})


@app.exception_handler(404)
async def not_found_handler(request, exc):
    return _not_found_response(request, 404)


@app.exception_handler(405)
async def method_not_allowed_handler(request, exc):
    return _not_found_response(request, 405)


from fastapi.exceptions import RequestValidationError


@app.exception_handler(RequestValidationError)
async def validation_handler(request, exc):
    """入力検証エラーで生の {"detail": [...]} を出さない。
    API には統一形の JSON、画面には404と同じ案内ページを返す。"""
    from fastapi.responses import JSONResponse

    if request.url.path.startswith(("/api/", "/proxy/")):
        return JSONResponse(
            {"ok": False, "error": "invalid_request",
             "message": "リクエストが正しくありません"},
            status_code=422,
            headers={"Cache-Control": "no-store"},
        )
    return _not_found_response(request, 404)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request, exc):
    """未処理例外で素の500（真っ白／生テキスト）を出さない。

    原因の詳細は応答に含めずログにだけ残す。API には統一形の
    JSON、画面には案内ページを返す。"""
    import logging
    import traceback

    logging.getLogger("abehiroshi").error(
        "unhandled exception on %s %s\n%s",
        request.method, request.url.path,
        "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)),
    )
    from fastapi.responses import HTMLResponse, JSONResponse

    if request.url.path.startswith(("/api/", "/proxy/", "/static/", "/photo/")):
        return JSONResponse(
            {"ok": False, "error": "internal_error",
             "message": "サーバーでエラーが発生しました。しばらく経ってからもう一度お試しください。"},
            status_code=500,
            headers={"Cache-Control": "no-store"},
        )
    html = """<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>エラーが発生しました | abehiroshi-cheap</title>
<style>body{margin:0;background:#0b1220;color:#e5edf7;font-family:system-ui,sans-serif;
display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{max-width:480px;padding:32px 28px;background:#111c30;border:1px solid #24365a;
border-radius:16px;margin:16px}h1{font-size:20px;margin:0 0 12px}
p{line-height:1.7;color:#b9c7dd}a.btn{display:inline-block;margin:8px 8px 0 0;
padding:10px 18px;border-radius:999px;background:#0d9488;color:#fff;
text-decoration:none;font-weight:600}</style></head>
<body><div class="card"><h1>エラーが発生しました</h1>
<p>サーバー側で問題が起きました。しばらく経ってからもう一度お試しください。</p>
<a class="btn" href="/">トップへ戻る</a>
</div></body></html>"""
    return HTMLResponse(html, status_code=500,
                        headers={"Cache-Control": "no-store"})


# ↓不明なパスは 404 を返す。（v1.74 で /tool/youtube/wista* は削除済み）
# ただし末尾スラッシュ違い（/browse/ 等）は正しいパスへ寄せる。
# catch-all が先に当たるため FastAPI の redirect_slashes が効かず、
# 以前は /browse/ が真っ白な404になっていた。
@app.get("/{full_path:path}")
async def spa_fallback(request: Request, full_path: str):
    from fastapi.responses import RedirectResponse

    path = "/" + full_path
    if len(path) > 1 and path.endswith("/"):
        stripped = path.rstrip("/")
        # app.routes の形はFastAPIの版で変わる（include_router分が
        # 個別ルートでなく包まれて入る版がある）ため再帰的に集める。
        known = set()
        stack = list(app.routes)
        while stack:
            route = stack.pop()
            route_path = getattr(route, "path", "")
            if route_path:
                known.add(route_path)
            for attr in ("routes", "original_router"):
                sub = getattr(route, attr, None)
                if sub is None:
                    continue
                stack.extend(sub.routes if hasattr(sub, "routes") else sub)
        if stripped in known:
            query = request.url.query
            return RedirectResponse(
                url=stripped + (f"?{query}" if query else ""),
                status_code=302)
    return _not_found_response(request, 404)

class StaticCacheMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        response = await call_next(request)
        path = request.url.path
        # v1.71: 404等のエラー応答まで長期キャッシュさせない。
        if response.status_code not in (200, 304):
            if path.startswith(("/static/", "/photo/")):
                response.headers["Cache-Control"] = "no-store"
            return response
        if path.startswith("/static/"):
            if "v=" in request.url.query:
                # URLにバージョン（?v=）が付くものだけ長期キャッシュ可。
                # 再取得を減らして Render の外向き帯域を節約する。
                response.headers["Cache-Control"] = "public, max-age=2592000, immutable"
            else:
                # ?v= 無し（manifest.json・icon等）まで immutable にすると
                # 更新しても30日間古いままになるため、再検証させる
                # （ETag一致時は304で本文なし＝帯域はほぼ使わない）。
                response.headers["Cache-Control"] = "public, no-cache"
        elif path.startswith("/photo/"):
            response.headers["Cache-Control"] = "public, max-age=86400"
        return response


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """他サイトからの埋め込み（iframe）で表示されないようにする。"""

    async def dispatch(self, request, call_next):
        response = await call_next(request)
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        # ルート側が付けたCSP（簡易ブラウジングの script-src 'none' 等）を
        # 上書きで消さない。frame-ancestors だけ不足分を補う。
        csp = response.headers.get("Content-Security-Policy", "")
        if "frame-ancestors" not in csp:
            response.headers["Content-Security-Policy"] = (
                (csp + "; " if csp else "") + "frame-ancestors 'self'")
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response


# v1.79: 経路別内訳のキー数上限。未認証・ブロック中の応答も数えるため、
# ランダムなURLを叩かれるたびキーが増え続けるとメモリとKV保存量が
# 膨らむ。上限を超えた新規経路と、再読込時に捨てられる64文字超の
# キーは "_other" にまとめる（合計のバイト数・回数は従来通り数える）。
_BANDWIDTH_GROUP_MAX = 128
_BANDWIDTH_GROUP_OTHER = "_other"


def _bandwidth_group(path: str, by_path: dict) -> str:
    parts = [p for p in path.split("/") if p]
    group = "/".join(parts[:2]) if parts else "/"
    if group.startswith("api/"):
        group = "api/" + (parts[1] if len(parts) > 1 else "")
    if group in by_path:
        return group
    if len(group) > 64 or len(by_path) >= _BANDWIDTH_GROUP_MAX:
        return _BANDWIDTH_GROUP_OTHER
    return group


class BandwidthMiddleware(BaseHTTPMiddleware):
    """v1.40 帯域監視：このサーバーが実際に送った量を数える。
    応答の本体を中継しながらバイト数を足す（送る内容は変えない）。
    302 で供給元へ直接飛ばす動画本体はここを通らないため数えない。"""

    async def dispatch(self, request, call_next):
        # v1.47: 帯域の月次累積の読み書きが要るときだけ、裏で KV へ記録する
        # （判定は軽く、I/O はバックグラウンド。応答は待たせない）。
        core.maybe_schedule_bandwidth_maintenance()
        response = await call_next(request)
        path = request.url.path
        # パスを種類ごとにまとめる（先頭2区切りまで、上限付き）。
        core.BANDWIDTH["requests"] += 1
        by_path = core.BANDWIDTH["by_path"]
        group = _bandwidth_group(path, by_path)
        entry = by_path.get(group)
        if entry is None:
            entry = by_path[group] = {"bytes": 0, "requests": 0}
        entry["requests"] += 1
        original_iterator = response.body_iterator

        async def counting_iterator():
            async for chunk in original_iterator:
                # FileResponse の pathsend は dict で来る（本体は uvicorn が
                # 直接送るためここでは数えない）。bytes だけ数える。
                if isinstance(chunk, (bytes, bytearray)):
                    n = len(chunk)
                    core.BANDWIDTH["bytes"] += n
                    entry["bytes"] += n
                yield chunk

        response.body_iterator = counting_iterator()
        return response


import anyio
import brotli
from starlette.datastructures import Headers, MutableHeaders
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, IdentityResponder
from starlette.types import ASGIApp, Message, Receive, Scope, Send


class _BrotliResponder(IdentityResponder):
    """GZipResponder の brotli 版。IdentityResponder の送出ロジックを流用し、
    圧縮だけ brotli にする。Content-Encoding 付きの応答は素通しする。"""

    content_encoding = "br"

    def __init__(self, app: ASGIApp, minimum_size: int, *, exclude_content_types=DEFAULT_EXCLUDED_CONTENT_TYPES):
        super().__init__(app, minimum_size, exclude_content_types=exclude_content_types)
        self._compressor = None

    async def apply_compression(self, body: bytes, *, more_body: bool) -> bytes:
        if len(body) >= 128 * 1024:
            return await anyio.to_thread.run_sync(self._compress_body, body, more_body)
        return self._compress_body(body, more_body)

    def _compress_body(self, body: bytes, more_body: bool) -> bytes:
        if self._compressor is None:
            self._compressor = brotli.Compressor(quality=5)
        if more_body:
            return self._compressor.process(body) + self._compressor.flush()
        return self._compressor.process(body) + self._compressor.finish()


def _accepts_brotli(accept_encoding: str) -> bool:
    """Accept-Encoding が br を実際に許可しているか判定する（v1.80）。

    以前は "br" の部分文字列一致だったため、"br;q=0"（明示的な拒否）
    や "brotli" のような別トークンでも br 圧縮してしまい、読めない
    クライアントに読めない応答を返すことがあった。トークン単位で
    見て、q=0 は拒否として扱う。"""
    for part in (accept_encoding or "").split(","):
        token, _, params = part.partition(";")
        if token.strip().lower() != "br":
            continue
        for param in params.split(";"):
            name, _, value = param.partition("=")
            if name.strip().lower() == "q":
                try:
                    return float(value.strip()) > 0
                except ValueError:
                    return False
        return True
    return False


class BrotliMiddleware:
    """v1.52: brotli圧縮（gzip のフォールバック付き）。
    GZipMiddleware より内側に入れる（先に add する）ため、br 対応の
    クライアントには br を返し、GZip は Content-Encoding 付きの応答を
    素通しするので二重圧縮にならない。br 非対応なら素通しして gzip に任せる。"""

    def __init__(self, app: ASGIApp, minimum_size: int = 500, *, exclude_content_types=DEFAULT_EXCLUDED_CONTENT_TYPES):
        self.app = app
        self.minimum_size = minimum_size
        self.exclude_content_types = exclude_content_types

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        if _accepts_brotli(headers.get("Accept-Encoding", "")):
            responder = _BrotliResponder(self.app, self.minimum_size, exclude_content_types=self.exclude_content_types)
        else:
            responder = IdentityResponder(self.app, self.minimum_size, exclude_content_types=self.exclude_content_types)
        await responder(scope, receive, send)


_NOSTORE_EXACT = {"/api/view/status", "/api/vip/status", "/api/site-settings", "/api/login", "/api/dl/status",
                  # v1.59 (n4): ヘルス・バージョン・ログイン画面もキャッシュさせない。
                  "/api/health", "/api/health/deep", "/api/health/proxy", "/version", "/healthz", "/login", "/health"}
_NOSTORE_PREFIX = ("/api/owner/",)


class NoStoreMiddleware:
    """v1.55: 権限・視聴回数チェックの API には Cache-Control: no-store を
    付けて絶対にキャッシュさせない（ブラウザ・共有キャッシュの両方）。
    対象：視聴残り回数・VIP状態・サイト設定・ログイン・ダウンロード状態・
    owner 専用 API。"""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")

        async def send_with_nostore(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(raw=message.get("headers", []))
                # v1.71 キャッシュ境界: 対象APIに加え、Cookieを発行する
                # 応答とAPIのエラー応答は共有キャッシュに残さない。
                # （検索・動画メタデータ等の公開200応答は従来通り）
                if (
                    path in _NOSTORE_EXACT
                    or path.startswith(_NOSTORE_PREFIX)
                    or "set-cookie" in headers
                    or (path.startswith("/api/") and message.get("status", 200) >= 400)
                ):
                    headers["Cache-Control"] = "no-store"
                message["headers"] = headers.raw
            await send(message)

        await self.app(scope, receive, send_with_nostore)


app.add_middleware(AuthMiddleware)
# アクセス制限は認証より先に判定する（後から add した方が外側＝先に実行）。
app.add_middleware(AccessControlMiddleware)
app.add_middleware(StaticCacheMiddleware)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(BandwidthMiddleware)
app.add_middleware(NoStoreMiddleware)
app.add_middleware(BrotliMiddleware, minimum_size=500)
app.add_middleware(GZipMiddleware, minimum_size=500)
# v1.61: 玄関プロキシ（Orange Pi 移行準備）。環境変数が未設定なら
# 何も組み込まれず従来挙動と同一。設定時は最外側で転送／フォールバック
# を判定する（圧縮・認証・アクセス制限は転送先／本体側で従来通り働く）。
gateway.install(app)
