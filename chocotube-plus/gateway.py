"""玄関プロキシ（v1.61：Orange Pi 移行準備・自動フォールバック付き）。

将来構成「学校 → onrender.com（玄関）→ Tailscale Funnel → 自宅 Orange Pi」
のための仕組み。Pi が使えないときは Render 自身が本体として応答し、
復旧したら自動でプロキシに戻る。何かが使えなくなる状態を作らないことが目的。

環境変数（すべて未設定ならこのモジュールは何も組み込まず、従来挙動と同一）:
- PROXY_TARGET_URL: 設定時のみ玄関プロキシとして動作する（転送先は Pi の
  Funnel URL 想定）。未設定・不正な値のときはプロキシを組み込まない。
- PROXY_SHARED_SECRET: 設定時、転送リクエストに共有シークレットヘッダー
  （X-Proxy-Secret）を付ける。クライアントが同名ヘッダーを送ってきても
  必ず上書きする（偽装防止）。
- PROXY_REQUIRE_SECRET: Pi 側用。値そのものが共有シークレット。設定時、
  X-Proxy-Secret が一致しないリクエストを 403 で弾く（Funnel URL への
  直アクセス対策）。例外は死活確認用の /version と /healthz のみ。
  未設定時は一切チェックしない。

フォールバックの方針（丁寧に・二重処理を絶対に避ける）:
- 転送先へ「届いていないことが確実」な失敗（接続拒否・DNS失敗・
  接続タイムアウト・接続プール待ちタイムアウト）のときだけ、その
  リクエストをこのサーバーの本体で処理し直す。ボディは再送用に
  バッファする（上限超過分はストリーミング転送し、フォールバック対象外）。
- 送信済みかもしれない失敗（読み取り／書き込みタイムアウト等）では
  フォールバックしない。GET でも視聴回数・ダウンロード回数の消費など
  副作用があり得るため、メソッドによらずこの方針で統一する。
- 転送先アプリ自体の 500 等はそのまま返す（本体で処理し直さない）。
- サーキットブレーカー: 連続失敗で回路を開き本体応答へ切り替え、
  クールダウン後のプローブ成功で自動的にプロキシへ戻る。

接続元IPの扱い:
- プロキシは X-Forwarded-For を「実クライアントIP 1件だけ」に作り直して
  転送する（クライアントが送ってきた XFF は信用せず捨てる）。
- Pi 側は PROXY_REQUIRE_SECRET で「Render 経由であること」を検証してから
  本体に渡すため、直アクセスによる XFF 偽装は門前で弾かれる。
"""

from __future__ import annotations

import asyncio
import hmac
import ipaddress
import json
import logging
import os
import time
from urllib.parse import parse_qs, urlsplit

import httpx
from starlette.types import ASGIApp, Message, Receive, Scope, Send

logger = logging.getLogger("gateway")

SECRET_HEADER = "x-proxy-secret"
# プロキシ中でもこのサーバー自身が応答するパス（モード確認用）。
LOCAL_ONLY_PATHS = {"/api/health/proxy"}
# シークレット検証の例外（死活確認だけは直アクセスでも通す）。
# /api/health や /api/health/deep は外部チェック・実検索を起こすため
# 例外にしない（直アクセスでの濫用防止）。
SECRET_GATE_EXEMPT_PATHS = {"/version", "/healthz"}

_HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "trailers",
    "transfer-encoding",
    "upgrade",
}

# 接続フェーズで失敗し「転送先に届いていないことが確実」な例外。
# ConnectTimeout は ConnectError のサブクラスなのでここに含まれる。
_NOT_DELIVERED_ERRORS = (httpx.ConnectError, httpx.PoolTimeout)

_DEFAULT_BODY_BUFFER_LIMIT = 16 * 1024 * 1024  # 16MB


def _valid_target_url(raw: str) -> str | None:
    text = (raw or "").strip()
    if not text:
        return None
    try:
        parts = urlsplit(text)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return None
    return text.rstrip("/")


