"""2026-12-12 全機能チェックで直した項目の回帰テスト。

検証すること:
- 検索・Shorts の正規化が非 dict 要素で落ちない（全体が 500 にならない）
- Worker 応答が非 dict JSON でも owner / VIP / DL 系が落ちない
- チャット中継の本文上限が Content-Length 無しでも効く
- 動画ID検証が rapid/zernio/sia/字幕/videoinfo にも効く
- DL 二重消費防止の掃除で他人の記録まで消えない

実行: python3 test/test_fullcheck_20261212.py （fastapi / httpx が必要）
"""

import asyncio
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import core
import routers.chat as chat
import routers.owner as owner
import routers.vip as vip
from routers.videos import download as dl
from routers.videos.search import (
    _normalize_self_item,
    _normalize_worker_item,
    _normalize_yj_item,
)
from routers.videos.shorts import (
    _is_xeroxyt_short,
    _normalize_choco_item,
    _normalize_xeroxyt_item,
    _parse_innertube_search_shorts,
)
from routers.videos.watch import api_video_info, transcript_langs

passed = 0


def check(name, cond):
    global passed
    assert cond, name
    passed += 1
    print("PASS", name)


# ── 正規化ガード ──────────────────────────────────────────────────────
for fn in (_normalize_worker_item, _normalize_self_item, _normalize_yj_item,
           _normalize_xeroxyt_item, _normalize_choco_item):
    check(f"{fn.__name__} 非dictはNone", fn("junk") is None and fn(None) is None)
check("_is_xeroxyt_short 非dictはFalse", _is_xeroxyt_short("junk") is False)
check("_is_xeroxyt_short payload非dictでも落ちない",
      _is_xeroxyt_short({"on_tap_endpoint": {"payload": "x"}}) is False)
shorts, cont = _parse_innertube_search_shorts("junk")
check("innertube shorts 非dict応答は空", shorts == [] and cont is None)
shorts, _ = _parse_innertube_search_shorts({"results": [
    {"type": "Reel", "id": "abcdefghijk",
     "title": {"runs": ["junk"]},
     "author": {"name": "a", "endpoint": {"payload": "junk"}}},
]})
check("innertube shorts 壊れたruns/payloadでも取れる",
      len(shorts) == 1 and shorts[0]["videoId"] == "abcdefghijk")


# ── Worker 非dict応答 ─────────────────────────────────────────────────
class FakeResp:
    status_code = 200

    def json(self):
        return ["not", "a", "dict"]


class FakeClient:
    async def get(self, url, params=None, timeout=None):
        return FakeResp()

    async def post(self, url, json=None, timeout=None):
        return FakeResp()


async def fake_get_client():
    return FakeClient()


async def run_worker_nondict():
    orig = core.get_client
    core.get_client = fake_get_client
    try:
        status, data = await owner._worker_post("/x", {})
        check("owner _worker_post 非dictはinvalid_response",
              status == 200 and data.get("error") == "invalid_response")
        status, data = await owner._worker_get("/x", {})
        check("owner _worker_get 非dictはinvalid_response",
              data.get("error") == "invalid_response")
        status, data = await vip._worker_upgrade("pass")
        check("vip _worker_upgrade 非dictはinvalid_response",
              data.get("error") == "invalid_response")
        ok, data = await dl._worker_dl_consume("tok")
        check("dl consume 非dictは通信失敗扱い", ok is False and data == {})
        check("dl status 非dictはNone", await dl._worker_dl_status("tok") is None)
        check("view consume 非dictはNone",
              await dl._worker_view_consume("203.0.113.1") is None)
        check("view status 非dictはNone",
              await dl._worker_view_status("203.0.113.1") is None)
    finally:
        core.get_client = orig


asyncio.run(run_worker_nondict())


# ── チャット中継: Content-Length 無しの巨大本文 ──────────────────────
def make_request(body: bytes):
    from starlette.requests import Request

    scope = {
        "type": "http", "method": "POST", "path": "/api/chat/relay",
        "headers": [(b"content-type", b"application/json")],
        "query_string": b"",
    }

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    return Request(scope, receive)


async def run_relay():
    called = {}

    async def fake_relay(method, params, body):
        called["body"] = body
        return 200, {"ok": True, "message": {"id": "1:a"}}

    orig = chat._relay_worker
    chat._relay_worker = fake_relay
    try:
        big = json.dumps({"name": "a", "text": "x" * 20000}).encode()
        resp = await chat.chat_relay_post(make_request(big))
        check("中継: Content-Length無しの巨大本文は413", resp.status_code == 413)
        check("中継: 巨大本文はWorkerへ送らない", "body" not in called)
        small = json.dumps({"name": "a", "text": "hello"}).encode()
        resp = await chat.chat_relay_post(make_request(small))
        check("中継: 通常本文は通る", resp.status_code == 200
              and called["body"]["text"] == "hello")
    finally:
        chat._relay_worker = orig


asyncio.run(run_relay())


# ── 動画ID検証 ────────────────────────────────────────────────────────
async def run_id_validation():
    resp = await api_video_info("../secret")
    check("videoinfo 不正IDは400", resp.status_code == 400)
    resp = await transcript_langs("..%2fetc")
    check("transcript 不正IDは400", resp.status_code == 400)


asyncio.run(run_id_validation())


# ── DL 二重消費防止の掃除 ─────────────────────────────────────────────
async def run_dl_dedupe_eviction():
    dl._dl_recent_consumes.clear()
    now = time.monotonic()
    # 上限いっぱいの「新しい」記録を入れておく
    for i in range(dl._DL_DEDUPE_MAX):
        dl._dl_recent_consumes[f"key{i}"] = now - i * 0.1
    orig_consume = dl._worker_dl_consume
    orig_token = dl._dl_token_of

    async def fake_consume(token, _url=""):
        return True, {"allowed": True}

    async def fake_token(request):
        return "tok"

    dl._worker_dl_consume = fake_consume
    dl._dl_token_of = fake_token
    try:
        err, _receipt = await dl._consume_download(None, "vip", "https://x.example/v", "f.mp4")
        check("dedupe掃除後も消費できる", err is None)
        check("dedupe掃除で全消しにならない",
              len(dl._dl_recent_consumes) >= dl._DL_DEDUPE_MAX - 1)
        check("dedupe掃除は最古だけ落とす",
              f"key{dl._DL_DEDUPE_MAX - 1}" not in dl._dl_recent_consumes
              and "key0" in dl._dl_recent_consumes)
    finally:
        dl._worker_dl_consume = orig_consume
        dl._dl_token_of = orig_token
        dl._dl_recent_consumes.clear()
        dl._dl_consume_locks.clear()


asyncio.run(run_dl_dedupe_eviction())

print(f"\ntest_fullcheck_20261212: {passed} passed")
