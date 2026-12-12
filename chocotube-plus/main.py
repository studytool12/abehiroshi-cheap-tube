import asyncio
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import RedirectResponse

import core
from routers import browse, chat, chatroom, health, owner, pages, static, vip
from routers.proxy import proxy, thumb
from routers.videos import watch, channel, shorts, search, download
from routers.tool import game as tool_game
from routers.tool import programing as tool_programing

AUTH_COOKIE_NAME = "choco_auth"
AUTH_COOKIE_VALUE = "choco_session_ok"

# パスを完全一致 or prefix で許可するリスト（ログイン不要）
_PUBLIC_EXACT = {"/login", "/api/login", "/whats", "/version", "/api/site-settings", "/health", "/healthz", "/api/health", "/api/health/deep", "/api/feedback"}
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
    "/health", "/healthz", "/api/health", "/api/health/deep",
}
_ACCESS_ALLOW_PREFIX = ("/static/",)


def _access_restricted_response(request, client_ip=None):
    """IPブロック／非公開時の制限画面を返す。

    見た目は学校フィルタのブロック画面らしい古典的な構成（白背景、左上の
    ロゴ文字、太い紺色の罫線、青い枠のラベル箱が並ぶ表）に寄せるが、
    ロゴ・会社名は実在の商標素材を使わず、文字表記も変えた自前の
    HTML/CSSだけで描画する。外部画像は使わない。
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
<title>アクセスが禁止されています</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    background: #ffffff;
    color: #000000;
    font-family: "MS PGothic", "ＭＳ Ｐゴシック", "Hiragino Kaku Gothic ProN",
      "Yu Gothic", "游ゴシック", Meiryo, sans-serif;
    font-size: 16px;
    line-height: 1.55;
  }}
  .page {{ padding: 7px 10px 24px 12px; }}
  .logo {{
    display: inline-block;
    color: #000000;
    font-family: "Arial Black", "Helvetica Neue", Arial, sans-serif;
    font-size: 37px;
    font-weight: 900;
    letter-spacing: -2.5px;
    line-height: 1.05;
    transform: scale(0.94, 1.14);
    transform-origin: left top;
  }}
  .logo .i-first {{ position: relative; }}
  .logo .i-first::before {{
    content: "";
    position: absolute;
    left: 50%;
    top: 0.04em;
    width: 0.15em;
    height: 0.15em;
    margin-left: -0.075em;
    border-radius: 1px;
    background: #009944;
  }}
  .logo .reg {{
    font-family: Arial, Helvetica, sans-serif;
    font-size: 11px;
    font-weight: normal;
    letter-spacing: 0;
    vertical-align: super;
    margin-left: 3px;
  }}
  .rule {{
    border: none;
    border-top: 3.5px solid #1b2a8f;
    margin: 13px 0 0;
  }}
  .message {{ margin: 24px 0 34px; }}
  .message p {{ margin: 0; }}
  table {{
    border-collapse: separate;
    border-spacing: 0 4px;
    font-size: 15px;
    margin-bottom: 16px;
  }}
  th {{
    width: 150px;
    height: 34px;
    padding: 4px 8px;
    border: 1.5px solid #2e4a9e;
    background: #ffffff;
    font-weight: normal;
    text-align: center;
    vertical-align: middle;
    white-space: nowrap;
  }}
  td {{
    padding: 4px 6px 4px 9px;
    vertical-align: middle;
    overflow-wrap: anywhere;
  }}
  .toggle-row {{ margin: 15px 0 16px 2px; }}
  .toggle-btn {{
    width: 72px;
    height: 32px;
    padding: 0;
    border: 1px solid #8a8a8a;
    border-radius: 3px;
    background: linear-gradient(to bottom, #fdfdfd 0%, #f0f0f0 45%, #e2e2e2 100%);
    color: #000000;
    font-family: inherit;
    font-size: 14px;
    cursor: pointer;
  }}
  .toggle-btn:active {{ background: #dddddd; }}
  .footer {{
    margin-top: 17px;
    font-size: 14px;
    line-height: 1.55;
  }}
  @media (max-width: 560px) {{
    .logo {{ font-size: 30px; }}
    th {{ width: 128px; padding: 4px 6px; }}
    td {{ padding: 4px 4px 4px 7px; }}
  }}
</style>
</head>
<body>
  <main class="page">
    <div class="logo" aria-label="ifi1ter"><span class="i-first">ı</span>fi1ter.<span class="reg">®</span></div>
    <hr class="rule" />

    <div class="message">
      <p>このWebサイトへのアクセスが禁止されています。<br />
      このサイト（さいと）は勉強（べんきょう）に使（つか）うものではありません。<br />
      もしどうしても見（み）たい場合（ばあい）は、先生（せんせい）に伝（つた）えましょう。</p>
    </div>

    <table id="blockDetails">
      <tbody>
        <tr><th scope="row">URL</th><td id="blockedUrl">https://example.com/</td></tr>
        <tr><th scope="row">ブロック理由</th><td>動画配信</td></tr>
        <tr><th scope="row">IPアドレス</th><td>{display_ip}</td></tr>
        <tr><th scope="row">認証ユーザー名</th><td>ゲストユーザー（GIGA端末）</td></tr>
      </tbody>
    </table>

    <hr class="rule" />
    <div class="toggle-row">
      <button type="button" class="toggle-btn" id="toggleDetails">表示</button>
    </div>
    <hr class="rule" />

    <footer class="footer">
      <div>ifi1ter / © 1999 degital qrts Inc.</div>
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
      var now = new Date();
      function pad(value) {{ return String(value).padStart(2, '0'); }}
      document.getElementById('blockedDateTime').textContent =
        now.getFullYear() + '/' + pad(now.getMonth() + 1) + '/' + pad(now.getDate()) +
        ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
      var details = document.getElementById('blockDetails');
      document.getElementById('toggleDetails').addEventListener('click', function () {{
        details.style.display = details.style.display === 'none' ? '' : 'none';
      }});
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


class AuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        path = request.url.path
        if path in _PUBLIC_EXACT or path.startswith(_PUBLIC_PREFIX):
            return await call_next(request)
        token = request.cookies.get(AUTH_COOKIE_NAME)
        if not token or not token.startswith(AUTH_COOKIE_VALUE):
            return RedirectResponse(url="/login")
        # ログイン Cookie にはセッション世代番号が埋め込まれている
        #（"choco_session_ok" だけ＝世代 0、"choco_session_ok:3"＝世代 3）。
        # owner の一括強制ログアウトで世代が上がると、古い Cookie は無効になる。
        generation = 0
        rest = token[len(AUTH_COOKIE_VALUE):]
        if rest:
            if not rest.startswith(":"):
                return RedirectResponse(url="/login")
            try:
                generation = int(rest[1:])
            except ValueError:
                return RedirectResponse(url="/login")
        current = await core.get_session_generation()
        if current is not None and generation != current:
            response = RedirectResponse(url="/login")
            response.delete_cookie(AUTH_COOKIE_NAME, secure=request.url.scheme == "https")
            return response
        return await call_next(request)


@asynccontextmanager
async def lifespan(app: FastAPI):
    core.http_client = httpx.AsyncClient(
        timeout=core._CLIENT_TIMEOUT,
        limits=core._CLIENT_LIMITS,
        follow_redirects=True,
    )
    task = asyncio.create_task(core._periodic_keepalive())
    yield
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await core.http_client.aclose()


app = FastAPI(lifespan=lifespan)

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
app.include_router(health.router)
app.include_router(tool_game.router)
app.include_router(tool_programing.router)

app.mount("/static", StaticFiles(directory="templates/static"), name="static")
app.mount("/photo", StaticFiles(directory="photo"), name="photo")
# ↓不明なパスは 404 を返す。（v1.74 で /tool/youtube/wista* は削除済み）
@app.get("/{full_path:path}")
async def spa_fallback(full_path: str):
    from fastapi.responses import Response
    return Response(status_code=404)

class StaticCacheMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        response = await call_next(request)
        path = request.url.path
        if path.startswith("/static/"):
            # URLにコンテンツハッシュ（?v=）が付くため長期キャッシュ可。
            # 再取得を減らして Render の外向き帯域を節約する。
            response.headers["Cache-Control"] = "public, max-age=2592000, immutable"
        elif path.startswith("/photo/"):
            response.headers["Cache-Control"] = "public, max-age=86400"
        return response


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """他サイトからの埋め込み（iframe）で表示されないようにする。"""

    async def dispatch(self, request, call_next):
        response = await call_next(request)
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        response.headers["Content-Security-Policy"] = "frame-ancestors 'self'"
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


_NOSTORE_EXACT = {"/api/view/status", "/api/vip/status", "/api/site-settings", "/api/login", "/api/dl/status"}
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
        if path not in _NOSTORE_EXACT and not path.startswith(_NOSTORE_PREFIX):
            await self.app(scope, receive, send)
            return

        async def send_with_nostore(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(raw=message.get("headers", []))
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