# ── 帯域保護（v2.74） ─────────────────────────────────────────────
# 玄関プロキシは Pi の応答をそのまま Render から流すため、Pi 側が
# ダウンロード本体を同一ドメイン中継すると、メディアのバイト列が
# Pi → Render → ブラウザと流れ、Render 無料枠（月5GB）を直接食う。
# 実測（2026-12-23）では当月の送信量の約97%が /download の中継だった。
# そこで玄関側で、大型のダウンロード応答は本体を流さず、取得元URLへ
# 302で直接誘導する（本体は取得元→ブラウザ直行、Render帯域ゼロ）。
# Pi 側の版が古く中継を続けていても、Render 側のこの判定だけで止まる。
# 認証・回数消費は Pi 側で応答開始前に済んでいるため、302化しても
# 権限判定やカウントは壊れない。小さいファイルは従来通り中継し、
# ファイル名付き保存を保つ。
_LARGE_DOWNLOAD_BYTES = 1_000_000
_DL_DIRECT_HOST_SUFFIXES = (".googlevideo.com", ".ytimg.com")
_DL_DIRECT_EXACT_HOSTS = {
    "rue-cobalt.xenon.zone": ("/tunnel",),
    "api.cobalt.liubquanti.click": ("/tunnel",),
    "cobaltapi.cjs.nz": ("/tunnel",),
    "typetype.1356.horse": ("/api/downloader/jobs/",),
    "wt-piped.strangled.net": ("/api/downloader/jobs/",),
    "api.princetechn.com": ("/dl/",),
}
_DL_DIRECT_HOST_SUFFIX_PATHS = (
    (".ducks.party", ("/videoplayback",)),
    (".private.coffee", ("/videoplayback",)),
)


def _download_direct_url(scope: Scope) -> str | None:
    """リクエストの url パラメータが、直接誘導してよい取得元URLなら返す。
    許可ホストは本体 routers/videos/download.py の _host_allowed と同じ範囲。
    玄関がオープンプロキシ化しないよう、範囲外は誘導しない。"""
    if scope.get("path", "") != "/download":
        return None
    if scope.get("method", "GET").upper() != "GET":
        return None
    query = scope.get("query_string", b"").decode("latin-1")
    url = (parse_qs(query).get("url") or [""])[0]
    if not url:
        return None
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or not host:
        return None
    prefixes = _DL_DIRECT_EXACT_HOSTS.get(host)
    if prefixes is not None:
        return url if any(parts.path.startswith(p) for p in prefixes) else None
    for suffix, paths in _DL_DIRECT_HOST_SUFFIX_PATHS:
        if host.endswith(suffix):
            return url if any(parts.path.startswith(p) for p in paths) else None
    if any(host == suffix[1:] or host.endswith(suffix)
           for suffix in _DL_DIRECT_HOST_SUFFIXES):
        return url
    return None


def _large_download_redirect(scope: Scope, status: int, headers) -> str | None:
    """Pi の応答が大型ダウンロード本体なら、302先の取得元URLを返す。
    それ以外（小さい・エラー頁・対象外パス）は None で従来通り流す。"""
    if status not in (200, 206):
        return None
    direct = _download_direct_url(scope)
    if direct is None:
        return None
    media_type = (headers.get("content-type") or "").split(";")[0].strip().lower()
    if media_type in ("text/html", "application/json", "text/plain"):
        return None
    raw_length = (headers.get("content-length") or "").strip()
    if raw_length.isdigit():
        return direct if int(raw_length) > _LARGE_DOWNLOAD_BYTES else None
    # サイズ不明のメディア応答は大型の可能性が高いため安全側で直接誘導する。
    if media_type.startswith(("video/", "audio/")) or media_type == "application/octet-stream":
        return direct
    return None


