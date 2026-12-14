"""ダウンロード領域のバグ修正テスト。

検証すること:
- 同じファイルの短時間の再要求（二重クリック・レジューム・再試行）で
  回数を二重消費しない。別ファイルは通常通り消費する
- HEAD リクエストでは回数を消費しない（405）
- via=pc で PC中継がオフ（公開トンネル不達＋中継ホスト無し）のときは
  502 で、回数を消費しない
- /api/dl/status：プレミアムは tier=premium・上限30で返る
  （role は互換のため "vip"）。Worker 不達時は remaining=None
  （「あと0回」と誤表示しない）
- 無効な共有 VIP クッキーが残っていても、個人トークンで数える

実行: python3 test/test_dl_bugs.py
"""

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from starlette.requests import Request

import core
from routers.videos import download as dl_router
from routers.videos import watch as watch_router


def make_request(method="GET", cookie="") -> Request:
    headers = [(b"cookie", cookie.encode())] if cookie else []
    scope = {
        "type": "http",
        "method": method,
        "path": "/download",
        "headers": headers,
        "client": ("203.0.113.1", 12345),
        "query_string": b"",
        "scheme": "http",
        "server": ("testserver", 80),
    }
    return Request(scope)


def main() -> int:
    failures = []

    def check(name, cond, detail=""):
        print(("PASS " if cond else "FAIL ") + name + (f" :: {detail}" if detail and not cond else ""))
        if not cond:
            failures.append(name)

    gv_url = "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1&itag=22"

    async def cases():
        results = {}
        consume_calls = {"n": 0}
        orig = {
            "role": dl_router._role_of,
            "tier": dl_router._tier_of,
            "consume": dl_router._worker_dl_consume,
            "status": dl_router._worker_dl_status,
            "verify": dl_router._worker_verify,
            "alive": dl_router._dl_public_alive,
            "emergency": core.is_emergency,
            "comp_urls": watch_router._COMP_EXT_URLS,
        }

        async def fake_consume(_token, _url=""):
            consume_calls["n"] += 1
            return True, {"allowed": True, "used": consume_calls["n"], "remaining": 9, "limit": 10}

        async def role_vip(_req):
            return "vip"

        async def no_emergency():
            return False

        dl_router._worker_dl_consume = fake_consume
        dl_router._role_of = role_vip
        core.is_emergency = no_emergency
        try:
            # ── 二重消費防止 ──
            dl_router._dl_recent_consumes.clear()
            consume_calls["n"] = 0
            r1 = await dl_router.download(make_request(), url=gv_url, filename="movie_720p.mp4", via="")
            r2 = await dl_router.download(make_request(), url=gv_url, filename="movie_720p.mp4", via="")
            results["dedupe"] = (r1.status_code, r2.status_code, consume_calls["n"])
            r3 = await dl_router.download(make_request(), url=gv_url, filename="other_720p.mp4", via="")
            results["dedupe_other"] = (r3.status_code, consume_calls["n"])

            # ── HEAD は消費しない ──
            dl_router._dl_recent_consumes.clear()
            consume_calls["n"] = 0
            r = await dl_router.download(make_request(method="HEAD"), url=gv_url, filename="movie_720p.mp4", via="")
            results["head"] = (r.status_code, consume_calls["n"])

            # ── via=pc で PC中継オフなら消費しない ──
            dl_router._dl_recent_consumes.clear()
            consume_calls["n"] = 0

            async def not_alive():
                return False

            dl_router._dl_public_alive = not_alive
            watch_router._COMP_EXT_URLS = []
            r = await dl_router.download(make_request(), url=gv_url, filename="movie_720p.mp4", via="pc")
            results["pc_off"] = (r.status_code, consume_calls["n"])

            # ── /api/dl/status プレミアム ──
            async def tier_premium(_req):
                return "premium"

            async def status_premium(_token):
                return {"ok": True, "role": "premium", "used": 1, "remaining": 29, "limit": 30}

            dl_router._tier_of = tier_premium
            dl_router._worker_dl_status = status_premium
            results["status_premium"] = await dl_router.api_dl_status(make_request())

            # Worker 不達時は remaining=None・上限はレベル仕様（30）
            async def status_down(_token):
                return None

            dl_router._worker_dl_status = status_down
            results["status_down"] = await dl_router.api_dl_status(make_request())

            # ── 無効な共有 VIP クッキー＋個人トークン ──
            async def verify_invalid(_token):
                return None

            dl_router._worker_verify = verify_invalid
            req = make_request(cookie="choco_vip=stale-token; choco_user=personal-token")
            results["token_stale_vip"] = await dl_router._dl_token_of(req)

            async def verify_vip(_token):
                return "vip"

            dl_router._worker_verify = verify_vip
            results["token_valid_vip"] = await dl_router._dl_token_of(req)
        finally:
            dl_router._role_of = orig["role"]
            dl_router._tier_of = orig["tier"]
            dl_router._worker_dl_consume = orig["consume"]
            dl_router._worker_dl_status = orig["status"]
            dl_router._worker_verify = orig["verify"]
            dl_router._dl_public_alive = orig["alive"]
            core.is_emergency = orig["emergency"]
            watch_router._COMP_EXT_URLS = orig["comp_urls"]
            dl_router._dl_recent_consumes.clear()
        return results

    res = asyncio.run(cases())
    check("同じファイルの再要求は1回だけ消費",
          res["dedupe"] == (302, 302, 1), str(res["dedupe"]))
    check("別ファイルは通常通り消費",
          res["dedupe_other"] == (302, 2), str(res["dedupe_other"]))
    check("HEAD は 405 で消費しない",
          res["head"] == (405, 0), str(res["head"]))
    check("via=pc で PC中継オフは 502 で消費しない",
          res["pc_off"] == (502, 0), str(res["pc_off"]))
    sp = res["status_premium"]
    check("プレミアム status は tier=premium・上限30・残り29",
          sp.get("tier") == "premium" and sp.get("limit") == 30 and sp.get("remaining") == 29,
          str(sp))
    sd = res["status_down"]
    check("Worker 不達時は remaining=None・上限30（誤表示しない）",
          sd.get("remaining") is None and sd.get("limit") == 30, str(sd))
    check("無効な共有VIPクッキーは飛ばして個人トークンを使う",
          res["token_stale_vip"] == "personal-token", str(res["token_stale_vip"]))
    check("有効な共有VIPクッキーは従来通り優先",
          res["token_valid_vip"] == "stale-token", str(res["token_valid_vip"]))

    print()
    if failures:
        print(f"{len(failures)} 件失敗: {failures}")
        return 1
    print("全テスト合格")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
