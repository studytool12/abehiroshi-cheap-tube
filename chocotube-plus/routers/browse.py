"""v1.47 サイト内Webブラウジング機能（CroxyProxy風・自作）。

/browse ページで URL を入力すると、サーバー側（Render）がそのページを
取得し、リンク・フォーム・画像・CSS の参照をプロキシ経由に書き換えて
表示する。次のリンクを踏んでもサイト内のプロキシに留まる。
CroxyProxy はクローズドソースのため移植ではなく自作（FastAPI＋httpx）。

制限（帯域保護のため owner／VIP のみ。free は対象外）：
- 取得サイズ上限：HTML 2MB・その他 5MB。超えたら 413。
- 同時取得は全体で10件まで（素材の並行取得で高速化）。
- 取得できないサイト・表示が崩れるサイトはある前提（第1段階）。
- Cookie・JS の書き換えは第2段階（今回は未対応＝「保留」）。
  ログインが必要なページや JS で動的に読み込む内容は表示できない。
- 取得先の Cookie は保存しない・送らない。SSRF 対策でプライベートIP・
  自サイトへの取得は拒否する。
"""
import asyncio
import hashlib
import html as html_lib
import ipaddress
import re
import secrets
import socket
import time
from html.parser import HTMLParser
from urllib.parse import parse_qsl, quote, urlencode, urljoin, urlparse, urlunparse

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response

import core
from core import templates
from routers.blocklist import effective_domains, is_blocked_host
from routers.vip import is_vip

router = APIRouter()

# 取得サイズ上限（Render の帯域を食うため小さめに）。
_BROWSE_HTML_MAX_BYTES = 2 * 1024 * 1024
_BROWSE_ASSET_MAX_BYTES = 5 * 1024 * 1024
_BROWSE_TIMEOUT = httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0)
# 同時取得は全体で10件まで。owner要望（2026-12-21）「ブラウジングの
# 低速なのが目立ってるから改善」。従来3件では画像・CSSが数十件ある
# ページで素材取得が直列に近く、表示完了まで待たされていた。
# サイズ上限・回数制限は従来通りで帯域側の歯止めは残す。
_BROWSE_SEMAPHORE = asyncio.Semaphore(10)
# 1IP あたり 10 分に 40 件まで。学校はNATで全員が同じIPになるため、
# 小さすぎると複数人で使っただけで全員が止まってしまう。
_BROWSE_RATE_WINDOW_SECONDS = 10 * 60
_BROWSE_RATE_MAX = 40
# 素材（画像・CSS・JS）はページ1枚で数十件になるため、ナビゲーションと
# 同じ枠で数えると表示が途中で壊れる。枠を分けて素材側は大きく取る
# （帯域はサイズ上限と同時取得数で守る）。
_BROWSE_ASSET_RATE_MAX = 600
# v1.71: 学校NAT対策。制限はIP単位ではなく利用者（トークン＋端末）単位にし、
# 全体上限は別に大きく取る（クラス全体で使っても個人枠は枯渇しない）。
_BROWSE_GLOBAL_RATE_MAX = {"nav": 400, "asset": 6000}
_browse_rate: dict[tuple[str, str], tuple[int, float]] = {}

# 自サイトへの取得（ループ防止）と危険なホストを拒否する。
_BLOCKED_HOSTS = {"localhost", "metadata.google.internal"}

# 取得したページは本体と同一オリジンで表示されるため、そのままでは
# 取得先サイトのスクリプトが本体オリジンで実行され、ログイン中の
# 権限で本体APIを呼べてしまう。簡易ブラウジングはJS前提の表示を
# そもそも保証しない方式なので、スクリプト実行自体を止める
# （JSが必要なサイトは高機能ブラウザ側で開く）。
_BROWSE_CSP = ("script-src 'none'; object-src 'none'; "
               "form-action 'self'; base-uri 'none'")
_BROWSE_HEADERS = {"Cache-Control": "no-store",
                   "Content-Security-Policy": _BROWSE_CSP}


# ── Range対応（v2.21） ──────────────────────────────────────────────────────
# 簡易表示内の動画・音声は、Range（206 Partial Content）に応えないと
# シークできない・そもそも再生が始まらない端末（Safari等）がある。
# 単一範囲だけを受け付け、上流へ転送して1回あたり素材上限（5MB）までに
# 切り詰める（大きいファイルも少しずつ読めるが、帯域は上限で守る）。
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
_CONTENT_RANGE_RE = re.compile(r"^bytes (\d+)-(\d+)/(\d+|\*)$")


def _normalize_range(raw: str | None) -> str | None:
    """Rangeヘッダーを検証し、上限内に切り詰めた転送用文字列を返す。
    複数範囲・不正形式は None（通常の全体取得に落とす）。"""
    if not raw:
        return None
    m = _RANGE_RE.match(raw.strip())
    if not m or (not m.group(1) and not m.group(2)):
        return None
    cap = _BROWSE_ASSET_MAX_BYTES
    if not m.group(1):  # 末尾Nバイト
        n = int(m.group(2))
        if n <= 0:
            return None
        return f"bytes=-{min(n, cap)}"
    start = int(m.group(1))
    end = int(m.group(2)) if m.group(2) else start + cap - 1
    if end < start:
        return None
    end = min(end, start + cap - 1)
    return f"bytes={start}-{end}"


def _slice_range(body: bytes, range_header: str):
    """上流がRangeを無視して全体を返したときに手元で切り出す。
    返すのは (部分bytes, Content-Range) か、範囲外なら None。"""
    m = _RANGE_RE.match(range_header)
    total = len(body)
    if not m.group(1):
        n = min(int(m.group(2)), total)
        if n <= 0:
            return None
        return body[total - n:], f"bytes {total - n}-{total - 1}/{total}"
    start = int(m.group(1))
    if start >= total:
        return None
    end = int(m.group(2)) if m.group(2) else total - 1
    end = min(end, total - 1)
    return body[start:end + 1], f"bytes {start}-{end}/{total}"


def _valid_content_range(value: str, body_len: int) -> bool:
    m = _CONTENT_RANGE_RE.match((value or "").strip())
    if not m:
        return False
    start, end = int(m.group(1)), int(m.group(2))
    return end >= start and end - start + 1 == body_len


# ── 戻る／進むの自前履歴（v2.21） ──────────────────────────────────────────
# 簡易表示はCSPでスクリプトを止めているため、端末側で履歴を持てない。
# 利用者（トークン＋端末）単位でサーバーのメモリに小さなスタックを持ち、
# 案内バーの「戻る／進む／再読み込み」から辿れるようにする。
# 再起動で消える・複数タブでは共有される、は許容する（表示自体は壊れない）。
_BROWSE_HISTORY_MAX = 50
_BROWSE_HISTORY_TTL_SECONDS = 2 * 60 * 60
_browse_history: dict[str, dict] = {}