class GatewayController:
    """サーキットブレーカーの状態と転送用クライアントを保持する。

    状態遷移:
      closed（プロキシ中） --連続失敗が閾値到達--> open（本体応答）
      open --プローブ成功--> closed
    """

    def __init__(
        self,
        target_url: str,
        shared_secret: str | None = None,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        health_interval: float = 30.0,
        probe_interval: float = 15.0,
        failure_threshold: int = 3,
        body_buffer_limit: int = _DEFAULT_BODY_BUFFER_LIMIT,
        connect_timeout: float = 5.0,
        read_timeout: float = 60.0,
    ) -> None:
        self.target_url = target_url.rstrip("/")
        self.shared_secret = shared_secret or None
        self.health_interval = health_interval
        self.probe_interval = probe_interval
        self.failure_threshold = max(1, failure_threshold)
        self.body_buffer_limit = body_buffer_limit
        self.client = httpx.AsyncClient(
            transport=transport,
            follow_redirects=False,
            timeout=httpx.Timeout(
                connect=connect_timeout,
                read=read_timeout,
                write=30.0,
                pool=connect_timeout,
            ),
            limits=httpx.Limits(max_connections=100, max_keepalive_connections=20),
        )
        self.state = "closed"  # "closed"=プロキシ中 / "open"=本体応答中
        self.consecutive_failures = 0
        self.next_probe_at = 0.0
        self.probe_in_flight = False
        self.health_task: asyncio.Task | None = None
        self.last_transition_at: float | None = None

    def status(self) -> dict:
        return {
            "mode": "proxy" if self.state == "closed" else "fallback",
            "consecutive_failures": self.consecutive_failures,
            "last_transition_at": (
                time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(self.last_transition_at))
                if self.last_transition_at
                else None
            ),
        }

    def record_success(self) -> None:
        self.consecutive_failures = 0
        if self.state == "open":
            self.state = "closed"
            self.last_transition_at = time.time()
            logger.info("gateway: 転送先の復旧を確認、プロキシへ戻りました")

    def record_failure(self, reason: str) -> None:
        self.consecutive_failures += 1
        if self.state == "closed" and self.consecutive_failures >= self.failure_threshold:
            self.state = "open"
            self.next_probe_at = time.monotonic() + self.probe_interval
            self.last_transition_at = time.time()
            logger.warning(
                "gateway: 転送先への連続失敗（%d回: %s）、本体応答へ切り替えました",
                self.consecutive_failures,
                reason,
            )

    async def probe_once(self) -> bool:
        """転送先の /version を1回確認する。成功なら True。"""
        if self.probe_in_flight:
            return self.state == "closed"
        self.probe_in_flight = True
        try:
            headers = {"user-agent": "abehiroshi-gateway-healthcheck"}
            if self.shared_secret:
                headers[SECRET_HEADER] = self.shared_secret
            # Funnel 経由は応答が1秒前後かかり、間欠的に空応答・タイムアウト
            # になることがある（2026-12-22実測）。1回の瞬断で失敗に数えず、
            # 接続系の失敗だけ1秒置いて1回だけ取り直す。HTTP応答が返った
            # 場合（403等）は取り直さない（設定不整合を早く検知するため）。
            resp = None
            last_exc: Exception | None = None
            for attempt in range(2):
                try:
                    resp = await self.client.get(
                        f"{self.target_url}/version",
                        headers=headers,
                        timeout=httpx.Timeout(
                            connect=5.0, read=8.0, write=5.0, pool=5.0),
                    )
                    break
                except Exception as exc:
                    last_exc = exc
                    if attempt == 0:
                        await asyncio.sleep(1.0)
            if resp is None:
                raise last_exc if last_exc is not None else RuntimeError("probe")
            ok = False
            if resp.status_code == 200:
                try:
                    data = resp.json()
                    ok = isinstance(data, dict) and "ver" in data
                except ValueError:
                    ok = False
            if ok:
                self.record_success()
            else:
                self.record_failure(f"health HTTP {resp.status_code}")
                if self.state == "open":
                    self.next_probe_at = time.monotonic() + self.probe_interval
            return ok
        except Exception as exc:  # 死活確認の失敗はすべて「使えない」扱い
            self.record_failure(f"health {type(exc).__name__}")
            if self.state == "open":
                self.next_probe_at = time.monotonic() + self.probe_interval
            return False
        finally:
            self.probe_in_flight = False

    async def _health_loop(self) -> None:
        while True:
            interval = self.probe_interval if self.state == "open" else self.health_interval
            await asyncio.sleep(max(0.05, interval))
            try:
                await self.probe_once()
            except asyncio.CancelledError:
                raise
            except Exception:  # ループ自体は絶対に止めない
                logger.exception("gateway: ヘルスチェックで予期しないエラー")

    def ensure_health_task(self) -> None:
        if self.health_interval <= 0 and self.probe_interval <= 0:
            return
        task = self.health_task
        if task is None or task.done():
            self.health_task = asyncio.create_task(self._health_loop())

    async def stop(self) -> None:
        if self.health_task is not None:
            self.health_task.cancel()
            await asyncio.gather(self.health_task, return_exceptions=True)
            self.health_task = None
        await self.client.aclose()


