import asyncio
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import RedirectResponse

import core
import gateway
from routers import browse, chat, chatroom, health, owner, pages, static, storage_api, vip, web_proxy
from routers.proxy import proxy, thumb
from routers.videos import watch, channel, shorts, search, download
from routers.tool import game as tool_game
from routers.tool import programing as tool_programing

AUTH_COOKIE_NAME = "choco_auth"
AUTH_COOKIE_VALUE = "choco_session_ok"

# パスを完全一致 or prefix で許可するリスト（ログイン不要）
_PUBLIC_EXACT = {"/login", "/api/login", "/whats", "/version", "/api/site-settings", "/health", "/healthz", "/api/health", "/api/health/deep", "/api/health/proxy", "/api/feedback", "/robots.txt", "/favicon.ico"}
# B10修正: /proxy/ を公開リストから外した（未認証で Invidious プロキシを
# 使えてしまい、無料枠の帯域を消費される恐れがあった）。前端は同一オリジン
# fetch で Cookie を送るため影響なし。/thumb/ も実在するルートがなく、
# 未認証で Wista ページが漏れる抜け道になっていたため外した。
_PUBLIC_PREFIX = ("/static/", "/photo/")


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
    "/health", "/healthz", "/api/health", "/api/health/deep", "/api/health/proxy",
    "/robots.txt", "/favicon.ico",
}
_ACCESS_ALLOW_PREFIX = ("/static/",)


def _access_restricted_response(request, client_ip=None):
    """IPブロック／非公開時の制限画面を返す。

    見た目は学校フィルタのブロック画面らしい古典的な構成（白背景、青い
    明朝体の見出し、小さい禁止アイコン、紺色の罫線、青い枠のラベル箱が
    並ぶ表）に寄せるが、会社名は実在の商標素材を使わず、文字表記も
    変えた自前のHTML/CSSだけで描画する。アイコンは内容と無関係な
    プリンの画像をデータURIで埋め込む（外部画像は使わない）。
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
    object-fit: contain;
  }}
  .message p {{ margin: 0; }}
  .rule {{
    border: none;
    border-top: 5px solid #1a3481;
    margin: 12px 0 0;
  }}
  table {{
    border-collapse: separate;
    border-spacing: 0 10px;
    font-size: 15px;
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
    table {{ margin-top: 30px; font-size: 14px; }}
    th {{ width: 112px; padding: 1px 4px; }}
    .value-url {{ min-width: 104px; }}
    .value-user {{ min-width: 120px; }}
  }}
</style>
</head>
<body>
  <main class="page">
    <h1>ブロックされました</h1>

    <div class="message">
      <img class="block-icon" alt="プリン" src="data:image/webp;base64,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" />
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


class AccessControlMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        path = request.url.path
        if path in _ACCESS_ALLOW_EXACT or path.startswith(_ACCESS_ALLOW_PREFIX):
            return await call_next(request)
        settings = await core.get_site_settings()
        site_public = settings.get("site_public") is not False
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
        if path in _PUBLIC_EXACT or path.startswith(_PUBLIC_PREFIX):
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
    if path.startswith(("/api/", "/static/", "/photo/")):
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
        known = {getattr(route, "path", "") for route in app.routes}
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
        # パスを種類ごとにまとめる（先頭2区切りまで）。
        parts = [p for p in path.split("/") if p]
        group = "/".join(parts[:2]) if parts else "/"
        if group.startswith("api/"):
            group = "api/" + (parts[1] if len(parts) > 1 else "")
        core.BANDWIDTH["requests"] += 1
        by_path = core.BANDWIDTH["by_path"]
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
        if "br" in headers.get("Accept-Encoding", ""):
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
