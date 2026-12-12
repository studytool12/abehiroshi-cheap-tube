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

    見た目は学校フィルタのブロック画面らしい古典的な構成（白背景、赤い
    禁止マーク、枠付きメッセージ、項目名列が色付きの表）に寄せるが、
    ロゴ・会社名は実在の商標素材を使わず、文字表記も変えた自前の
    HTML/CSS とインラインSVGだけで描画する。外部画像は使わない。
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
    color: #333333;
    font-family: "Hiragino Kaku Gothic ProN", "Yu Gothic", Meiryo, Arial, sans-serif;
    font-size: 15px;
    line-height: 1.7;
  }}
  .page {{
    width: min(760px, calc(100% - 32px));
    margin: 44px auto 36px;
  }}
  .brand {{
    display: flex;
    align-items: center;
    gap: 14px;
    padding-bottom: 14px;
    border-bottom: 3px solid #d71920;
  }}
  .prohibition {{
    flex: 0 0 auto;
    width: 58px;
    height: 58px;
  }}
  .logo {{
    color: #164e7e;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 38px;
    font-weight: 700;
    font-style: italic;
    letter-spacing: -1.5px;
    line-height: 1;
  }}
  .logo .one {{ color: #d71920; }}
  .company {{
    margin-top: 5px;
    color: #666666;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 13px;
    letter-spacing: .04em;
  }}
  .message {{
    margin-top: 26px;
    padding: 22px 24px;
    border: 1px solid #aebfcd;
    background: #f7fafc;
  }}
  .message h1 {{
    margin: 0 0 14px;
    color: #c8000a;
    font-size: 21px;
    line-height: 1.45;
  }}
  .message p {{ margin: 0; }}
  table {{
    width: 100%;
    margin-top: 22px;
    border-collapse: collapse;
    table-layout: fixed;
    font-size: 14px;
  }}
  th, td {{
    padding: 10px 12px;
    border: 1px solid #9fb3c8;
    vertical-align: top;
    overflow-wrap: anywhere;
  }}
  th {{
    width: 180px;
    background: #dbe7f3;
    color: #173f5f;
    font-weight: 700;
    text-align: left;
  }}
  td {{ background: #ffffff; }}
  .footer {{
    margin-top: 30px;
    padding-top: 14px;
    border-top: 1px solid #c9d4df;
    color: #666666;
    font-family: Arial, Helvetica, sans-serif;
    font-size: 12px;
    text-align: center;
  }}
  .footer .datetime {{ margin-top: 4px; }}
  @media (max-width: 560px) {{
    .page {{ margin-top: 24px; }}
    .prohibition {{ width: 46px; height: 46px; }}
    .logo {{ font-size: 30px; }}
    .message {{ padding: 18px; }}
    .message h1 {{ font-size: 18px; }}
    th {{ width: 118px; }}
    th, td {{ padding: 9px; }}
  }}
</style>
</head>
<body>
  <main class="page">
    <header class="brand" aria-label="ifi1ter">
      <svg class="prohibition" viewBox="0 0 100 100" role="img" aria-label="禁止マーク" xmlns="http://www.w3.org/2000/svg">
        <circle cx="50" cy="50" r="42" fill="#ffffff" stroke="#d71920" stroke-width="11" />
        <line x1="21" y1="79" x2="79" y2="21" stroke="#d71920" stroke-width="11" stroke-linecap="round" />
      </svg>
      <div>
        <div class="logo">ifi<span class="one">1</span>ter</div>
        <div class="company">degital qrts</div>
      </div>
    </header>

    <section class="message">
      <h1>このWebサイトへのアクセスが禁止されています。</h1>
      <p>このサイト（さいと）は勉強（べんきょう）に使（つか）うものではありません。<br />
      もしどうしても見（み）たい場合（ばあい）は、先生（せんせい）に伝（つた）えましょう。</p>
    </section>

    <table>
      <tbody>
        <tr><th scope="row">URL</th><td id="blockedUrl">https://example.com/</td></tr>
        <tr><th scope="row">ブロック理由</th><td>動画配信</td></tr>
        <tr><th scope="row">IPアドレス</th><td>{display_ip}</td></tr>
        <tr><th scope="row">認証ユーザー名</th><td>ゲストユーザー（GIGA端末）</td></tr>
      </tbody>
    </table>

    <footer class="footer">
      <div>ifi1ter / © 1999 degital qrts Inc.</div>
      <div class="datetime">DateTime: <span id="blockedDateTime"></span></div>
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
