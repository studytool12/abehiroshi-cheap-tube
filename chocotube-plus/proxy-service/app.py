"""Webプロキシ別サービス（Scramjet + wisp-server-python）。

本体サイト（abehiroshi-cheap）とは別ドメインで動く独立サービス。
本体が発行した短寿命の署名付きトークン（token_auth.py 参照）を持つ
プレミアム/owner だけが閲覧ページ・静的ファイル・/wisp/ を使える。
トークンなし・期限切れ・レベル不足は全て拒否し、オープンプロキシに
ならない。PROXY_TOKEN_SECRET 未設定時は認証が一切通らず、wisp
プロセスも起動しない（休眠状態）。

環境変数:
- PROXY_TOKEN_SECRET : 本体と共通の共有シークレット（必須）
- MAIN_SITE_URL      : 本体サイトのURL（既定 https://abehiroshi-cheap.onrender.com）
- WISP_PORT          : 内蔵 wisp の待受ポート（既定 6001、127.0.0.1 のみ）
- WISP_BANDWIDTH_KBPS: wisp の帯域制限 KB/s（既定 1024。中継経由のため
                       全利用者合算の上限になる）
- WISP_CONNECTIONS   : wisp の新規接続数制限（既定 300/分、合算）
- WISP_SESSION_MAX_MB: WebSocket 1接続あたりの転送量上限 MB（既定 500）
- WISP_WS_URL        : 外部 wisp を使う場合の接続先（設定時は内蔵 wisp
                       を起動しない。Pi で systemd 常駐させる場合用）
- WISP_AUTOSTART     : "0" で内蔵 wisp の自動起動を止める（テスト用）

Pi 移行時もこのサービスをそのまま Pi 上で常駐させ、本体側の
WEB_PROXY_SERVICE_URL を差し替えるだけでよい。
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse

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


def _env_int(name: str, default: int, minimum: int = 1) -> int:
    try:
        value = int(os.environ.get(name, ""))
    except (TypeError, ValueError):
        return default
    return value if value >= minimum else default


def _wisp_ws_url() -> str:
    external = (os.environ.get("WISP_WS_URL") or "").strip()
    if external.startswith(("ws://", "wss://")):
        return external
    return f"ws://127.0.0.1:{_env_int('WISP_PORT', 6001)}/wisp/"


# ── wisp プロセス管理 ────────────────────────────────────────────────
# 内蔵 wisp は 127.0.0.1 のみに待ち受け、外部からは認証付きの
# /wisp/ 中継経由でしか到達できない。落ちたら自動再起動する。
# シークレット未設定（休眠）・外部 wisp 指定時は起動しない。

class WispSupervisor:
    def __init__(self) -> None:
        self.process: asyncio.subprocess.Process | None = None
        self.task: asyncio.Task | None = None
        self.restarts = 0

    @property
    def running(self) -> bool:
        return self.process is not None and self.process.returncode is None

    def _should_run(self) -> bool:
        if os.environ.get("WISP_AUTOSTART") == "0":
            return False
        if (os.environ.get("WISP_WS_URL") or "").strip():
            return False
        return bool(_secret())

    async def _loop(self) -> None:
        backoff = 1.0
        while True:
            if not self._should_run():
                await self._stop_process()
                await asyncio.sleep(5)
                continue
            if not self.running:
                try:
                    self.process = await asyncio.create_subprocess_exec(
                        sys.executable, "-m", "wisp.server",
                        "--host", "127.0.0.1",
                        "--port", str(_env_int("WISP_PORT", 6001)),
                        "--limits",
                        "--bandwidth", str(_env_int("WISP_BANDWIDTH_KBPS", 1024)),
                        "--connections", str(_env_int("WISP_CONNECTIONS", 300)),
                        "--window", "60",
                        "--threads", "1",
                        "--log-level", "warning",
                        # --allow-private / --allow-loopback は付けない。
                        # プライベート/ループバック宛先は既定で遮断され、
                        # LAN・管理画面への SSRF を防ぐ。
                        stdout=asyncio.subprocess.DEVNULL,
                        stderr=asyncio.subprocess.DEVNULL,
                        # wisp は子プロセスを持つため、プロセスグループ
                        # ごと止められるよう新しいセッションで起動する。
                        start_new_session=True,
                    )
                    logger.info("wisp プロセスを起動しました")
                    backoff = 1.0
                except Exception:
                    logger.exception("wisp プロセスの起動に失敗しました")
                    await asyncio.sleep(backoff)
                    backoff = min(backoff * 2, 30.0)
                    continue
            try:
                await asyncio.wait_for(self.process.wait(), timeout=5)
                # ここに来たら wisp が終了している。再起動する。
                self.restarts += 1
                logger.warning("wisp プロセスが終了しました。再起動します")
                self.process = None
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 30.0)
            except asyncio.TimeoutError:
                continue

    async def _stop_process(self) -> None:
        proc = self.process
        self.process = None
        if proc is not None and proc.returncode is None:
            try:
                os.killpg(proc.pid, 15)
            except (ProcessLookupError, PermissionError):
                proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=5)
            except asyncio.TimeoutError:
                try:
                    os.killpg(proc.pid, 9)
                except (ProcessLookupError, PermissionError):
                    proc.kill()

    async def start(self) -> None:
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self.task is not None:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
            self.task = None
        await self._stop_process()


supervisor = WispSupervisor()


@asynccontextmanager
async def lifespan(app: FastAPI):
    await supervisor.start()
    yield
    await supervisor.stop()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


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
                        headers={"Cache-Control": "no-store"})


# /auth の試行レート制限（IPごと・10分で30回まで）。
_auth_failures: dict[str, list[float]] = {}


def _auth_rate_ok(ip: str) -> bool:
    now = time.time()
    hits = [t for t in _auth_failures.get(ip, []) if now - t < 600]
    _auth_failures[ip] = hits
    return len(hits) < 30


def _record_auth_failure(ip: str) -> None:
    _auth_failures.setdefault(ip, []).append(time.time())
    if len(_auth_failures) > 1000:
        _auth_failures.clear()


@app.get("/healthz")
async def healthz():
    return {
        "ok": True,
        "configured": bool(_secret()),
        "wisp_running": supervisor.running,
        "wisp_external": bool((os.environ.get("WISP_WS_URL") or "").strip()),
    }


@app.get("/auth")
async def auth(request: Request, token: str = ""):
    client_ip = request.client.host if request.client else "unknown"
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
        _secret(), "session", payload["level"], token_auth.SESSION_TTL_SECONDS)
    response = RedirectResponse(url="/", status_code=302)
    secure = request.headers.get("x-forwarded-proto", request.url.scheme) == "https"
    response.set_cookie(
        COOKIE_NAME, session,
        max_age=token_auth.SESSION_TTL_SECONDS,
        httponly=True, secure=secure, samesite="lax", path="/",
    )
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/")
async def index(request: Request):
    if _session_payload(request.cookies) is None:
        return _error_page(
            401, "ログインが必要です",
            "このページは本体サイトのプレミアム/owner向け機能です。"
            "本体サイトから入ってください。セッションが切れた場合も、"
            "本体サイトから入り直すと再発行されます。")
    try:
        html = PAGE_PATH.read_text(encoding="utf-8")
    except OSError:
        return _error_page(500, "ページを読み込めませんでした",
                           "サーバー側の問題です。本体サイトへ戻ってください。")
    html = html.replace("__MAIN_SITE_URL__", _main_site_url())
    return HTMLResponse(html, headers={
        "Cache-Control": "no-store",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
    })


_SW_JS = """importScripts("/static/vendor/controller/controller.sw.js");
self.addEventListener("fetch", (event) => {
  if ($scramjetController.shouldRoute(event)) {
    event.respondWith($scramjetController.route(event));
  }
});
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
"""


@app.get("/sw.js")
async def service_worker(request: Request):
    if _session_payload(request.cookies) is None:
        return JSONResponse({"ok": False, "error": "unauthorized"}, status_code=401)
    return HTMLResponse(_SW_JS, media_type="text/javascript; charset=utf-8",
                        headers={"Cache-Control": "no-store",
                                 "Service-Worker-Allowed": "/"})


@app.get("/static/vendor/{path:path}")
async def vendor_static(request: Request, path: str):
    if _session_payload(request.cookies) is None:
        return JSONResponse({"ok": False, "error": "unauthorized"}, status_code=401)
    target = (VENDOR_DIR / path).resolve()
    if VENDOR_DIR.resolve() not in target.parents or not target.is_file():
        return JSONResponse({"ok": False, "error": "not_found"}, status_code=404)
    return FileResponse(
        target,
        media_type=_MEDIA_TYPES.get(target.suffix, "application/octet-stream"),
        headers={"Cache-Control": "private, max-age=86400"},
    )


@app.websocket("/wisp/")
async def wisp_relay(websocket: WebSocket):
    if _session_payload(websocket.cookies) is None:
        await websocket.close(code=4401)
        return
    await websocket.accept()
    max_bytes = _env_int("WISP_SESSION_MAX_MB", 500) * 1024 * 1024
    transferred = 0
    try:
        from websockets.asyncio.client import connect as ws_connect

        async with ws_connect(_wisp_ws_url(), max_size=None) as upstream:
            async def client_to_upstream() -> None:
                nonlocal transferred
                while True:
                    message = await websocket.receive()
                    if message["type"] == "websocket.disconnect":
                        return
                    data = message.get("bytes")
                    if data is None:
                        text = message.get("text")
                        data = text.encode("utf-8") if text is not None else b""
                    transferred += len(data)
                    if transferred > max_bytes:
                        return
                    await upstream.send(data)

            async def upstream_to_client() -> None:
                nonlocal transferred
                async for data in upstream:
                    if isinstance(data, str):
                        data = data.encode("utf-8")
                    transferred += len(data)
                    if transferred > max_bytes:
                        return
                    await websocket.send_bytes(data)

            tasks = [asyncio.create_task(client_to_upstream()),
                     asyncio.create_task(upstream_to_client())]
            try:
                done, pending = await asyncio.wait(
                    tasks, return_when=asyncio.FIRST_COMPLETED)
                for task in pending:
                    task.cancel()
                await asyncio.gather(*pending, return_exceptions=True)
            finally:
                for task in tasks:
                    task.cancel()
    except Exception:
        logger.warning("wisp 中継が切断されました")
    finally:
        try:
            await websocket.close()
        except Exception:
            pass