def _history_entry(key: str) -> dict:
    now = time.time()
    if len(_browse_history) > 200:
        for stale in [k for k, v in _browse_history.items()
                      if now - v["at"] > _BROWSE_HISTORY_TTL_SECONDS]:
            del _browse_history[stale]
        if len(_browse_history) > 200:
            for stale in sorted(_browse_history,
                                key=lambda k: _browse_history[k]["at"])[:100]:
                del _browse_history[stale]
    entry = _browse_history.get(key)
    if entry is None or now - entry["at"] > _BROWSE_HISTORY_TTL_SECONDS:
        entry = {"stack": [], "index": -1, "at": now}
        _browse_history[key] = entry
    entry["at"] = now
    return entry


def _history_record(key: str, url: str, nav: str) -> tuple[bool, bool]:
    """表示成功したページを履歴へ反映し、(戻れる, 進める) を返す。
    nav が back/forward/reload のときは積まず、現在位置の中身だけ
    最終URL（リダイレクト先）に合わせる。"""
    entry = _history_entry(key)
    stack, index = entry["stack"], entry["index"]
    if nav in ("back", "forward", "reload") and 0 <= index < len(stack):
        stack[index] = url
    elif not (0 <= index < len(stack) and stack[index] == url):
        del stack[index + 1:]
        stack.append(url)
        if len(stack) > _BROWSE_HISTORY_MAX:
            del stack[:len(stack) - _BROWSE_HISTORY_MAX]
        entry["index"] = len(stack) - 1
    return entry["index"] > 0, entry["index"] < len(entry["stack"]) - 1


def _client_ip(request: Request) -> str:
    return core.client_ip_from(request)


def _rate_key(request: Request) -> str:
    """利用者単位の制限キー。学校NATでIPが同じでも、個人トークン／
    共有トークン＋端末（UA）で分ける。トークン自体は保存しない。"""
    token = ""
    for name in ("choco_user", "choco_owner", "choco_vip"):
        token = request.cookies.get(name) or ""
        if token:
            break
    material = "|".join([
        _client_ip(request),
        token,
        # 共有VIP＋学校NAT＋同一UAだと全員同一キーになるため、
        # /browse で発行する端末IDクッキーでも分ける。
        request.cookies.get("choco_browse_dev", ""),
        request.headers.get("user-agent", "")[:200],
    ])
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:32]


def _rate_limited(key: str, kind: str = "nav") -> bool:
    now = time.time()
    if len(_browse_rate) > 1000:
        for stale in [k for k, v in _browse_rate.items()
                      if now - v[1] > _BROWSE_RATE_WINDOW_SECONDS]:
            del _browse_rate[stale]
        if len(_browse_rate) > 1000:
            # 全消しすると回数制限が一斉にリセットされてしまうため、
            # 古いものから間引く。
            for stale in sorted(_browse_rate,
                                key=lambda k: _browse_rate[k][1])[:500]:
                del _browse_rate[stale]
    # 全体上限（帯域保護）と利用者上限を分離する。両枠を先に判定して
    # から両方加算する（個人枠で弾かれた分まで全体枠を消費すると、
    # 制限中の利用者の連打だけで全員分を焼き切れてしまう）。
    buckets = (
        ("__global__", _BROWSE_GLOBAL_RATE_MAX.get(kind, _BROWSE_RATE_MAX)),
        (key, _BROWSE_ASSET_RATE_MAX if kind == "asset" else _BROWSE_RATE_MAX),
    )
    for bucket, limit in buckets:
        entry = _browse_rate.get((bucket, kind))
        if entry and now - entry[1] <= _BROWSE_RATE_WINDOW_SECONDS \
                and entry[0] >= limit:
            return True
    for bucket, _limit in buckets:
        entry_key = (bucket, kind)
        entry = _browse_rate.get(entry_key)
        if not entry or now - entry[1] > _BROWSE_RATE_WINDOW_SECONDS:
            _browse_rate[entry_key] = (1, now)
        else:
            _browse_rate[entry_key] = (entry[0] + 1, entry[1])
    return False


