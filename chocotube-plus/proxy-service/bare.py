"""Bare v3 サーバー（HTTPのみ）の自前実装。

学校iPad環境ではWebSocketが使えないため、Wisp（WebSocket必須）方式を
やめ、HTTPリクエスト/レスポンスだけで完結する Bare v3 プロトコル
（tomphttp/specifications の BareServerV3.md）を実装する。
フロントエンドは Scramjet + @mercuryworkshop/bare-transport。

セキュリティ設計:
- 宛先は http/https のみ。ホスト名はDNS解決し、解決された全IPが
  グローバルIPであることを検証してから、検証済みIPへ直接接続する
  （DNSリバインディング対策。TLSのSNI/証明書検証は本来のホスト名で
  行う）。プライベート/ループバック/リンクローカル/CGNAT等へは
  一切接続しないため、LAN・NAS・管理画面へのSSRFを防ぐ。
- リダイレクトは追従せず、そのままクライアントへ返す（追従先は
  次のリクエストとして改めて検証される）。
- ヘッダー名・値は厳密に検証し、CR/LF混入によるリクエスト
  スマグリングを防ぐ。hop-by-hopヘッダーは転送しない。
  Content-Length は実ボディ長と一致させるか、chunkedで送る。
- 帯域保護: 同時接続数上限、全体の速度制限（トークンバケット）、
  1レスポンスのサイズ上限、月間転送量上限（プロセス内集計）。

環境変数:
- BARE_BANDWIDTH_KBPS : 全体合算の速度制限 KB/s（既定 1024、0で無制限）
- BARE_CONCURRENCY    : 同時接続数上限（既定 128）
- BARE_MAX_RESPONSE_MB: 1レスポンスの上限 MB（既定 100）
- BARE_MONTHLY_MAX_MB : 月間転送量上限 MB（既定 4000。プロセス再起動で
                        集計はリセットされる点に注意）
- BARE_ALLOW_PRIVATE_FOR_TESTS: "1" のときだけプライベート宛先を許可
                        （ローカルテスト専用。本番では絶対に設定しない）
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import os
import re
import ssl
import time
from urllib.parse import quote, urlsplit

from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

logger = logging.getLogger("web-proxy-bare")

MAX_HEADER_VALUE = 3072  # Bare仕様の分割閾値
_MAX_REQUEST_BODY = 64 * 1024 * 1024
_CONNECT_TIMEOUT = 10.0
_READ_TIMEOUT = 30.0
# ボディ受信中の無通信タイムアウト。SSE・long-poll・一時停止する
# ストリームを30秒で切ると「途中で止まる」ため、ヘッダーより長く取る。
_BODY_READ_TIMEOUT = 120.0
_HEADER_NAME_RE = re.compile(r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$")

# 転送しない hop-by-hop / 危険ヘッダー（小文字）
_HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-connection", "proxy-authorization",
    "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade",
    "content-length", "host",
}
# Bare仕様: forward/pass 対象から除外する値
# cookie/authorization は本体セッション等の実ヘッダーを上流へ漏らさない。
# 取得先サイト向けのCookieは x-bare-headers 経由で渡るため影響なし。
_FORBIDDEN_FORWARD = {"connection", "transfer-encoding", "host", "origin", "referer",
                      "cookie", "authorization"}
_FORBIDDEN_PASS = {
    "vary", "connection", "transfer-encoding",
    "access-control-allow-headers", "access-control-allow-methods",
    "access-control-expose-headers", "access-control-max-age",
    "access-control-request-headers", "access-control-request-method",
    # 上流のSet-Cookie等をプロキシオリジンの実ヘッダーとして返さない
    # （セッション固定・上書きの入口になる）。取得先Cookieは
    # x-bare-headers 側で処理されるため影響なし。
    "set-cookie", "clear-site-data", "service-worker-allowed",
}

# Bare v3 の基本値（キャッシュ有効時は追加分も含む）
_BASE_FORWARD = ["accept-encoding", "accept-language"]
_BASE_FORWARD_CACHE = ["if-modified-since", "if-none-match", "cache-control"]
_BASE_PASS = ["content-encoding", "content-length", "last-modified"]
_BASE_PASS_CACHE = ["if-modified-since", "if-none-match", "cache-control"]


def _env_int(name: str, default: int, minimum: int = 0) -> int:
    try:
        value = int(os.environ.get(name, ""))
    except (TypeError, ValueError):
        return default
    return value if value >= minimum else default


def _allow_private() -> bool:
    return os.environ.get("BARE_ALLOW_PRIVATE_FOR_TESTS") == "1"


class BareError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def _error_response(err: BareError) -> JSONResponse:
    return JSONResponse(
        {"code": err.code, "message": err.message},
        status_code=err.status,
        headers={"Cache-Control": "no-store"},
    )


# ── 帯域・同時接続の制限 ─────────────────────────────────────────────

class _Limiter:
    """全体合算の速度制限（トークンバケット）と月間転送量集計。"""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._tokens = 0.0
        self._updated = time.monotonic()
        self._month = ""
        self._month_bytes = 0
        self.semaphore: asyncio.Semaphore | None = None
        self._semaphore_limit = 0

    def get_semaphore(self) -> asyncio.Semaphore:
        # ページ1枚で素材が数十件並ぶため、同時接続の枠が小さいと
        # 待ち切れず503になって画像等が欠ける。帯域は速度・月間上限で
        # 守るので、枠自体は広めに取る。
        limit = max(1, _env_int("BARE_CONCURRENCY", 128, 1))
        if self.semaphore is None or self._semaphore_limit != limit:
            self.semaphore = asyncio.Semaphore(limit)
            self._semaphore_limit = limit
        return self.semaphore

    async def throttle(self, nbytes: int) -> None:
        """nbytes 分だけ待つ。月間上限超過なら BareError。"""
        month = time.strftime("%Y-%m", time.gmtime())
        async with self._lock:
            if month != self._month:
                self._month = month
                self._month_bytes = 0
            self._month_bytes += nbytes
            monthly_max = _env_int("BARE_MONTHLY_MAX_MB", 4000) * 1024 * 1024
            if monthly_max and self._month_bytes > monthly_max:
                raise BareError(503, "BANDWIDTH_LIMIT",
                                "今月の転送量上限に達しました。")
            rate = _env_int("BARE_BANDWIDTH_KBPS", 1024) * 1024
            if not rate:
                return
            now = time.monotonic()
            self._tokens = min(rate, self._tokens + (now - self._updated) * rate)
            self._updated = now
            self._tokens -= nbytes
            # 負債に下限を設け、1チャンクの待ちが際限なく伸びないように
            # する（並行ストリームが多いと待ちが数十秒になり、ページが
            # 止まったように見えるため）。月間上限は別途厳密に守る。
            self._tokens = max(self._tokens, -3.0 * rate)
            wait = -self._tokens / rate if self._tokens < 0 else 0.0
        if wait > 0:
            await asyncio.sleep(wait)

    def check_monthly(self) -> None:
        """月間上限に達していたら接続前に BareError を投げる。

        ストリーミング中の throttle で初めて気付くと、既に200で
        応答が始まっているためエラー案内を出せず真っ白になる。"""
        month = time.strftime("%Y-%m", time.gmtime())
        used = self._month_bytes if month == self._month else 0
        monthly_max = _env_int("BARE_MONTHLY_MAX_MB", 4000) * 1024 * 1024
        if monthly_max and used >= monthly_max:
            raise BareError(503, "BANDWIDTH_LIMIT",
                            "今月の転送量上限に達しました。")

    def usage(self) -> dict:
        """今月の転送量（プロセス内集計）と上限。閲覧ページの表示用。"""
        month = time.strftime("%Y-%m", time.gmtime())
        used = self._month_bytes if month == self._month else 0
        return {
            "month": month,
            "used_bytes": used,
            "limit_bytes": _env_int("BARE_MONTHLY_MAX_MB", 4000) * 1024 * 1024,
        }


limiter = _Limiter()


# ── ヘッダー処理 ─────────────────────────────────────────────────────

def _valid_header(name: str, value: str) -> bool:
    if not _HEADER_NAME_RE.match(name):
        return False
    # CR/LF/NUL混入はスマグリングの元になるため厳密に弾く。
    return not any(ord(c) < 0x20 and c != "\t" or ord(c) == 0x7F for c in value)


def _join_split_headers(headers) -> dict[str, str]:
    """X-Bare-Headers の分割ヘッダー（X-Bare-Headers-0 等）を結合する。"""
    result: dict[str, str] = {}
    split: dict[int, str] = {}
    for name, value in headers.items():
        lower = name.lower()
        if lower == "x-bare-headers":
            result[lower] = value
        elif lower.startswith("x-bare-headers-"):
            suffix = lower[len("x-bare-headers-"):]
            if suffix.isdigit():
                if not value.startswith(";"):
                    raise BareError(400, "INVALID_BARE_HEADER",
                                    "分割ヘッダーの値がセミコロンで始まっていません。")
                split[int(suffix)] = value[1:]
    if split:
        if sorted(split) != list(range(len(split))):
            raise BareError(400, "INVALID_BARE_HEADER",
                            "分割ヘッダーの番号が連続していません。")
        result["x-bare-headers"] = "".join(split[i] for i in range(len(split)))
    return result


def _split_response_headers(headers: dict[str, str]) -> dict[str, str]:
    """X-Bare-Headers が長すぎる場合は仕様通り分割する。

    分割境界が空白・タブの直後だと、ヘッダー値末尾の空白が
    HTTP層で削られてJSONが壊れるため、境界を少し手前にずらす。"""
    value = headers.get("x-bare-headers", "")
    if len(value) <= MAX_HEADER_VALUE:
        return headers
    out = {k: v for k, v in headers.items() if k != "x-bare-headers"}
    pos = 0
    index = 0
    while pos < len(value):
        end = min(pos + MAX_HEADER_VALUE, len(value))
        while end > pos + 1 and end < len(value) and value[end - 1] in " \t":
            end -= 1
        out[f"x-bare-headers-{index}"] = ";" + value[pos:end]
        pos = end
        index += 1
    return out


def _parse_header_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [part.strip().lower() for part in raw.split(",") if part.strip()]


# ── 宛先検証（SSRF対策） ─────────────────────────────────────────────

async def _resolve_and_validate(host: str, port: int) -> list[str]:
    """ホスト名を解決し、全IPがグローバルであることを検証して接続先候補を返す。

    候補は解決順のまま全て返す。接続時に順に試すことで、IPv6が先に
    返るがIPv6経路が無い環境（Render等）でもIPv4へ落ちて接続できる。"""
    # IPリテラルはそのまま検証する。
    try:
        ip = ipaddress.ip_address(host)
        ips = [ip]
    except ValueError:
        loop = asyncio.get_running_loop()
        try:
            infos = await asyncio.wait_for(
                loop.getaddrinfo(host, port, proto=0), timeout=_CONNECT_TIMEOUT)
        except (OSError, asyncio.TimeoutError):
            raise BareError(502, "DNS_ERROR", "宛先ホスト名を解決できませんでした。")
        ips = []
        for info in infos:
            try:
                ips.append(ipaddress.ip_address(info[4][0]))
            except ValueError:
                continue
        if not ips:
            raise BareError(502, "DNS_ERROR", "宛先ホスト名を解決できませんでした。")
    if not _allow_private():
        for ip in ips:
            # is_global はプライベート/ループバック/リンクローカル/
            # CGNAT/マルチキャスト/予約済み等を全て除外する。
            # 1つでも非グローバルが混ざれば全体を拒否（リバインディング対策）。
            if not ip.is_global:
                raise BareError(403, "FORBIDDEN_DESTINATION",
                                "この宛先へは接続できません。")
            # ::127.0.0.1（IPv4互換形式）は is_global が True になる
            # ため、埋め込みIPv4が非グローバルなら明示的に拒否する。
            if isinstance(ip, ipaddress.IPv6Address) \
                    and int(ip) >> 32 == 0 and int(ip) > 1:
                embedded = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
                if not embedded.is_global:
                    raise BareError(403, "FORBIDDEN_DESTINATION",
                                    "この宛先へは接続できません。")
    seen: list[str] = []
    for ip in ips:
        text = str(ip)
        if text not in seen:
            seen.append(text)
    # IPv6経路が無い環境（Render等）でIPv6候補に先に当たると、
    # 接続タイムアウトまで待たされて表示が遅れる。IPv4を先に試す。
    seen.sort(key=lambda text: 1 if ":" in text else 0)
    # 候補が多すぎると全滅時の待ちが長くなるため上限を設ける。
    return seen[:6]


# ── 上流HTTPクライアント（検証済みIPへ直接接続） ─────────────────────

def _decode_header_text(raw: bytes) -> str:
    """ヘッダー行を文字列化する。

    規格上は latin-1 だが、生UTF-8で日本語を送る上流がある。
    UTF-8として正しく読める場合はそちらを優先し、文字化けを防ぐ。"""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("iso-8859-1")


class _Upstream:
    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        self.reader = reader
        self.writer = writer

    async def _readline(self, timeout: float = _READ_TIMEOUT) -> bytes:
        return await asyncio.wait_for(self.reader.readline(), timeout=timeout)

    async def read_response_head(self) -> tuple[int, str, list[tuple[str, str]]]:
        interim = 0
        while True:
            line = await self._readline()
            if not line:
                raise BareError(502, "UPSTREAM_CLOSED", "宛先が応答前に切断しました。")
            parts = _decode_header_text(line).strip().split(" ", 2)
            if len(parts) < 2 or not parts[0].startswith("HTTP/"):
                raise BareError(502, "UPSTREAM_INVALID", "宛先の応答が不正です。")
            try:
                status = int(parts[1])
            except ValueError:
                raise BareError(502, "UPSTREAM_INVALID", "宛先の応答が不正です。")
            status_text = parts[2] if len(parts) > 2 else ""
            headers: list[tuple[str, str]] = []
            total = 0
            while True:
                hline = await self._readline()
                total += len(hline)
                if total > 256 * 1024:
                    raise BareError(502, "UPSTREAM_INVALID", "宛先のヘッダーが大きすぎます。")
                if hline in (b"\r\n", b"\n", b""):
                    break
                text = _decode_header_text(hline).rstrip("\r\n")
                if text[:1] in (" ", "\t") and headers:  # obs-fold は前行へ連結
                    name, value = headers[-1]
                    headers[-1] = (name, value + " " + text.strip())
                    continue
                if ":" not in text:
                    # コロンの無い行1つで応答全体を落とさない。
                    # その行だけ捨てて、表示できる分は表示する。
                    continue
                name, value = text.split(":", 1)
                headers.append((name.strip(), value.strip()))
            if 100 <= status < 200 and status != 101:
                interim += 1
                if interim > 10:
                    raise BareError(502, "UPSTREAM_INVALID",
                                    "宛先の中間応答が多すぎます。")
                continue  # 1xx 中間応答は読み飛ばす
            if status == 101:
                raise BareError(502, "UPSTREAM_INVALID",
                                "WebSocketアップグレードは対応していません。")
            if not 200 <= status <= 599:
                # ブラウザのResponseが受け付けないステータスをそのまま
                # 渡すと、クライアント側で例外になって全体が落ちる。
                raise BareError(502, "UPSTREAM_INVALID",
                                "宛先の応答ステータスが不正です。")
            return status, status_text, headers

    async def body_chunks(self, method: str, status: int,
                          headers: list[tuple[str, str]]):
        """レスポンスボディをフレーミング通りにストリーミングする。"""
        if method == "HEAD" or status in (204, 304) or 100 <= status < 200:
            return
        lower = {}
        for name, value in headers:
            lower.setdefault(name.lower(), []).append(value)
        max_bytes = _env_int("BARE_MAX_RESPONSE_MB", 100) * 1024 * 1024
        sent = 0

        async def emit(chunk: bytes):
            nonlocal sent
            sent += len(chunk)
            if max_bytes and sent > max_bytes:
                raise BareError(502, "RESPONSE_TOO_LARGE",
                                "レスポンスが大きすぎます。")
            await limiter.throttle(len(chunk))
            return chunk

        transfer_encoding = ",".join(lower.get("transfer-encoding", [])).lower()
        if "chunked" in transfer_encoding:
            while True:
                # chunkサイズ行もボディの一部。30秒で切るとSSE等の
                # 間隔の空くストリームが途中で止まってしまう。
                line = await self._readline(_BODY_READ_TIMEOUT)
                if not line:
                    break
                try:
                    size = int(line.decode("iso-8859-1").strip().split(";")[0], 16)
                except ValueError:
                    raise BareError(502, "UPSTREAM_INVALID", "chunked応答が不正です。")
                if size < 0:
                    raise BareError(502, "UPSTREAM_INVALID", "chunked応答が不正です。")
                if size == 0:
                    # トレーラーを読み飛ばす
                    while True:
                        tline = await self._readline(_BODY_READ_TIMEOUT)
                        if tline in (b"\r\n", b"\n", b""):
                            break
                    break
                remaining = size
                while remaining > 0:
                    chunk = await asyncio.wait_for(
                        self.reader.read(min(16384, remaining)),
                        timeout=_BODY_READ_TIMEOUT)
                    if not chunk:
                        raise BareError(502, "UPSTREAM_CLOSED",
                                        "宛先が途中で切断しました。")
                    remaining -= len(chunk)
                    yield await emit(chunk)
                await self._readline(_BODY_READ_TIMEOUT)  # チャンク末尾のCRLF
        elif "content-length" in lower:
            try:
                # 重複ヘッダーが "5, 5" と結合されて来る上流がある。
                parts = [int(v) for v in
                         lower["content-length"][0].split(",")]
                if len(set(parts)) != 1:
                    raise ValueError("conflicting content-length")
                remaining = parts[0]
            except ValueError:
                raise BareError(502, "UPSTREAM_INVALID", "Content-Lengthが不正です。")
            if remaining < 0:
                raise BareError(502, "UPSTREAM_INVALID", "Content-Lengthが不正です。")
            while remaining > 0:
                chunk = await asyncio.wait_for(
                    self.reader.read(min(16384, remaining)),
                    timeout=_BODY_READ_TIMEOUT)
                if not chunk:
                    raise BareError(502, "UPSTREAM_CLOSED", "宛先が途中で切断しました。")
                remaining -= len(chunk)
                yield await emit(chunk)
        else:
            while True:
                chunk = await asyncio.wait_for(
                    self.reader.read(16384), timeout=_BODY_READ_TIMEOUT)
                if not chunk:
                    break
                yield await emit(chunk)

    def close(self) -> None:
        try:
            self.writer.close()
        except Exception:
            pass


async def _connect(ips: list[str], port: int, host: str,
                   use_tls: bool) -> _Upstream:
    """検証済みIP候補へ順に接続を試みる。全滅したら CONNECT_ERROR。"""
    ssl_context = None
    server_hostname = None
    if use_tls:
        ssl_context = ssl.create_default_context()
        ssl_context.set_alpn_protocols(["http/1.1"])
        server_hostname = host
    for ip in ips:
        try:
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(
                    ip, port, ssl=ssl_context,
                    server_hostname=server_hostname,
                    limit=1024 * 1024),
                timeout=_CONNECT_TIMEOUT)
            return _Upstream(reader, writer)
        except (OSError, asyncio.TimeoutError, ssl.SSLError):
            continue
    raise BareError(502, "CONNECT_ERROR", "宛先へ接続できませんでした。")


# ── Bare v3 ハンドラ ─────────────────────────────────────────────────

async def handle_bare_request(request: Request):
    """Bare v3 の `/v3/` エンドポイント本体。認証は呼び出し側で済ませる。"""
    try:
        return await _handle(request)
    except BareError as err:
        return _error_response(err)
    except Exception:
        logger.exception("Bare処理で予期しないエラー")
        return _error_response(BareError(502, "INTERNAL", "プロキシ処理に失敗しました。"))


async def _handle(request: Request):
    limiter.check_monthly()
    joined = _join_split_headers(request.headers)
    bare_url = request.headers.get("x-bare-url", "")
    if not bare_url:
        raise BareError(400, "MISSING_BARE_URL", "X-Bare-URL がありません。")
    try:
        parsed = urlsplit(bare_url)
        port = parsed.port
    except ValueError:
        raise BareError(400, "INVALID_BARE_URL", "X-Bare-URL が不正です。")
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise BareError(400, "INVALID_BARE_URL", "http/https のURLだけ対応しています。")
    if parsed.username or parsed.password:
        raise BareError(400, "INVALID_BARE_URL", "認証情報付きURLは対応していません。")
    host = parsed.hostname
    # 日本語ドメイン等は punycode に直してから解決・SNI・Host に使う。
    # 生のUTF-8 Host は上流に弾かれて表示できないことがある。
    try:
        host = host.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        raise BareError(400, "INVALID_BARE_URL", "X-Bare-URL が不正です。")
    use_tls = parsed.scheme == "https"
    port = port or (443 if use_tls else 80)
    if port < 1024 and port not in (80, 443) and not _allow_private():
        raise BareError(403, "FORBIDDEN_DESTINATION", "このポートへは接続できません。")

    try:
        bare_headers = json.loads(joined.get("x-bare-headers") or "{}")
    except json.JSONDecodeError:
        raise BareError(400, "INVALID_BARE_HEADER", "X-Bare-Headers がJSONではありません。")
    if not isinstance(bare_headers, dict):
        raise BareError(400, "INVALID_BARE_HEADER", "X-Bare-Headers が不正です。")

    cache = "cache" in request.query_params
    forward = list(_BASE_FORWARD) + (_BASE_FORWARD_CACHE if cache else [])
    forward += [h for h in _parse_header_list(
        request.headers.get("x-bare-forward-headers"))
        if h not in _FORBIDDEN_FORWARD]
    pass_headers = list(_BASE_PASS) + (_BASE_PASS_CACHE if cache else [])
    pass_headers += [h for h in _parse_header_list(
        request.headers.get("x-bare-pass-headers"))
        if h not in _FORBIDDEN_PASS]
    # 注意: cache時でも304は素通ししない。bare-transport の
    # readBareResponse は !response.ok（304含む）で例外を投げるため、
    # HTTPステータスは200で返し、実ステータスは x-bare-status で伝える。
    # クライアントが x-bare-pass-status で明示要求した場合のみ素通しする。
    pass_status: list[int] = []
    for raw in _parse_header_list(request.headers.get("x-bare-pass-status")):
        if raw.isdigit():
            pass_status.append(int(raw))

    # 上流へ送るヘッダーを組み立てる。
    outgoing: list[tuple[str, str]] = []
    seen: set[str] = set()
    for name, value in bare_headers.items():
        values = value if isinstance(value, list) else [value]
        for item in values:
            if not isinstance(item, str):
                raise BareError(400, "INVALID_BARE_HEADER",
                                "X-Bare-Headers の値が文字列ではありません。")
            if name.lower() in _HOP_BY_HOP:
                continue
            if not _valid_header(name, item):
                raise BareError(400, "INVALID_BARE_HEADER", "ヘッダーが不正です。")
            outgoing.append((name, item))
            seen.add(name.lower())
    for name in forward:
        if name in seen or name in _HOP_BY_HOP:
            continue
        value = request.headers.get(name)
        if value is not None and _valid_header(name, value):
            outgoing.append((name, value))
            seen.add(name)

    # リクエストボディを読む（上限付き）。長さが確定してから送ることで
    # Content-Length の不一致（スマグリング）を防ぐ。
    body = b""
    if request.method not in ("GET", "HEAD"):
        chunks = []
        total = 0
        # 細切れ送信で接続とメモリを無期限に掴まれないよう、
        # チャンク間の無通信に期限を付ける（通常のアップロードは
        # 60秒も止まらない）。
        stream = request.stream().__aiter__()
        while True:
            try:
                chunk = await asyncio.wait_for(stream.__anext__(), timeout=60)
            except StopAsyncIteration:
                break
            except asyncio.TimeoutError:
                raise BareError(408, "REQUEST_TIMEOUT",
                                "リクエストの受信が止まりました。")
            total += len(chunk)
            if total > _MAX_REQUEST_BODY:
                raise BareError(413, "REQUEST_TOO_LARGE", "リクエストが大きすぎます。")
            chunks.append(chunk)
        body = b"".join(chunks)
        await limiter.throttle(len(body))

    ips = await _resolve_and_validate(host, port)

    semaphore = limiter.get_semaphore()
    try:
        await asyncio.wait_for(semaphore.acquire(), timeout=20)
    except asyncio.TimeoutError:
        raise BareError(503, "TOO_MANY_CONNECTIONS", "同時接続数が上限に達しています。")
    upstream = None
    try:
        upstream = await _connect(ips, port, host, use_tls)
        path = quote(parsed.path or "/", safe="/%:@!$&'()*+,;=~-._")
        if parsed.query:
            path += "?" + quote(parsed.query, safe="/%:@!$&'()*+,;=~-._?")
        default_port = 443 if use_tls else 80
        authority = host if port == default_port else f"{host}:{port}"
        if ":" in host and not host.startswith("["):  # IPv6リテラル
            authority = (f"[{host}]" if port == default_port
                         else f"[{host}]:{port}")
        lines = [f"{request.method} {path} HTTP/1.1", f"Host: {authority}"]
        for name, value in outgoing:
            lines.append(f"{name}: {value}")
        if request.method not in ("GET", "HEAD") or body:
            lines.append(f"Content-Length: {len(body)}")
        lines.append("Connection: close")
        # ヘッダー値に非ASCII（クッキー等）が混ざっても落ちないようUTF-8で送る。
        upstream.writer.write(("\r\n".join(lines) + "\r\n\r\n").encode("utf-8"))
        if body:
            upstream.writer.write(body)
        await asyncio.wait_for(upstream.writer.drain(), timeout=_READ_TIMEOUT)

        status, status_text, resp_headers = await upstream.read_response_head()
    except BaseException:
        if upstream is not None:
            upstream.close()
        semaphore.release()
        raise

    # Bare応答ヘッダーを組み立てる。
    headers_obj: dict[str, object] = {}
    canonical: dict[str, str] = {}
    for name, value in resp_headers:
        if name.lower() in _HOP_BY_HOP and name.lower() != "content-length":
            continue
        if not _valid_header(name, value):
            # 不正な名前・値のヘッダーを渡すと、クライアント側の
            # Headers生成で例外になり応答全体が表示できなくなる。
            continue
        if name.lower() in ("content-length", "content-type") \
                and canonical.get(name.lower()) in headers_obj:
            continue  # 重複すると値が結合されて不正になるため先頭だけ残す
        key = canonical.setdefault(name.lower(), name)
        if key in headers_obj:
            existing = headers_obj[key]
            if isinstance(existing, list):
                existing.append(value)
            else:
                headers_obj[key] = [existing, value]
        else:
            headers_obj[key] = value
    response_headers: dict[str, str] = {
        "x-bare-status": str(status),
        "x-bare-status-text": "".join(
            c if 0x20 <= ord(c) < 0x7F else " " for c in status_text),
        "x-bare-headers": json.dumps(headers_obj, ensure_ascii=True),
        "cache-control": "no-store",
    }
    resp_lower: dict[str, str] = {}
    for name, value in resp_headers:
        resp_lower.setdefault(name.lower(), value)
    for name in pass_headers:
        if name in resp_lower and name not in response_headers \
                and _valid_header(name, resp_lower[name]):
            # content-length は実フレーミングと一致する場合のみ通す。
            if name == "content-length":
                if "chunked" in resp_lower.get("transfer-encoding", "").lower():
                    continue
                if request.method == "HEAD" or status in (204, 304):
                    continue
            response_headers[name] = resp_lower[name]
    response_headers = _split_response_headers(response_headers)
    # ヘッダー値に非ASCIIが混ざる場合はlatin-1で送れる形へ落とす。
    safe_headers = {
        k: v.encode("iso-8859-1", "replace").decode("iso-8859-1")
        for k, v in response_headers.items()
    }

    async def stream():
        try:
            async for chunk in upstream.body_chunks(request.method, status, resp_headers):
                yield chunk
        except BareError:
            logger.warning("Bare応答ストリーミングを中断しました")
        except (asyncio.TimeoutError, ConnectionError, OSError):
            logger.warning("Bare応答ストリーミングが切断されました")
        finally:
            upstream.close()
            semaphore.release()

    return StreamingResponse(
        stream(),
        status_code=status if status in pass_status else 200,
        headers=safe_headers,
    )
