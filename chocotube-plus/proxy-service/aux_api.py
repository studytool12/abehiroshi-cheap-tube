"""本体サイトから分散された補助API取得（v2.32）。

本体（abehiroshi-cheap）の処理の一部を、別Renderアカウントのこの
サービスへ移すための内部専用API。任意URL取得は作らず、許可リストの
4種類（SponsorBlock / Return YouTube Dislike / DeArrow / 検索
サジェスト）だけを固定の上流ホストから取得・正規化・キャッシュする。

- 認証は app.py 側で共有シークレット（PROXY_TOKEN_SECRET）の
  定数時間比較を行う。ここでは認証済み前提で処理する。
- SponsorBlock / DeArrow は従来通り SHA256 先頭4文字照会で、
  動画IDそのものを上流へ送らない。
- 上流応答はサイズ・タイムアウトに上限を付け、リダイレクトは
  同一ホストの https のみ追従する（SSRFの踏み台にしない）。
- 上流エラー時は例外（AuxError）を投げ、本体側が従来のローカル
  取得へフォールバックできるようにする。空の成功応答と混同しない。
- キャッシュはメモリ内（TTL・件数上限・single-flight）。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request

_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,20}$")
_MAX_UPSTREAM_BYTES = 1024 * 1024
_UPSTREAM_TIMEOUT = 4.0
_CACHE_MAX = 1000

_TTL_OK = 6 * 3600
_TTL_EMPTY = 1800
_TTL_SUGGEST = 300
_TTL_ERROR = 60

_SB_CATEGORIES = ("sponsor", "selfpromo", "interaction", "intro", "outro",
                  "preview", "music_offtopic", "filler", "poi_highlight")
_SB_ACTION_TYPES = ("skip", "mute", "full", "poi")
_SB_QUERY = (
    "categories=" + urllib.parse.quote(
        '["sponsor","selfpromo","interaction","intro","outro","preview",'
        '"music_offtopic","filler","poi_highlight"]')
    + "&actionTypes=" + urllib.parse.quote('["skip","mute","full","poi"]')
)


class AuxError(Exception):
    """上流取得の失敗。本体側はローカル取得へフォールバックする。"""


# ── キャッシュ＋single-flight＋統計 ──────────────────────────────────

_cache: dict = {}      # key -> (expires_at, value or None, is_error)
_inflight: dict = {}   # key -> asyncio.Task
_stats: dict = {}      # kind -> {requests, hits, misses, errors, upstream}


def _stat(kind: str, field: str) -> None:
    bucket = _stats.setdefault(
        kind, {"requests": 0, "hits": 0, "misses": 0, "errors": 0,
               "upstream": 0})
    bucket[field] += 1


def stats() -> dict:
    """秘密情報を含まない軽い利用統計（/healthz・内部専用で返す）。"""
    return {
        kind: dict(bucket) for kind, bucket in sorted(_stats.items())
    } | {"cache_entries": len(_cache)}


def _store(key: str, value, ttl: float, is_error: bool) -> None:
    if len(_cache) >= _CACHE_MAX and key not in _cache:
        now = time.time()
        for k in [k for k, (exp, _v, _e) in _cache.items() if exp <= now]:
            _cache.pop(k, None)
        while len(_cache) >= _CACHE_MAX:
            _cache.pop(min(_cache, key=lambda k: _cache[k][0]), None)
    _cache[key] = (time.time() + ttl, value, is_error)


async def _cached(kind: str, key: str, fetcher):
    """fetcher() -> (value, ttl)。失敗は AuxError を伝播し短く記憶する。"""
    _stat(kind, "requests")
    cached = _cache.get(key)
    if cached and cached[0] > time.time():
        if cached[2]:
            _stat(kind, "errors")
            raise AuxError("upstream error (cached)")
        _stat(kind, "hits")
        return cached[1]
    _stat(kind, "misses")
    task = _inflight.get(key)
    if task is None or task.done():
        task = asyncio.ensure_future(_fetch_and_store(kind, key, fetcher))
        _inflight[key] = task
    try:
        return await asyncio.shield(task)
    finally:
        if task.done() and _inflight.get(key) is task:
            _inflight.pop(key, None)


async def _fetch_and_store(kind: str, key: str, fetcher):
    try:
        value, ttl = await fetcher()
    except AuxError:
        _stat(kind, "errors")
        _store(key, None, _TTL_ERROR, True)
        raise
    _store(key, value, ttl, False)
    return value


# ── 上流取得（固定ホストのみ・サイズ/時間上限・同一ホスト遷移のみ） ──

class _SameHostRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        old = urllib.parse.urlsplit(req.full_url)
        new = urllib.parse.urlsplit(newurl)
        if new.scheme != "https" or new.hostname != old.hostname:
            raise AuxError("redirect to other host refused")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _fetch_json_sync(url: str, kind: str):
    """(status, payload) を返す。404 は (404, None)。他は AuxError。"""
    _stat(kind, "upstream")
    request = urllib.request.Request(
        url, headers={"User-Agent": "abehiroshi-cheap aux (proxy service)",
                      "Accept": "application/json"})
    opener = urllib.request.build_opener(_SameHostRedirectHandler())
    try:
        with opener.open(request, timeout=_UPSTREAM_TIMEOUT) as resp:
            body = resp.read(_MAX_UPSTREAM_BYTES + 1)
            status = resp.status
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return 404, None
        raise AuxError(f"upstream http {exc.code}") from None
    except AuxError:
        raise
    except Exception:
        raise AuxError("upstream fetch failed") from None
    if len(body) > _MAX_UPSTREAM_BYTES:
        raise AuxError("upstream response too large")
    try:
        return status, json.loads(body.decode("utf-8"))
    except Exception:
        raise AuxError("upstream response is not json") from None


async def _fetch_json(url: str, kind: str):
    return await asyncio.to_thread(_fetch_json_sync, url, kind)


def valid_video_id(video_id: str) -> bool:
    return bool(_VIDEO_ID_RE.match(video_id or ""))


# ── SponsorBlock ─────────────────────────────────────────────────────

def _sb_normalize(payload, video_id: str) -> list:
    if not isinstance(payload, list):
        return []
    entry = None
    for item in payload:
        if isinstance(item, dict) and item.get("videoID") == video_id:
            entry = item
            break
    if not entry or not isinstance(entry.get("segments"), list):
        return []
    out = []
    for seg in entry["segments"]:
        if not isinstance(seg, dict):
            continue
        category = seg.get("category")
        action = seg.get("actionType") or "skip"
        span = seg.get("segment")
        if category not in _SB_CATEGORIES or action not in _SB_ACTION_TYPES:
            continue
        if not (isinstance(span, list) and len(span) == 2):
            continue
        start, end = span
        if isinstance(start, bool) or isinstance(end, bool):
            continue
        if not isinstance(start, (int, float)) \
                or not isinstance(end, (int, float)):
            continue
        start, end = float(start), float(end)
        if start < 0 or end > 86400 or end < start:
            continue
        if action in ("skip", "mute") and end <= start:
            continue
        uuid = seg.get("UUID")
        out.append({
            "start": round(start, 3),
            "end": round(end, 3),
            "category": category,
            "actionType": action,
            "uuid": uuid[:128] if isinstance(uuid, str) else "",
        })
    out.sort(key=lambda s: (s["start"], s["end"]))
    return out[:100]


async def sponsorblock(video_id: str) -> dict:
    async def fetch():
        prefix = hashlib.sha256(video_id.encode()).hexdigest()[:4]
        status, payload = await _fetch_json(
            f"https://sponsor.ajay.app/api/skipSegments/{prefix}?{_SB_QUERY}",
            "sponsorblock")
        if status == 404:
            return {"videoId": video_id, "segments": []}, _TTL_EMPTY
        segments = _sb_normalize(payload, video_id)
        return ({"videoId": video_id, "segments": segments},
                _TTL_OK if segments else _TTL_EMPTY)

    return await _cached("sponsorblock", f"sb:{video_id}", fetch)


# ── Return YouTube Dislike ───────────────────────────────────────────

def _ryd_normalize(payload) -> dict | None:
    if not isinstance(payload, dict):
        return None
    out = {}
    for key in ("likes", "dislikes", "viewCount"):
        value = payload.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        value = int(value)
        if value < 0 or value > 10 ** 13:
            return None
        out[key] = value
    rating = payload.get("rating")
    out["rating"] = (round(float(rating), 3)
                     if isinstance(rating, (int, float))
                     and not isinstance(rating, bool)
                     and 0 <= float(rating) <= 5 else None)
    return out


async def ryd(video_id: str) -> dict:
    async def fetch():
        _status, payload = await _fetch_json(
            "https://returnyoutubedislikeapi.com/votes?videoId="
            + urllib.parse.quote(video_id, safe=""), "ryd")
        result = _ryd_normalize(payload)
        if result is None:
            raise AuxError("ryd payload invalid")
        return {"videoId": video_id, "available": True, **result}, _TTL_OK

    return await _cached("ryd", f"ryd:{video_id}", fetch)


# ── DeArrow ──────────────────────────────────────────────────────────

def _dearrow_pick(items, key):
    if not isinstance(items, list):
        return None
    cands, original_votes = [], 0
    for item in items[:50]:
        if not isinstance(item, dict):
            continue
        votes = item.get("votes")
        if isinstance(votes, bool) or not isinstance(votes, (int, float)):
            continue
        votes = int(votes)
        if item.get("original"):
            original_votes = max(original_votes, votes)
            continue
        value = item.get(key)
        if key == "title":
            if not isinstance(value, str) or not value.strip() \
                    or len(value) > 300:
                continue
            value = value.strip()
        else:
            if isinstance(value, bool) \
                    or not isinstance(value, (int, float)):
                continue
            value = float(value)
            if value < 0 or value > 86400:
                continue
        cands.append((bool(item.get("locked")), votes, value))
    if not cands:
        return None
    locked = [c for c in cands if c[0]]
    if locked:
        return max(locked, key=lambda c: c[1])[2]
    best = max(cands, key=lambda c: c[1])
    if best[1] >= 2 and best[1] > original_votes:
        return best[2]
    return None


def _dearrow_normalize(payload, video_id: str) -> dict | None:
    if not isinstance(payload, dict):
        return None
    entry = payload.get(video_id)
    if not isinstance(entry, dict):
        return None
    title = _dearrow_pick(entry.get("titles"), "title")
    thumb_time = _dearrow_pick(entry.get("thumbnails"), "timestamp")
    if title is None and thumb_time is None:
        return None
    return {"title": title, "thumbnailTime": thumb_time}


async def dearrow(video_id: str) -> dict:
    async def fetch():
        prefix = hashlib.sha256(video_id.encode()).hexdigest()[:4]
        status, payload = await _fetch_json(
            f"https://sponsor.ajay.app/api/branding/{prefix}", "dearrow")
        if status == 404:
            return {"videoId": video_id, "available": False}, _TTL_EMPTY
        result = _dearrow_normalize(payload, video_id)
        if result is None:
            return {"videoId": video_id, "available": False}, _TTL_EMPTY
        return ({"videoId": video_id, "available": True, **result}, _TTL_OK)

    return await _cached("dearrow", f"dearrow:{video_id}", fetch)


# ── 検索サジェスト ───────────────────────────────────────────────────

async def suggestions(query: str) -> dict:
    async def fetch():
        _status, payload = await _fetch_json(
            "https://suggestqueries.google.com/complete/search?client=firefox"
            "&ds=yt&q=" + urllib.parse.quote(query, safe=""), "suggestions")
        if not (isinstance(payload, list) and len(payload) > 1
                and isinstance(payload[1], list)):
            raise AuxError("suggestions payload invalid")
        items = [str(s)[:200] for s in payload[1][:20]
                 if isinstance(s, str) and s]
        return {"suggestions": items}, _TTL_SUGGEST

    return await _cached("suggestions", f"suggest:{query}", fetch)
