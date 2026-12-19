"""v2.65 回帰テスト：PC中継ダウンロードのRender中継フォールバック廃止。

検証すること:
- via=pc でPC公開トンネルが落ちているときは、中継ホストが設定されて
  いても本体を中継せず 502（pc_relay_offline）で、回数を消費しない
- via=pc でトンネルが生きているときは従来通り302でPCへ直接誘導し、
  回数を1回消費する
- 通常ダウンロード（googlevideo）は従来通りWorkerプロキシへ302
- download.py に StreamingResponse 中継が残っていない
- バージョン3か所が2.66、配布リンク186件

実行: python3 test/test_download_v264.py
"""

import asyncio
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from starlette.requests import Request  # noqa: E402

import core  # noqa: E402
from routers.videos import download as dl_router  # noqa: E402
from routers.videos import watch as watch_router  # noqa: E402

failures = []


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f" :: {detail}" if detail and not cond else ""))
    if not cond:
        failures.append(name)


def make_request() -> Request:
    scope = {
        "type": "http", "method": "GET", "path": "/download",
        "headers": [], "client": ("203.0.113.1", 12345),
        "query_string": b"", "scheme": "http", "server": ("testserver", 80),
    }
    return Request(scope)


def main() -> int:
    gv_url = "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1&itag=22"
    consume_calls = {"n": 0}
    orig = {
        "role": dl_router._role_of,
        "consume": dl_router._worker_dl_consume,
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

    async def cases():
        results = {}
        dl_router._worker_dl_consume = fake_consume
        dl_router._role_of = role_vip
        core.is_emergency = no_emergency
        try:
            # トンネルdown＋中継ホスト設定ありでも中継せず502・未消費
            dl_router._dl_recent_consumes.clear()
            consume_calls["n"] = 0

            async def not_alive():
                return False

            dl_router._dl_public_alive = not_alive
            watch_router._COMP_EXT_URLS = ["https://example.invalid"]
            r = await dl_router.download(make_request(), url=gv_url,
                                         filename="movie_720p.mp4", via="pc")
            body = json.loads(r.body.decode())
            results["pc_down"] = (r.status_code, body.get("error"), consume_calls["n"],
                                  "帯域保護" in body.get("message", ""))

            # トンネルupなら302でPC公開/dlへ・1回消費
            dl_router._dl_recent_consumes.clear()
            consume_calls["n"] = 0

            async def alive():
                return True

            dl_router._dl_public_alive = alive
            r = await dl_router.download(make_request(), url=gv_url,
                                         filename="movie_720p.mp4", via="pc")
            results["pc_up"] = (r.status_code, consume_calls["n"],
                                r.headers.get("location", "").startswith(
                                    dl_router._DL_PUBLIC_BASE + "/dl?"))

            # 通常ダウンロードはWorkerプロキシへ302（不変）
            dl_router._dl_recent_consumes.clear()
            consume_calls["n"] = 0
            r = await dl_router.download(make_request(), url=gv_url,
                                         filename="movie_720p.mp4", via="")
            results["normal"] = (r.status_code, consume_calls["n"],
                                 "/api/dl/proxy" in r.headers.get("location", ""))
        finally:
            dl_router._role_of = orig["role"]
            dl_router._worker_dl_consume = orig["consume"]
            dl_router._dl_public_alive = orig["alive"]
            core.is_emergency = orig["emergency"]
            watch_router._COMP_EXT_URLS = orig["comp_urls"]
            dl_router._dl_recent_consumes.clear()
        return results

    res = asyncio.run(cases())
    check("via=pc トンネルdownは502・中継なし・回数未消費",
          res["pc_down"] == (502, "pc_relay_offline", 0, True), str(res["pc_down"]))
    check("via=pc トンネルupは302でPCへ・1回消費",
          res["pc_up"] == (302, 1, True), str(res["pc_up"]))
    check("通常ダウンロードはWorkerプロキシへ302・1回消費",
          res["normal"] == (302, 1, True), str(res["normal"]))

    src = (ROOT / "routers/videos/download.py").read_text()
    check("download.pyにStreamingResponse中継が残っていない",
          "StreamingResponse" not in src and "_get_dl_relay_client" not in src)
    check("version.json 2.66",
          json.loads((ROOT / "version.json").read_text())["ver"] == "2.66")
    check("pages CURRENT_VERSION 2.66",
          'CURRENT_VERSION = "2.66"' in (ROOT / "routers/pages.py").read_text())
    check("core APP_VERSION 2.66",
          'APP_VERSION = "2.66"' in (ROOT / "core.py").read_text())
    check("about v2.65帯域保護",
          "v2.65" in (ROOT / "templates/about.html").read_text())

    from routers.links_data import DISTRIBUTION_LINKS
    check("配布リンク186件", len(DISTRIBUTION_LINKS) == 186)

    print()
    if failures:
        print(f"{len(failures)} 件失敗: {failures}")
        return 1
    print("全テスト合格")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
