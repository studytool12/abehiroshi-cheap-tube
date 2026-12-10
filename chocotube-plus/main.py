import asyncio
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import RedirectResponse

import core
from routers import browse, health, owner, pages, static, vip
from routers.proxy import proxy, thumb
from routers.videos import watch, channel, shorts, search, download
from routers.tool import youtube as tool_youtube
from routers.tool import game as tool_game
from routers.tool import programing as tool_programing
from routers.tool import proxy as tool_proxy

AUTH_COOKIE_NAME = "choco_auth"
AUTH_COOKIE_VALUE = "choco_session_ok"

# パスを完全一致 or prefix で許可するリスト（ログイン不要）
_PUBLIC_EXACT = {"/login", "/api/login", "/whats", "/version", "/api/site-settings", "/health", "/healthz", "/api/health", "/api/health/deep", "/api/feedback"}
# B10修正: /proxy/ を公開リストから外した（未認証で Invidious プロキシを
# 使えてしまい、無料枠の帯域を消費される恐れがあった）。前端は同一オリジン
# fetch で Cookie を送るため影響なし。/thumb/ も実在するルートがなく、
# 未認証で Wista ページが漏れる抜け道になっていたため外した。
_PUBLIC_PREFIX = ("/static/", "/photo/")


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
app.include_router(browse.router)
app.include_router(vip.router)
app.include_router(owner.router)
app.include_router(health.router)
app.include_router(tool_youtube.router)
app.include_router(tool_game.router)
app.include_router(tool_programing.router)
app.include_router(tool_proxy.router)

app.mount("/static", StaticFiles(directory="templates/static"), name="static")
app.mount("/photo", StaticFiles(directory="photo"), name="photo")
# ↓不明なパスは 404 を返す。Wista ツールは /tool/youtube/wista* の
# 専用ルートで提供されており、このフォールバックに依存していない。
# （旧仕様: 不明URLにも Wista ページを 200 で返していたため、404 が隠れていた）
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
app.add_middleware(StaticCacheMiddleware)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(BandwidthMiddleware)
app.add_middleware(NoStoreMiddleware)
app.add_middleware(BrotliMiddleware, minimum_size=500)
app.add_middleware(GZipMiddleware, minimum_size=500)