class GatewayProxyMiddleware:
    """転送先（Pi）へプロキシし、使えないときは本体で応答する。"""

    def __init__(self, app: ASGIApp, controller: GatewayController) -> None:
        self.app = app
        self.controller = controller

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            # WebSocket は現行アプリで未使用（確認済み）。将来使う場合は
            # プロキシ対象外として本体へ素通しする点に注意。
            await self.app(scope, receive, send)
            return
        if scope.get("path", "") in LOCAL_ONLY_PATHS:
            await self.app(scope, receive, send)
            return
        controller = self.controller
        controller.ensure_health_task()
        if controller.state == "open":
            if time.monotonic() >= controller.next_probe_at and not controller.probe_in_flight:
                # 復旧確認は裏で走らせ、このリクエストは本体で応答する。
                controller.next_probe_at = time.monotonic() + controller.probe_interval
                asyncio.create_task(controller.probe_once())
            await self.app(scope, receive, send)
            return
        await self._proxy_or_fallback(scope, receive, send)

    async def _read_body_prefix(
        self, receive: Receive
    ) -> tuple[bytes | None, list[bytes], bool, bool]:
        """ボディを上限まで先読みする。

        戻り値: (全量バッファ済みボディ or None, 先読み済みチャンク,
                 受信完了か, 切断か)
        上限超過時はフォールバック対象外として、先読み分＋残りを
        ストリーミング転送に回す。
        """
        chunks: list[bytes] = []
        total = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return None, chunks, False, True
            if message["type"] != "http.request":
                continue
            chunk = message.get("body", b"")
            if chunk:
                chunks.append(chunk)
                total += len(chunk)
            complete = not message.get("more_body", False)
            if total > self.controller.body_buffer_limit:
                return None, chunks, complete, False
            if complete:
                return b"".join(chunks), chunks, True, False

    def _build_request_headers(self, scope: Scope) -> dict[str, str]:
        connection_tokens: set[str] = set()
        for raw_name, raw_value in scope.get("headers", []):
            if raw_name.decode("latin-1").lower() == "connection":
                connection_tokens = {
                    token.strip().lower()
                    for token in raw_value.decode("latin-1").split(",")
                    if token.strip()
                }
        skip = _HOP_BY_HOP | connection_tokens | {
            "host",
            "content-length",
            SECRET_HEADER,
            "x-forwarded-for",
            "x-forwarded-proto",
            "x-forwarded-host",
            "x-forwarded-port",
            "forwarded",
        }
        headers: dict[str, str] = {}
        host = ""
        for raw_name, raw_value in scope.get("headers", []):
            name = raw_name.decode("latin-1").lower()
            value = raw_value.decode("latin-1")
            if name == "host":
                host = value
            if name in skip:
                continue
            if name in headers:
                headers[name] = f"{headers[name]}, {value}"
            else:
                headers[name] = value
        client = scope.get("client")
        if client and client[0]:
            # 実クライアントIP 1件だけを渡す（受信した XFF は信用しない）。
            # Render 前段経由（接続元がプライベート）では Cloudflare が
            # 上書きする CF-Connecting-IP が実クライアント（v1.71）。
            real_ip = str(client[0])
            try:
                peer = ipaddress.ip_address(real_ip)
            except ValueError:
                peer = None
            if peer is not None and any(
                peer in ipaddress.ip_network(cidr)
                for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
                             "100.64.0.0/10", "127.0.0.0/8", "::1/128",
                             "fc00::/7", "fe80::/10")
            ):
                cf_ip = headers.get("cf-connecting-ip", "").strip()
                try:
                    real_ip = ipaddress.ip_address(cf_ip).compressed
                except ValueError:
                    pass
            headers["x-forwarded-for"] = real_ip
        headers["x-forwarded-proto"] = scope.get("scheme", "http")
        if host:
            headers["x-forwarded-host"] = host
        if "accept-encoding" not in headers:
            headers["accept-encoding"] = "identity"
        if self.controller.shared_secret:
            headers[SECRET_HEADER] = self.controller.shared_secret
        return headers

    async def _proxy_or_fallback(self, scope: Scope, receive: Receive, send: Send) -> None:
        controller = self.controller
        body, prefix_chunks, body_complete, disconnected = await self._read_body_prefix(receive)
        if disconnected:
            return
        raw_path = scope.get("raw_path") or scope.get("path", "/").encode("utf-8")
        url = controller.target_url + raw_path.decode("latin-1")
        query = scope.get("query_string", b"")
        if query:
            url += "?" + query.decode("latin-1")

        if body is not None:
            content: bytes | object = body
        else:
            # 上限超過: 先読み分＋残りをストリーミングで転送する。
            # ボディを保持していないため、失敗しても本体では処理し直さない。
            async def stream_body():
                for chunk in prefix_chunks:
                    yield chunk
                if body_complete:
                    return
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    if message["type"] != "http.request":
                        continue
                    chunk = message.get("body", b"")
                    if chunk:
                        yield chunk
                    if not message.get("more_body", False):
                        return

            content = stream_body()

        request = controller.client.build_request(
            scope.get("method", "GET"),
            url,
            headers=self._build_request_headers(scope),
            content=content,
        )
        try:
            response = await controller.client.send(request, stream=True)
        except _NOT_DELIVERED_ERRORS as exc:
            # 転送先に届いていないことが確実な失敗。
            controller.record_failure(type(exc).__name__)
            if body is not None:
                logger.warning(
                    "gateway: 転送先へ接続できないため本体で応答します (%s %s)",
                    scope.get("method", "GET"),
                    scope.get("path", ""),
                )
                await self.app(scope, _replay_receive(body), send)
            else:
                await self._send_error(scope, send, 502, "転送先へ接続できませんでした")
            return
        except httpx.TransportError as exc:
            # 送信済みかもしれない失敗。POST等は二重処理を避けるため本体では
            # 処理し直さず、502 を返す。GET/HEAD は冪等で、Funnel の空応答
            # （RemoteProtocolError）等で画面が開けなくなる方が実害が大きい
            # ため、ボディを保持している場合に限り本体で応答し直す
            # （2026-12-22、Funnel空応答を実測）。
            controller.record_failure(type(exc).__name__)
            method = scope.get("method", "GET").upper()
            if body is not None and method in ("GET", "HEAD"):
                logger.warning(
                    "gateway: 転送中に失敗したため本体で応答します (%s %s: %s)",
                    method,
                    scope.get("path", ""),
                    type(exc).__name__,
                )
                await self.app(scope, _replay_receive(body), send)
                return
            logger.warning(
                "gateway: 転送中に失敗しました（本体での再処理はしません）: %s",
                type(exc).__name__,
            )
            await self._send_error(scope, send, 502, "転送先へ接続できませんでした")
            return
        # 応答ヘッダーが返ってきた時点で転送先は生きている（500 でも同様）。
        # ただし 401/403 はシークレット不一致（Pi側ゲート）でも返り、その
        # 場合は全リクエストが弾かれ続けるのに成功扱いで失敗カウントが
        # 消え、ブレーカーが開かなくなる。401/403 では成功も失敗も記録
        # せず、死活確認（/version の中身まで検証）の判定に委ねる。
        if response.status_code not in (401, 403):
            controller.record_success()
        # v2.74 帯域保護: 大型ダウンロード本体は Render を通さず取得元へ
        # 302する。応答ヘッダー受信時点で判定し、本体は1バイトも流さない。
        direct = _large_download_redirect(scope, response.status_code, response.headers)
        if direct is not None:
            await response.aclose()
            logger.warning(
                "gateway: 大型ダウンロードを帯域保護のため取得元へ直接誘導しました")
            await send({
                "type": "http.response.start",
                "status": 302,
                "headers": [
                    (b"location", direct.encode("utf-8")),
                    (b"content-length", b"0"),
                    (b"cache-control", b"private, no-store"),
                ],
            })
            await send({"type": "http.response.body", "body": b"", "more_body": False})
            return
        await self._stream_response(response, send)

    async def _stream_response(self, response: httpx.Response, send: Send) -> None:
        connection_tokens: set[str] = set()
        for raw_name, raw_value in response.headers.raw:
            if raw_name.decode("latin-1").lower() == "connection":
                connection_tokens = {
                    token.strip().lower()
                    for token in raw_value.decode("latin-1").split(",")
                    if token.strip()
                }
        skip = _HOP_BY_HOP | connection_tokens | {SECRET_HEADER}
        raw_headers = [
            (name, value)
            for name, value in response.headers.raw
            if name.decode("latin-1").lower() not in skip
        ]
        try:
            await send(
                {
                    "type": "http.response.start",
                    "status": response.status_code,
                    "headers": raw_headers,
                }
            )
            # 圧縮済み応答はヘッダーと本体を一致させるため生バイト列のまま
            # 流す。無圧縮なら通常の読み取りでよい。
            encoding = response.headers.get("content-encoding", "").strip().lower()
            stream = (
                response.aiter_raw()
                if encoding and encoding != "identity"
                else response.aiter_bytes()
            )
            async for chunk in stream:
                if chunk:
                    await send(
                        {"type": "http.response.body", "body": chunk, "more_body": True}
                    )
            await send({"type": "http.response.body", "body": b"", "more_body": False})
        except Exception:
            # クライアント切断や転送先の途中切断。ヘッダー送信後は
            # フォールバックできないため、ストリームを打ち切るだけにする。
            logger.warning("gateway: レスポンス転送を打ち切りました")
        finally:
            await response.aclose()

    async def _send_error(self, scope: Scope, send: Send, status: int, message: str) -> None:
        path = scope.get("path", "")
        if path.startswith("/api/"):
            body = json.dumps(
                {"ok": False, "error": "gateway_unavailable", "message": message},
                ensure_ascii=False,
            ).encode("utf-8")
            content_type = b"application/json; charset=utf-8"
        else:
            body = (
                "<!DOCTYPE html><html lang=\"ja\"><head><meta charset=\"utf-8\">"
                f"<title>{status}</title></head><body><p>{message}。"
                "しばらくしてから再読み込みしてください。</p></body></html>"
            ).encode("utf-8")
            content_type = b"text/html; charset=utf-8"
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [
                    (b"content-type", content_type),
                    (b"content-length", str(len(body)).encode("ascii")),
                    (b"cache-control", b"no-store"),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body, "more_body": False})