# SSRF対策で拒否するアドレス範囲（RFC1918・ループバック・リンクローカル等）。
# 198.18.0.0/15（ベンチマーク用）は含めない：VMのDNSは全ホストをこの
# レンジに解決する（出口プロキシ経由）ため、含めると全サイトが開けなくなる。
_BLOCKED_NETWORKS = [
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.0.0.0/24"),
    ipaddress.ip_network("192.0.2.0/24"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("198.51.100.0/24"),
    ipaddress.ip_network("203.0.113.0/24"),
    ipaddress.ip_network("224.0.0.0/4"),
    ipaddress.ip_network("240.0.0.0/4"),
    ipaddress.ip_network("255.255.255.255/32"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("::/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
]


def _is_private_ip(host: str) -> bool:
    """IPリテラルまたは解決後のアドレスがブロック対象の範囲内か。"""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    if any(ip in net for net in _BLOCKED_NETWORKS):
        return True
    if isinstance(ip, ipaddress.IPv6Address):
        # ::ffff:127.0.0.1（射影）・6to4・Teredo・::127.0.0.1（互換）は
        # 埋め込みIPv4で再判定しないと検査をすり抜ける。
        embedded = [ip.ipv4_mapped, ip.sixtofour]
        if ip.teredo:
            embedded.extend(ip.teredo)
        if int(ip) >> 32 == 0 and int(ip) > 1:
            embedded.append(ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF))
        for v4 in embedded:
            if v4 is not None and any(v4 in net for net in _BLOCKED_NETWORKS
                                      if net.version == 4):
                return True
    return False


# 検証済み（公開IPのみ）の解決結果を60秒だけ覚える。入口の安全性
# 検査と取得側で同じホストを2回引いていたうえ、素材ごとに同じ
# CDNホストを引き直していたため、ここが体感速度を落としていた。
# 覚えるのは公開IPと確認できたものだけなので、内部IPへの接続は
# 起きない（期限切れ後は改めて検証する）。
_DNS_CACHE_TTL_SECONDS = 60.0
_dns_cache: dict[str, tuple[float, list[str]]] = {}


async def _resolve_safe(host: str) -> list[str]:
    """ホスト名を1回だけ解決し、全IPが公開IPならその一覧を返す。

    v1.71: 検査後にHTTPクライアントが再解決すると、検査時と接続時で
    DNS応答を変えるリバインディングで内部IPへ接続しうる（TOCTOU）。
    取得側はここで検証したIPへ直接接続すること。"""
    if not host or host.lower().rstrip(".") in _BLOCKED_HOSTS:
        return []
    if _is_private_ip(host):
        return []
    try:
        ipaddress.ip_address(host)
        return [host]
    except ValueError:
        pass
    cache_key = host.lower().rstrip(".")
    hit = _dns_cache.get(cache_key)
    if hit and time.monotonic() - hit[0] < _DNS_CACHE_TTL_SECONDS:
        return list(hit[1])
    try:
        ascii_host = host.encode("idna").decode("ascii")
    except Exception:
        return []
    try:
        infos = await asyncio.to_thread(
            socket.getaddrinfo, ascii_host, None, 0, socket.SOCK_STREAM)
    except Exception:
        return []
    addresses: list[str] = []
    for info in infos:
        addr = info[4][0]
        if _is_private_ip(addr):
            return []
        if addr not in addresses:
            addresses.append(addr)
    if addresses:
        if len(_dns_cache) > 500:
            _dns_cache.clear()
        _dns_cache[cache_key] = (time.monotonic(), list(addresses))
    return addresses


async def _host_is_safe(host: str) -> bool:
    """ホスト名が安全（公開IPだけを指す）か。"""
    return bool(await _resolve_safe(host))


def _normalize_target(raw: str, own_host: str | None) -> tuple[str | None, str | None]:
    """入力URLを正規化する。ダメなら (None, 理由) を返す。

    高機能ブラウザと揃え、ドメインらしくない入力（空白を含む・
    ドットが無い単語）は検索ワードとして DuckDuckGo 検索に寄せる。
    以前は「天気」のような入力が https://天気 になって開けなかった。"""
    raw = (raw or "").strip()
    if not raw:
        return None, "URLを入力してください"
    if len(raw) > 8192:
        return None, "URLが長すぎます"
    if "://" not in raw:
        candidate = raw.lstrip("/")
        host_part = candidate.split("/", 1)[0].split("?", 1)[0]
        if any(ch.isspace() for ch in raw) or "." not in host_part:
            return ("https://duckduckgo.com/?q=" + quote(raw, safe="")), None
        raw = "https://" + candidate
    try:
        parsed = urlparse(raw)
    except Exception:
        return None, "URLの形式が正しくありません"
    if parsed.scheme not in ("http", "https"):
        return None, "http / https のURLだけ開けます"
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host:
        return None, "URLの形式が正しくありません"
    if parsed.username or parsed.password:
        # 認証情報は案内バーのURL表示にも出てしまうため受け付けない。
        return None, "認証情報付きURLは開けません"
    try:
        port = parsed.port
    except ValueError:
        return None, "URLの形式が正しくありません"
    if port is not None and port < 1024 and port not in (80, 443):
        # 高機能ブラウザ（Bare）側と揃え、特権ポートへの接続はしない。
        return None, "そのポートは開けません"
    if own_host and host == own_host.lower().rstrip("."):
        return None, "このサイト自体はプロキシ経由で開けません"
    return raw, None


class _BrowseBlocked(Exception):
    """リダイレクト先が開けないホストだった。"""

    def __init__(self, url: str, message: str = "そのホストは開けません"):
        super().__init__(url)
        self.message = message


async def _fetch_capped_inner(url: str, own_host: str | None = None,
                              range_header: str | None = None) -> tuple[int, str, bytes, str, str]:
    """URLを取得し、サイズ上限つきで読む。
    返すのは (status, content_type, body, 最終URL)。上限超過は 413 を投げる。
    リダイレクトは手動で追い、各段でスキーム・自サイト・ホスト安全性を
    再検査する（follow_redirects=True だと公開URLからプライベートIPへ
    飛ばされて SSRF になるため）。
    v1.71: DNSは1回だけ解決し、検証済みIPへ直接接続する（再解決による
    TOCTOU/リバインディング防止）。TLSのSNI・証明書検証とHostヘッダーは
    本来のホスト名で行う。環境変数のプロキシは使わない（trust_env=False）。"""
    current = url
    # 動画配信ブロックリスト（owner設定、未設定なら既定）。リダイレクト
    # 各段で判定し、動画サイトへ飛ばされても開かない。
    blocked_domains = effective_domains(await core.get_site_settings())
    async with _BROWSE_SEMAPHORE:
        async with httpx.AsyncClient(
            timeout=_BROWSE_TIMEOUT, follow_redirects=False, trust_env=False,
        ) as client:
            for _hop in range(6):
                parsed = urlparse(current)
                host = (parsed.hostname or "").lower().rstrip(".")
                if parsed.scheme not in ("http", "https") or not host:
                    raise _BrowseBlocked(current)
                # リダイレクト先でも入口と同じ制限を掛ける。Location で
                # 特権ポート（:22等）や認証情報付きURLへ飛ばされると、
                # 入口チェックをすり抜けてしまう。
                if parsed.username or parsed.password:
                    raise _BrowseBlocked(current)
                try:
                    hop_port = parsed.port
                except ValueError:
                    raise _BrowseBlocked(current)
                if hop_port is not None and hop_port < 1024 \
                        and hop_port not in (80, 443):
                    raise _BrowseBlocked(current)
                if own_host and host == own_host.lower().rstrip("."):
                    raise _BrowseBlocked(current)
                if is_blocked_host(host, blocked_domains):
                    raise _BrowseBlocked(
                        current, "動画配信サイトはブロックされています")
                addresses = await _resolve_safe(host)
                if not addresses:
                    raise _BrowseBlocked(current)
                try:
                    ascii_host = host.encode("idna").decode("ascii")
                except Exception:
                    raise _BrowseBlocked(current)
                authority = ascii_host
                if ":" in ascii_host and not ascii_host.startswith("["):
                    authority = f"[{ascii_host}]"
                if parsed.port:
                    authority = f"{authority}:{parsed.port}"
                headers = {
                    "Host": authority,
                    # bot扱いのUAだと403や簡易版ページを返され見れない
                    # サイトがあるため、通常ブラウザ相当のUAで取得する。
                    "User-Agent": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                                   "AppleWebKit/537.36 (KHTML, like Gecko) "
                                   "Chrome/126.0.0.0 Safari/537.36"),
                    "Accept": ("text/html,application/xhtml+xml,application/xml;"
                               "q=0.9,image/avif,image/webp,*/*;q=0.8"),
                    "Accept-Language": "ja,en-US;q=0.8,en;q=0.6",
                }
                if range_header:
                    headers["Range"] = range_header
                last_connect_error: Exception | None = None
                for address in addresses[:4]:
                    pinned_host = f"[{address}]" if ":" in address else address
                    pinned_url = str(httpx.URL(current).copy_with(host=pinned_host))
                    request = client.build_request(
                        "GET", pinned_url, headers=headers,
                        timeout=_BROWSE_TIMEOUT,
                        extensions={"sni_hostname": ascii_host},
                    )
                    try:
                        resp = await client.send(request, stream=True)
                    except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
                        last_connect_error = exc
                        continue
                    try:
                        if resp.status_code in (301, 302, 303, 307, 308):
                            location = resp.headers.get("location") or ""
                            if not location:
                                return resp.status_code, resp.headers.get("content-type", ""), b"", current, ""
                            current = urljoin(current, location)
                            break
                        content_type = resp.headers.get("content-type", "")
                        is_html = "text/html" in content_type.lower()
                        cap = (_BROWSE_HTML_MAX_BYTES if is_html
                               and resp.status_code != 206
                               else _BROWSE_ASSET_MAX_BYTES)
                        body = bytearray()
                        async for chunk in resp.aiter_bytes(chunk_size=65536):
                            body += chunk
                            if len(body) > cap:
                                raise _BrowseTooLarge(cap)
                        return (resp.status_code, content_type, bytes(body),
                                current, resp.headers.get("content-range", ""))
                    finally:
                        await resp.aclose()
                else:
                    if last_connect_error is not None:
                        raise last_connect_error
                    raise _BrowseBlocked(current)
                continue
    raise _BrowseBlocked(url)


# 取得全体の期限。read timeoutは「無通信」判定のため、少しずつ
# 送り続ける上流は止まらず、同時取得枠（3件）を無期限に占有して
# 全利用者を待たせてしまう。リダイレクト込みで頭打ちにする。
_BROWSE_TOTAL_TIMEOUT_SECONDS = 45.0


async def _fetch_capped_range(url: str, own_host: str | None = None,
                              range_header: str | None = None) -> tuple[int, str, bytes, str, str]:
    try:
        return await asyncio.wait_for(
            _fetch_capped_inner(url, own_host, range_header),
            timeout=_BROWSE_TOTAL_TIMEOUT_SECONDS)
    except (asyncio.TimeoutError, TimeoutError) as exc:
        raise httpx.ReadTimeout("browse total timeout") from exc


async def _fetch_capped(url: str, own_host: str | None = None) -> tuple[int, str, bytes, str]:
    status, content_type, body, final_url, _cr = await _fetch_capped_range(
        url, own_host)
    return status, content_type, body, final_url


class _BrowseTooLarge(Exception):
    def __init__(self, cap: int):
        self.cap = cap


# ── URL書き換え ──────────────────────────────────────────────────────────────

_NAV_ATTRS = {
    "a": ("href", "xlink:href"),
    "frame": ("src",),
    "area": ("href",),
    "form": ("action",),
    "iframe": ("src",),
    # formaction はフォームのactionより優先されるため、書き換えないと
    # 送信先が元サイトへ直接飛んでしまう。
    "button": ("formaction",),
    "input": ("formaction",),
}
_ASSET_ATTRS = {
    "img": ("src", "srcset"),
    "script": ("src",),
    "link": ("href", "imagesrcset"),
    "image": ("href", "xlink:href"),
    "feimage": ("href", "xlink:href"),
    "use": ("href", "xlink:href"),
    "source": ("src", "srcset"),
    "video": ("src", "poster"),
    "audio": ("src",),
    "embed": ("src",),
    "object": ("data",),
    "track": ("src",),
    "input": ("src",),
}
# 引用符内の ) を含むファイル名（url("x)y.png")）も拾う。
_URL_RE = re.compile(
    r"url\(\s*(?:(['\"])((?:(?!\1).)*)\1|([^'\")]+))\s*\)", re.IGNORECASE)
# @import "foo.css" 形式（url()でない書き方）もプロキシ内に留める。
_IMPORT_RE = re.compile(r"(@import\s+)(['\"])([^'\"]+)\2", re.IGNORECASE)
# image-set("a.png" 1x, ...) の文字列形式。url()形式だけ書き換えると
# 文字列候補が相対のまま残り、本体オリジン基準で404になる。
# type("image/png") のような入れ子括弧で途切れないようにする
# （途切れると2候補目以降が相対のまま残って404になる）。
_IMAGE_SET_RE = re.compile(
    r"(-webkit-image-set\(|image-set\()((?:[^()]|\([^()]*\))*)(\))",
    re.IGNORECASE)
_IMAGE_SET_STR_RE = re.compile(r"(['\"])([^'\"]+)\1")


def _rewrite_url(ref: str, base: str, kind: str) -> str:
    """参照URLをプロキシ経由URLに書き換える。書き換えないものは元のまま。"""
    ref = (ref or "").strip()
    if not ref or ref.startswith("#"):
        return ref
    low = ref.lower()
    if low.startswith(("javascript:", "data:", "mailto:", "tel:", "blob:")):
        return ref
    if ref.startswith(("/browse/go?", "/browse/res?")):
        # 既にプロキシ経由のURLだけ素通しする。取得先サイト自身の
        # /browse/... パス（archive.org等）まで素通しすると、
        # 本体側の別ページへ飛んで開けなくなる。
        return ref
    abs_url = urljoin(base, ref)
    parsed = urlparse(abs_url)
    if parsed.scheme not in ("http", "https"):
        return ref
    prefix = "/browse/go" if kind == "nav" else "/browse/res"
    return f"{prefix}?u={quote(abs_url, safe='')}"


def _rewrite_css_urls(css: str, base: str) -> str:
    def _sub(m: re.Match) -> str:
        url = (m.group(2) or m.group(3) or "").strip()
        if not url or url.lower().startswith("data:"):
            return m.group(0)
        return f"url({_rewrite_url(url, base, 'asset')})"

    def _import_sub(m: re.Match) -> str:
        url = m.group(3).strip()
        if not url or url.lower().startswith("data:"):
            return m.group(0)
        return f"{m.group(1)}{m.group(2)}{_rewrite_url(url, base, 'asset')}{m.group(2)}"

    def _image_set_sub(m: re.Match) -> str:
        def _str_sub(sm: re.Match) -> str:
            # type("image/png") の文字列はURLではないので触らない。
            before = m.group(2)[:sm.start()].rstrip().lower()
            if before.endswith("type(") or \
                    sm.group(2).strip().lower().startswith("data:"):
                return sm.group(0)
            return (sm.group(1)
                    + _rewrite_url(sm.group(2).strip(), base, "asset")
                    + sm.group(1))

        return m.group(1) + _IMAGE_SET_STR_RE.sub(_str_sub, m.group(2)) \
            + m.group(3)

    css = _IMPORT_RE.sub(_import_sub, _URL_RE.sub(_sub, css))
    return _IMAGE_SET_RE.sub(_image_set_sub, css)


def _rewrite_srcset(srcset: str, base: str) -> str:
    """srcset を書き換える。URL中のカンマ（CDNの w_100,h_100 等や
    data: URI）で壊れないよう、HTML仕様の読み方に沿って
    「空白までがURL、末尾カンマは区切り」として分解する。
    以前は単純にカンマで割っていたため、そういう画像が表示できなかった。"""
    parts = []
    rest = srcset or ""
    while True:
        rest = rest.lstrip(" \t\n\f\r,")
        if not rest:
            break
        match = re.match(r"[^\s]+", rest)
        if not match:
            break
        url = match.group(0)
        rest = rest[match.end():]
        if url.endswith(","):
            # 末尾カンマは候補の区切り。記述子（2x等）は無い。
            url = url.rstrip(",")
            if url:
                parts.append(_rewrite_url(url, base, "asset"))
            continue
        # 記述子は次のカンマまで。
        desc_match = re.match(r"[^,]*", rest)
        descriptors = desc_match.group(0).strip() if desc_match else ""
        rest = rest[desc_match.end():] if desc_match else ""
        rewritten = _rewrite_url(url, base, "asset")
        parts.append(rewritten + (f" {descriptors}" if descriptors else ""))
    return ", ".join(parts)


_CHARSET_ALIASES = {
    "shift_jis": "cp932", "shift-jis": "cp932", "sjis": "cp932",
    "x-sjis": "cp932", "windows-31j": "cp932",
    "euc-jp": "euc_jp", "iso-2022-jp": "iso2022_jp",
    "utf8": "utf-8",
}
_META_CHARSET_RE = re.compile(
    rb"<meta[^>]+charset\s*=\s*[\"']?\s*([A-Za-z0-9._-]+)", re.IGNORECASE)


def _decode_text(body: bytes, content_type: str) -> str:
    """HTML/CSSを文字コード判定つきでデコードする。

    以前は常にUTF-8で読んでいたため、Shift_JIS/EUC-JPの日本語サイトが
    文字化けして読めなかった。Content-Type の charset を優先し、
    無ければ <meta charset> を先頭から探す。"""
    charset = ""
    match = re.search(r"charset\s*=\s*[\"']?([A-Za-z0-9._-]+)",
                      content_type or "", re.IGNORECASE)
    if match:
        charset = match.group(1).lower()
    if not charset:
        meta = _META_CHARSET_RE.search(body[:4096])
        if meta:
            charset = meta.group(1).decode("ascii", "ignore").lower()
    if not charset:
        # CSSの @charset "Shift_JIS"; 形式。
        css_charset = re.search(rb'@charset\s+"([A-Za-z0-9._-]+)"',
                                body[:256], re.IGNORECASE)
        if css_charset:
            charset = css_charset.group(1).decode("ascii", "ignore").lower()
    codec = _CHARSET_ALIASES.get(charset, charset or "utf-8")
    try:
        # 不正バイト1つで全体をUTF-8読み直しすると全文字化けする。
        # その文字だけ置換し、未知codecのときだけUTF-8へ倒す。
        text = body.decode(codec, errors="replace")
    except LookupError:
        text = body.decode("utf-8", errors="replace")
    # UTF-8 BOM が残ると先頭に文字化け（\ufeff）が出るため落とす。
    return text.lstrip("\ufeff")


class _BrowseRewriter(HTMLParser):
    """取得したHTMLの参照をプロキシ経由に書き換える。"""

    def __init__(self, base: str):
        super().__init__(convert_charrefs=True)
        self.base = base
        self.out: list[str] = []
        self._in_style = False
        self._in_script = False

    def _rewrite_attrs(self, tag: str, attrs: list) -> list:
        """属性の参照書き換え（開始タグ／自己終了タグ共通）。

        自己終了形式（<meta ... /> 等）でも meta refresh や参照が
        書き換え漏れにならないよう、両方からここを通す。"""
        # meta refresh の遷移先もプロキシ内に留める（そのままだと
        # 元サイトへ直接飛んでフィルタに当たる）。
        if tag == "meta":
            attr_map = {n.lower(): (v or "") for n, v in attrs}
            if attr_map.get("http-equiv", "").lower() == "refresh":
                content = attr_map.get("content", "")
                m = re.match(r"\s*([0-9.]*)\s*;\s*url\s*=\s*(.+?)\s*$",
                             content, re.IGNORECASE)
                if m:
                    dest = m.group(2).strip("'\"")
                    attrs = [
                        (n, f"{m.group(1)}; url={_rewrite_url(dest, self.base, 'nav')}"
                         if n.lower() == "content" else v)
                        for n, v in attrs
                    ]
        attr_map = {n.lower(): (v or "") for n, v in attrs}
        # iframe は src と srcdoc が両方あると srcdoc が優先され、
        # 中身の参照が書き換えられず直接読みに行ってしまう。
        drop_srcdoc = tag == "iframe" and bool(attr_map.get("src"))
        new_attrs = []
        for name, value in attrs:
            name = name.lower()
            value = value if value is not None else ""
            if name == "ping":
                continue  # クリック追跡の直接送信を止める
            if name == "integrity":
                # SRIハッシュは元のURL/中身前提。CSSは書き換え・文字
                # コード変換で中身が変わるため、残すとハッシュ不一致で
                # ブラウザが適用を拒否し無地になる（CDN CSSで頻出）。
                continue
            if name == "srcdoc" and drop_srcdoc:
                continue
            if name == "srcdoc" and value:
                # srcdoc単独iframeの中身も書き換えないと相対参照が
                # 本体オリジンで404・絶対参照がフィルタ直撃になる。
                sub = _BrowseRewriter(self.base)
                try:
                    sub.feed(value)
                    sub.close()
                    value = sub.result()
                except Exception:
                    pass
            elif name == "href" and tag in (
                    "mi", "mo", "mn", "ms", "mtext", "annotation-xml"):
                value = _rewrite_url(value, self.base, "nav")
            elif tag in _NAV_ATTRS and name in _NAV_ATTRS[tag]:
                value = _rewrite_url(value, self.base, "nav")
            elif tag in _ASSET_ATTRS and name in _ASSET_ATTRS[tag]:
                value = (_rewrite_srcset(value, self.base)
                         if name in ("srcset", "imagesrcset")
                         else _rewrite_url(value, self.base, "asset"))
            elif name == "background":
                value = _rewrite_url(value, self.base, "asset")
            elif name == "style":
                value = _rewrite_css_urls(value, self.base)
            if tag == "form" and name == "method":
                value = "get"  # POST は未対応のため GET に寄せる（第2段階で検討）
            if name == "formmethod":
                # ボタン側の formmethod=post はフォームの method より
                # 優先されるため、こちらも GET に寄せないと送信できない。
                value = "get"
            new_attrs.append((name, value))
        # 遅延読み込み画像（data-src 等）はJSが動かない簡易表示では
        # プレースホルダのままになるため、本来の画像URLへ差し替える。
        if tag == "img":
            lazy = next((attr_map[k] for k in
                         ("data-src", "data-original", "data-lazy-src")
                         if attr_map.get(k)), "")
            src = attr_map.get("src", "")
            if lazy and (not src or src.lower().startswith("data:")):
                rewritten = _rewrite_url(lazy, self.base, "asset")
                if any(n == "src" for n, _ in new_attrs):
                    new_attrs = [(n, rewritten if n == "src" else v)
                                 for n, v in new_attrs]
                else:
                    new_attrs.append(("src", rewritten))
            if attr_map.get("data-srcset") and not attr_map.get("srcset"):
                new_attrs.append(
                    ("srcset", _rewrite_srcset(attr_map["data-srcset"], self.base)))
        # 画面外の画像・埋め込みを後回しにして、本文と先頭表示を
        # 先に出す（高速化）。サイト側が明示している場合は触らない。
        if tag in ("img", "iframe") and not attr_map.get("loading"):
            new_attrs.append(("loading", "lazy"))
        if tag == "img" and not attr_map.get("decoding"):
            new_attrs.append(("decoding", "async"))
        return new_attrs

    def _apply_base(self, attrs: list) -> None:
        """<base href> を以降の相対参照の基準として取り込む。

        base を単に除去すると、base 前提のサイトでリンク・画像が
        全て別URLに解決されて表示できなくなる。"""
        href = next((v for n, v in attrs if n.lower() == "href" and v), "")
        if href:
            resolved = urljoin(self.base, href)
            if urlparse(resolved).scheme in ("http", "https"):
                self.base = resolved

    def _is_meta_csp(self, tag: str, attrs: list) -> bool:
        # 取得先の meta CSP が残ると、プロキシ経由の画像・CSSまで
        # 取得先のポリシーで遮断されて表示が崩れる。本体側のCSP
        # ヘッダー（script-src 'none' 等）が安全側を担うため落とす。
        if tag != "meta":
            return False
        attr_map = {n.lower(): (v or "") for n, v in attrs}
        return attr_map.get("http-equiv", "").strip().lower() == \
            "content-security-policy"

    def handle_starttag(self, tag: str, attrs: list) -> None:
        tag = tag.lower()
        if self._is_meta_csp(tag, attrs):
            return
        if tag == "base":
            self._apply_base(attrs)
            return  # base 自体は出さない（書き換え済み絶対URLで動かす）
        if tag == "style":
            self._in_style = True
        if tag == "script":
            self._in_script = True
        form_action = None
        if tag == "form":
            # GETフォーム送信では action のクエリ（?u=宛先）が入力項目で
            # 置き換わって消えるため、宛先を hidden 項目でも持たせる。
            # これが無いと検索フォーム等が全て「URLを入力してください」
            # になって使えなかった。
            raw_action = next((v for n, v in attrs
                               if n.lower() == "action" and v), "")
            form_action = urljoin(self.base, raw_action) if raw_action else self.base
        self.out.append(self._render_tag(tag, self._rewrite_attrs(tag, attrs), False))
        if tag == "form" and form_action:
            self.out.append(
                '<input type="hidden" name="u" value="'
                + html_lib.escape(form_action, quote=True) + '">'
                '<input type="hidden" name="__browse_form" value="1">'
            )

    def handle_startendtag(self, tag: str, attrs: list) -> None:
        tag = tag.lower()
        if self._is_meta_csp(tag, attrs):
            return
        if tag == "base":
            self._apply_base(attrs)
            return
        self.out.append(self._render_tag(tag, self._rewrite_attrs(tag, attrs), True))

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag == "style":
            self._in_style = False
        self._in_script = False
        self.out.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        if self._in_style:
            data = _rewrite_css_urls(data, self.base)
            self.out.append(data)
        elif self._in_script:
            self.out.append(data)
        else:
            # convert_charrefs=True で実体参照が解かれているため、
            # そのまま出すと &lt;script&gt; のようなエスケープ済み
            # テキストが実タグとして解釈されてしまう。再エスケープする。
            self.out.append(html_lib.escape(data, quote=False))

    def handle_comment(self, data: str) -> None:
        self.out.append(f"<!--{data}-->")

    def handle_decl(self, decl: str) -> None:
        self.out.append(f"<!{decl}>")

    def handle_pi(self, data: str) -> None:
        self.out.append(f"<?{data}>")

    @staticmethod
    def _render_tag(tag: str, attrs: list, self_closing: bool) -> str:
        parts = [f"<{tag}"]
        for name, value in attrs:
            parts.append(f' {name}="{html_lib.escape(value, quote=True)}"')
        parts.append(" />" if self_closing else ">")
        return "".join(parts)

    def result(self) -> str:
        return "".join(self.out)


def _looks_js_required(html_text: str) -> bool:
    """簡易表示（スクリプト実行なし）では中身が出ないページか推定する。

    owner要望（2026-12-21）「安定してJavaScriptのサイトを開ける
    ようにして」。簡易表示は本体と同一オリジンのためスクリプトを
    実行できない（実行すると取得先サイトがログイン権限で本体APIを
    呼べてしまう）。JS必須ページは高機能ブラウザ側が担当なので、
    ここでは検出してそちらへ案内する。"""
    for m in re.finditer(r"<noscript[^>]*>(.*?)</noscript>",
                         html_text, re.IGNORECASE | re.DOTALL):
        text = re.sub(r"<[^>]+>", " ", m.group(1)).lower()
        if "javascript" in text or "java script" in text \
                or "jsを有効" in text or "js が必要" in text:
            return True
    scripts = len(re.findall(r"<script[\s>]", html_text, re.IGNORECASE))
    if scripts < 3:
        return False
    visible = re.sub(r"<script.*?</script>|<style.*?</style>",
                     " ", html_text, flags=re.IGNORECASE | re.DOTALL)
    visible = re.sub(r"<[^>]+>", " ", visible)
    visible = re.sub(r"\s+", " ", visible).strip()
    return len(visible) < 200


def _inject_bar(html_text: str, target_url: str,
                nav: tuple[bool, bool] = (False, False),
                js_required: bool = False) -> str:
    """ページ先頭にプロキシ経由であることの案内バーを入れる。
    v2.21: 戻る／進む／再読み込みと、アドレス欄から直接開くフォーム付き
    （スクリプト無しで動くリンク・フォームだけを使う）。"""
    can_back, can_forward = nav
    btn = ('color:#fff;text-decoration:none;padding:2px 8px;'
           'border:1px solid rgba(255,255,255,.5);border-radius:4px;'
           'white-space:nowrap;')
    off = btn + 'opacity:.4;'
    back = (f'<a href="/browse/nav?dir=back" style="{btn}">← 戻る</a>'
            if can_back else f'<span style="{off}">← 戻る</span>')
    forward = (f'<a href="/browse/nav?dir=forward" style="{btn}">進む →</a>'
               if can_forward else f'<span style="{off}">進む →</span>')
    reload_url = "/browse/go?u=" + quote(target_url, safe="") + "&__nav=reload"
    # JavaScriptで動くサイトは高機能ブラウザで開けるよう、現在の
    # ページを引き継ぐ導線を常に出す。JS必須と推定できたページでは
    # 目立つ案内にする。
    web_proxy_url = "/web-proxy?u=" + quote(target_url, safe="")
    js_link = (
        f'<a href="{html_lib.escape(web_proxy_url, quote=True)}" '
        f'style="{btn}background:#fff;color:#0e7490;font-weight:700;">'
        'JavaScriptが必要なページのようです。高機能ブラウザで開く</a>'
        if js_required else
        f'<a href="{html_lib.escape(web_proxy_url, quote=True)}" '
        f'style="{btn}">高機能ブラウザで開く</a>')
    bar = (
        '<div style="position:sticky;top:0;z-index:2147483647;'
        'background:#0e7490;color:#fff;font:13px/1.5 sans-serif;'
        'padding:6px 12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">'
        '<span style="white-space:nowrap;">プロキシ経由で表示中</span>'
        + back + forward
        + f'<a href="{html_lib.escape(reload_url, quote=True)}" style="{btn}">再読み込み</a>'
        '<form method="get" action="/browse/go" '
        'style="display:flex;gap:6px;flex:1;min-width:200px;margin:0;">'
        f'<input type="text" name="u" value="{html_lib.escape(target_url, quote=True)}" '
        'style="flex:1;min-width:120px;padding:3px 8px;border:0;border-radius:4px;'
        'font:13px/1.5 sans-serif;" autocomplete="off" autocapitalize="off" '
        'autocorrect="off" spellcheck="false" maxlength="8192">'
        '<button type="submit" style="padding:3px 10px;border:0;border-radius:4px;'
        'background:#fff;color:#0e7490;font:13px/1.5 sans-serif;cursor:pointer;">開く</button>'
        '</form>'
        + js_link
        + '<a href="/browse" style="color:#fff;white-space:nowrap;">ブラウジングに戻る</a>'
        "</div>"
    )
    # frameset文書にバーを入れるとフレーム表示自体が崩れるため入れない。
    if re.search(r"<frameset[\s>]", html_text, re.IGNORECASE):
        return html_text
    # コメント内の <!-- <body> --> に誤挿入しないよう、コメントを
    # 飛ばしながら本物の <body> を探す。
    pos = 0
    while True:
        m = re.search(r"<!--|<body[^>]*>", html_text[pos:], re.IGNORECASE)
        if not m:
            break
        if m.group(0).startswith("<!--"):
            end = html_text.find("-->", pos + m.end())
            if end == -1:
                break
            pos = end + 3
            continue
        insert_at = pos + m.end()
        return html_text[:insert_at] + bar + html_text[insert_at:]
    # bodyが無い断片でもDOCTYPEより前には入れない（quirks mode化防止）。
    doctype = re.match(r"\s*<!doctype[^>]*>", html_text, re.IGNORECASE)
    if doctype:
        return html_text[:doctype.end()] + bar + html_text[doctype.end():]
    return bar + html_text


def _response_media_type(content_type: str) -> str:
    """応答用Content-Type。text系・SVGではcharsetを落とさない
    （落とすとShift_JISのテキスト等がブラウザ側で文字化けする）。"""
    base = (content_type or "").split(";")[0].strip().lower()
    if not base:
        return "application/octet-stream"
    if base.startswith("text/") or base == "image/svg+xml":
        m = re.search(r"charset\s*=\s*[\"']?([A-Za-z0-9._-]+)",
                      content_type, re.IGNORECASE)
        if m:
            return f"{base}; charset={m.group(1).lower()}"
    return base


def _error_page(message: str) -> str:
    return (
        "<!DOCTYPE html><html lang=\"ja\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        "<title>開けませんでした — ブラウジング</title></head>"
        "<body style=\"font-family:sans-serif;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.7;\">"
        f"<h1 style=\"font-size:1.1rem;\">ページを開けませんでした</h1><p>{html_lib.escape(message)}</p>"
        "<p><a href=\"/browse\">ブラウジングに戻る</a></p></body></html>"
    )


async def _require_browse(request: Request, kind: str = "nav",
                          count: bool = True) -> str | None:
    """owner／VIP だけが使える。free なら理由を返す（None なら利用可）。"""
    if not await is_vip(request):
        return "ブラウジングはVIP・owner専用です。設定のVIPタブから合言葉でアップグレードしてください。"
    if count and _rate_limited(_rate_key(request), kind):
        return "しばらく時間をおいてからもう一度お試しください"
    return None


@router.get("/browse")
async def browse_page(request: Request):
    locked = not await is_vip(request)
    resp = templates.TemplateResponse(
        request, "browse.html", {"active": "browse", "browse_locked": locked}
    )
    if not request.cookies.get("choco_browse_dev"):
        # レート制限を利用者単位に分けるための端末ID（個人情報なし）。
        resp.set_cookie(
            "choco_browse_dev", secrets.token_hex(8), httponly=True,
            samesite="lax", max_age=86400 * 365, path="/browse",
            secure=request.url.scheme == "https")
    return resp


@router.get("/browse/go")
async def browse_go(request: Request, u: str = ""):
    """ページを取得して書き換えて返す（owner／VIPのみ）。"""
    denied = await _require_browse(request)
    if denied:
        return HTMLResponse(_error_page(denied), status_code=403, headers=_BROWSE_HEADERS)
    target, err = _normalize_target(u, request.url.hostname)
    if err:
        return HTMLResponse(_error_page(err), status_code=400, headers=_BROWSE_HEADERS)
    # GETフォーム送信では入力項目が /browse/go?u=...&q=... の形で来る。
    # u 以外の項目を対象URLのクエリへマージしないと検索フォーム等が
    # 動かない。
    items = list(request.query_params.multi_items())
    if any(k == "__browse_form" for k, _v in items):
        # 本来のGETフォーム送信はactionのクエリを入力項目で置き換える。
        # 先頭のu（宛先hidden）とマーカーを除いた全項目が入力項目で、
        # name="u" の項目もそのまま通す。
        extra = []
        skipped_u = False
        for k, v in items:
            if k in ("__browse_form", "__nav"):
                continue
            if k == "u" and not skipped_u:
                skipped_u = True
                continue
            extra.append((k, v))
        parsed_target = urlparse(target)
        target = urlunparse(parsed_target._replace(query=urlencode(extra)))
    else:
        extra = [(k, v) for k, v in items if k not in ("u", "__nav")]
        if extra:
            parsed_target = urlparse(target)
            merged = parse_qsl(parsed_target.query,
                               keep_blank_values=True) + extra
            target = urlunparse(parsed_target._replace(
                query=urlencode(merged)))
    if not await _host_is_safe(urlparse(target).hostname or ""):
        return HTMLResponse(_error_page("そのホストは開けません"), status_code=400, headers=_BROWSE_HEADERS)
    nav = request.query_params.get("__nav", "")
    if nav not in ("back", "forward", "reload"):
        nav = ""
    # Rangeは動画・音声の読み込み（dest=video/audio）か、拡張子が
    # メディアの直接表示のときだけ転送する。HTMLの部分取得を
    # 書き換えると壊れるため、通常のページ表示では転送しない。
    dest = request.headers.get("sec-fetch-dest", "")
    media_ext = urlparse(target).path.lower().endswith(
        (".mp4", ".webm", ".mov", ".m4v", ".mp3", ".m4a", ".ogg",
         ".opus", ".wav", ".flac"))
    range_header = _normalize_range(request.headers.get("range")) \
        if dest in ("video", "audio") or media_ext else None
    try:
        status, content_type, body, final_url, content_range = \
            await _fetch_capped_range(target, request.url.hostname, range_header)
        if status == 206 and ("text/html" in content_type.lower()
                              or "text/css" in content_type.lower()):
            # 部分HTML/CSSは書き換えられないため全体を取り直す。
            status, content_type, body, final_url, content_range = \
                await _fetch_capped_range(target, request.url.hostname)
            range_header = None
    except _BrowseBlocked as e:
        return HTMLResponse(_error_page(e.message), status_code=403, headers=_BROWSE_HEADERS)
    except _BrowseTooLarge as e:
        return HTMLResponse(
            _error_page(f"ページが大きすぎます（上限 {e.cap // 1024 // 1024}MB）"),
            status_code=413, headers=_BROWSE_HEADERS,
        )
    except httpx.TimeoutException:
        return HTMLResponse(_error_page("取得がタイムアウトしました"), status_code=504, headers=_BROWSE_HEADERS)
    except Exception:
        return HTMLResponse(_error_page("取得できませんでした"), status_code=502, headers=_BROWSE_HEADERS)
    if status == 416 and range_header:
        headers416 = dict(_BROWSE_HEADERS)
        if re.match(r"^bytes \*/\d+$", content_range.strip()):
            headers416["Content-Range"] = content_range.strip()
        return Response(b"", status_code=416, headers=headers416)
    if status >= 400:
        return HTMLResponse(
            _error_page(f"取得先が {status} を返しました"), status_code=502,
            headers=_BROWSE_HEADERS,
        )
    if status < 200 or status in (204, 304) or 300 <= status < 400 or not body:
        # Location無しリダイレクトや中身無し応答をそのまま返すと
        # 真っ白なページになるため、案内ページにする。
        return HTMLResponse(
            _error_page("取得先が中身のない応答を返しました"), status_code=502,
            headers=_BROWSE_HEADERS,
        )
    headers = dict(_BROWSE_HEADERS)
    # Content-Type が無い/汎用でも中身がHTMLなら表示する
    # （ダウンロード扱いになって見れないサイト対策）。
    head = body[:512].lstrip().lstrip(b"\xef\xbb\xbf").lstrip().lower()
    looks_html = head.startswith(
        (b"<!doctype html", b"<html", b"<head", b"<body", b"<title",
         b"<meta", b"<link", b"<style", b"<div", b"<table", b"<form",
         b"<main", b"<section", b"<article", b"<header", b"<nav"))
    if "text/html" in content_type.lower() or \
            "application/xhtml+xml" in content_type.lower() or (
            looks_html and content_type.split(";")[0].strip().lower()
            in ("", "text/plain", "application/octet-stream")):
        text = _decode_text(body, content_type)
        rw = _BrowseRewriter(final_url)
        try:
            rw.feed(text)
            rw.close()
        except Exception:
            return HTMLResponse(_error_page("ページの書き換えに失敗しました"), status_code=502, headers=_BROWSE_HEADERS)
        nav_state = (False, False)
        if dest not in ("iframe", "frame"):
            nav_state = _history_record(_rate_key(request), final_url, nav)
        return HTMLResponse(
            _inject_bar(rw.result(), final_url, nav_state,
                        js_required=_looks_js_required(text)),
            headers={**headers, "Content-Type": "text/html; charset=utf-8"},
        )
    if "text/css" in content_type.lower():
        text = _decode_text(body, content_type)
        return Response(
            _rewrite_css_urls(text, final_url),
            media_type="text/css; charset=utf-8",
            headers=headers,
        )
    return _range_response(status, content_type, body, content_range,
                           range_header, headers)


def _range_response(status, content_type, body, content_range,
                    range_header, headers):
    """Range要求への応答を組み立てる。上流206は検証して素通し、
    上流が無視して全体を返したら手元で切り出して206にする。"""
    headers = dict(headers)
    headers["Accept-Ranges"] = "bytes"
    if range_header and status == 206:
        if not _valid_content_range(content_range, len(body)):
            return JSONResponse(
                {"ok": False, "error": "upstream_range_invalid"},
                status_code=502, headers=headers)
        headers["Content-Range"] = content_range.strip()
        return Response(body, status_code=206,
                        media_type=_response_media_type(content_type),
                        headers=headers)
    if range_header and status == 200 and body:
        sliced = _slice_range(body, range_header)
        if sliced is None:
            headers["Content-Range"] = f"bytes */{len(body)}"
            return Response(b"", status_code=416, headers=headers)
        part, cr = sliced
        headers["Content-Range"] = cr
        return Response(part, status_code=206,
                        media_type=_response_media_type(content_type),
                        headers=headers)
    return Response(body, media_type=_response_media_type(content_type),
                    headers=headers)


@router.get("/browse/nav")
async def browse_nav(request: Request, dir: str = ""):
    """自前履歴の戻る／進む。位置を動かして対象ページへ302する
    （取得と回数制限は遷移先の /browse/go 側で行う）。"""
    denied = await _require_browse(request, count=False)
    if denied:
        return HTMLResponse(_error_page(denied), status_code=403,
                            headers=_BROWSE_HEADERS)
    entry = _history_entry(_rate_key(request))
    if dir == "back" and entry["index"] > 0:
        entry["index"] -= 1
    elif dir == "forward" and entry["index"] < len(entry["stack"]) - 1:
        entry["index"] += 1
    else:
        return HTMLResponse(
            _error_page("戻れる／進めるページがありません"),
            status_code=400, headers=_BROWSE_HEADERS)
    target = entry["stack"][entry["index"]]
    location = ("/browse/go?u=" + quote(target, safe="")
                + "&__nav=" + dir)
    return Response(b"", status_code=302,
                    headers={**_BROWSE_HEADERS, "Location": location})


@router.get("/browse/res")
async def browse_res(request: Request, u: str = ""):
    """画像・CSS・JSなどの素材をプロキシ経由で返す（owner／VIPのみ）。"""
    denied = await _require_browse(request, "asset")
    if denied:
        return JSONResponse({"ok": False, "error": "vip_required", "message": denied}, status_code=403)
    target, err = _normalize_target(u, request.url.hostname)
    if err:
        return JSONResponse({"ok": False, "error": "invalid_url", "message": err}, status_code=400)
    if not await _host_is_safe(urlparse(target).hostname or ""):
        return JSONResponse({"ok": False, "error": "blocked_host"}, status_code=400)
    range_header = _normalize_range(request.headers.get("range"))
    try:
        status, content_type, body, final_url, content_range = \
            await _fetch_capped_range(target, request.url.hostname, range_header)
        if status == 206 and "text/css" in content_type.lower():
            status, content_type, body, final_url, content_range = \
                await _fetch_capped_range(target, request.url.hostname)
            range_header = None
    except _BrowseBlocked:
        return JSONResponse({"ok": False, "error": "blocked_host"}, status_code=400)
    except _BrowseTooLarge:
        return JSONResponse({"ok": False, "error": "too_large"}, status_code=413)
    except httpx.TimeoutException:
        return JSONResponse({"ok": False, "error": "timeout"}, status_code=504)
    except Exception:
        return JSONResponse({"ok": False, "error": "fetch_failed"}, status_code=502)
    if status == 416 and range_header:
        headers416 = dict(_BROWSE_HEADERS)
        if re.match(r"^bytes \*/\d+$", content_range.strip()):
            headers416["Content-Range"] = content_range.strip()
        return Response(b"", status_code=416, headers=headers416)
    if status >= 400:
        return JSONResponse({"ok": False, "error": "upstream_error", "status": status}, status_code=502)
    if status < 200 or status in (204, 304) or 300 <= status < 400 or not body:
        # 中身のない素材を200で返すと、壊れた画像等が無言で欠ける。
        return JSONResponse({"ok": False, "error": "upstream_empty"}, status_code=502)
    # 素材URLを直接開かれた場合もスクリプトが本体オリジンで
    # 実行されないようCSPを付ける（素材としての読み込みには影響なし）。
    headers = dict(_BROWSE_HEADERS)
    # 高速化（2026-12-21 owner要望）: 画像・フォント・CSS等の素材は
    # 端末内キャッシュを許可し、同じページの再表示や共通素材の
    # 取り直しを省く。HTML本文は従来通り no-store。
    _ctype = content_type.split(";")[0].strip().lower()
    if _ctype == "text/css":
        headers["Cache-Control"] = "private, max-age=300"
    elif _ctype.startswith(("image/", "font/", "audio/", "video/")) \
            or _ctype in ("application/font-woff", "application/font-woff2",
                          "application/x-font-woff",
                          "application/x-font-woff2"):
        headers["Cache-Control"] = "private, max-age=3600"
    if "text/css" in content_type.lower():
        text = _decode_text(body, content_type)
        return Response(_rewrite_css_urls(text, final_url), media_type="text/css; charset=utf-8", headers=headers)
    return _range_response(status, content_type, body, content_range,
                           range_header, headers)
