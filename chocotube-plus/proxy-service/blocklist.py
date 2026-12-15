"""動画配信サイトのブロックリスト（v2.32、プロキシ側）。

既定リストは本体 routers/blocklist.py と同一に保つこと
（test/test_webproxy_v232.py が一致を検証する）。owner が本体サイトで
変更したリストは、本体の公開エンドポイント
GET /api/web-proxy/blocklist から60秒キャッシュで取得して反映する。
取得失敗時は最後に成功したリスト、無ければコード内デフォルトで
ブロックを継続する（fail-closed寄り。取得失敗で開通しない）。

画像配信サイト・画像CDN（ytimg.com、twimg.com等）は対象にしない。
"""

from __future__ import annotations

import asyncio
import json
import re
import time
import urllib.request

MAX_BLOCKED_DOMAINS = 200
_CACHE_TTL = 60.0
_FETCH_TIMEOUT = 3.0
_MAX_RESPONSE_BYTES = 256 * 1024

DEFAULT_BLOCKED_DOMAINS = (
    # 動画配信
    "youtube.com", "youtu.be", "youtube-nocookie.com", "googlevideo.com",
    "twitch.tv", "nicovideo.jp", "abema.tv", "netflix.com",
    "hulu.jp", "hulu.com", "disneyplus.com", "primevideo.com",
    "bilibili.com", "vimeo.com", "dailymotion.com", "tiktok.com",
    "video.dmm.co.jp",
    # 大人向け動画
    "pornhub.com", "xvideos.com", "xnxx.com", "xhamster.com",
    "redtube.com", "youporn.com", "spankbang.com", "eporner.com",
    "youjizz.com", "tube8.com", "beeg.com", "stripchat.com",
    "chaturbate.com",
)

_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")

_cache: dict = {"domains": None, "at": 0.0}
_inflight: asyncio.Task | None = None


def normalize_domain(raw) -> str | None:
    if not isinstance(raw, str):
        return None
    text = raw.strip().lower()
    if not text or any(ch.isspace() for ch in text):
        return None
    if "://" in text:
        text = text.split("://", 1)[1]
    text = text.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    if "@" in text:
        text = text.rsplit("@", 1)[1]
    if text.startswith("*."):
        text = text[2:]
    text = text.strip(".")
    if ":" in text:
        host, _, port = text.rpartition(":")
        if not port.isdigit():
            return None
        text = host
    if not text or len(text) > 253 or "." not in text:
        return None
    try:
        text = text.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        return None
    labels = text.split(".")
    if len(labels) < 2 or any(not _LABEL_RE.match(label) for label in labels):
        return None
    if labels[-1].isdigit():
        return None
    return text


def clean_domains(value) -> list | None:
    if not isinstance(value, list) or len(value) > MAX_BLOCKED_DOMAINS:
        return None
    out: list[str] = []
    seen: set[str] = set()
    for item in value:
        domain = normalize_domain(item)
        if domain is None:
            return None
        if domain not in seen:
            seen.add(domain)
            out.append(domain)
    return out


def is_blocked_host(host: str, domains) -> bool:
    """一致またはサブドメインなら True。類似ドメインは対象外。"""
    text = (host or "").strip().lower().rstrip(".")
    if not text:
        return False
    try:
        text = text.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        return False
    for domain in domains or ():
        if text == domain or text.endswith("." + domain):
            return True
    return False


def _fetch_sync(main_site_url: str) -> list | None:
    url = main_site_url.rstrip("/") + "/api/web-proxy/blocklist"
    request = urllib.request.Request(
        url, headers={"User-Agent": "abehiroshi-web-proxy blocklist",
                      "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=_FETCH_TIMEOUT) as resp:
            if resp.status != 200:
                return None
            body = resp.read(_MAX_RESPONSE_BYTES + 1)
    except Exception:
        return None
    if len(body) > _MAX_RESPONSE_BYTES:
        return None
    try:
        data = json.loads(body.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    return clean_domains(data.get("domains"))


async def current_domains(main_site_url: str) -> list:
    """有効リストを返す（60秒キャッシュ、失敗時は前回値／既定）。"""
    global _inflight
    now = time.monotonic()
    if _cache["domains"] is not None and now - _cache["at"] < _CACHE_TTL:
        return list(_cache["domains"])
    if _inflight is None or _inflight.done():
        _inflight = asyncio.ensure_future(
            asyncio.to_thread(_fetch_sync, main_site_url))
    try:
        fetched = await asyncio.shield(_inflight)
    except Exception:
        fetched = None
    if fetched is not None:
        _cache["domains"] = fetched
        _cache["at"] = time.monotonic()
        return list(fetched)
    # 取得失敗: 前回成功値があればそれを、無ければ既定で継続する。
    # 次回すぐ再試行できるよう、失敗時刻も短く記録する。
    _cache["at"] = time.monotonic() - _CACHE_TTL + 10
    if _cache["domains"] is not None:
        return list(_cache["domains"])
    return list(DEFAULT_BLOCKED_DOMAINS)