def _replay_receive(body: bytes) -> Receive:
    """バッファ済みボディを本体へ渡すための receive を作る。"""
    sent = False

    async def receive() -> Message:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        # 本体側の切断監視が誤作動しないよう、切断通知は送らず待機する
        # （応答完了時にタスクごとキャンセルされる）。
        await asyncio.Event().wait()
        return {"type": "http.disconnect"}  # pragma: no cover

    return receive


class SecretGateMiddleware:
    """Pi 側の直アクセス対策。共有シークレットが一致しないと 403。"""

    def __init__(self, app: ASGIApp, secret: str) -> None:
        self.app = app
        self._secret = secret

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        if path in SECRET_GATE_EXEMPT_PATHS:
            await self.app(scope, receive, send)
            return
        provided = ""
        for raw_name, raw_value in scope.get("headers", []):
            if raw_name.decode("latin-1").lower() == SECRET_HEADER:
                provided = raw_value.decode("latin-1")
                break
        if not provided or not hmac.compare_digest(provided, self._secret):
            client = scope.get("client")
            logger.warning(
                "gateway: シークレット不一致のため直アクセスを拒否 (%s %s from %s)",
                scope.get("method", "GET"),
                path,
                client[0] if client else "unknown",
            )
            body = json.dumps(
                {"ok": False, "error": "forbidden"}, ensure_ascii=False
            ).encode("utf-8")
            await send(
                {
                    "type": "http.response.start",
                    "status": 403,
                    "headers": [
                        (b"content-type", b"application/json; charset=utf-8"),
                        (b"content-length", str(len(body)).encode("ascii")),
                        (b"cache-control", b"no-store"),
                    ],
                }
            )
            await send({"type": "http.response.body", "body": body, "more_body": False})
            return
        # 検証済みシークレットは下流（ログ等）に残さない。
        scope = dict(scope)
        scope["headers"] = [
            (name, value)
            for name, value in scope.get("headers", [])
            if name.decode("latin-1").lower() != SECRET_HEADER
        ]
        await self.app(scope, receive, send)


_active_controller: GatewayController | None = None


def status() -> dict:
    """現在の玄関プロキシ状態（/api/health/proxy 用。秘密情報は含まない）。"""
    if _active_controller is None:
        return {"mode": "disabled", "consecutive_failures": 0, "last_transition_at": None}
    return _active_controller.status()


def install(app) -> GatewayController | None:
    """環境変数に応じてミドルウェアを組み込む。

    未設定時は一切組み込まず None を返す（従来挙動と完全同一）。
    組み込む場合は既存ミドルウェアより外側に入るため、main.py では
    最後に呼ぶこと。シークレット検証はプロキシより外側に置く
    （このインスタンス自体を守ってから転送するため）。
    """
    global _active_controller
    raw_target = os.environ.get("PROXY_TARGET_URL", "")
    target_url = _valid_target_url(raw_target)
    shared_secret = (os.environ.get("PROXY_SHARED_SECRET") or "").strip() or None
    require_secret = (os.environ.get("PROXY_REQUIRE_SECRET") or "").strip() or None

    controller: GatewayController | None = None
    if raw_target.strip() and target_url is None:
        logger.error(
            "gateway: PROXY_TARGET_URL が不正なため玄関プロキシを無効化しました"
            "（本体応答のまま稼働します）"
        )
    if target_url is not None:
        controller = GatewayController(target_url, shared_secret)
        _active_controller = controller
        app.add_middleware(GatewayProxyMiddleware, controller=controller)
        logger.info("gateway: 玄関プロキシを有効化しました")
    if require_secret is not None:
        app.add_middleware(SecretGateMiddleware, secret=require_secret)
        logger.info("gateway: シークレット検証を有効化しました")
    return controller
