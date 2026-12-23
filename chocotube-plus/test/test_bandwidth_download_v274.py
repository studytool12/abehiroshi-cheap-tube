"""v2.74 帯域保護（ダウンロード本体をRender経由にしない）の単体テスト。

検証すること:
- gateway._large_download_redirect が、/download の大型メディア応答だけを
  取得元URLへの302対象にし、小さい応答・エラー頁・対象外パス・
  許可外ホストは従来通り流す（None）
- サイズ不明のメディア応答は安全側で302対象にする

実行: python3 test/test_bandwidth_download_v274.py
"""

import os
import sys
from urllib.parse import quote

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import gateway

PASSED = []
FAILED = []


def check(name, cond):
    (PASSED if cond else FAILED).append(name)
    print(("PASS" if cond else "FAIL"), name)


def scope(url, path="/download", method="GET"):
    return {
        "path": path,
        "method": method,
        "query_string": f"url={quote(url, safe='')}&filename=x.mp4".encode(),
    }


GV = "https://rr1---sn.example.googlevideo.com/videoplayback?id=abc&itag=18"
COBALT = "https://rue-cobalt.xenon.zone/tunnel?id=abc"


def main():
    big = {"content-type": "video/mp4", "content-length": "50000000"}
    check("大型googlevideoは302対象",
          gateway._large_download_redirect(scope(GV), 200, big) == GV)
    check("大型Cobalt tunnelは302対象",
          gateway._large_download_redirect(scope(COBALT), 200, big) == COBALT)
    check("206 Range応答も302対象",
          gateway._large_download_redirect(scope(GV), 206, big) == GV)
    check("小さい応答は中継のまま",
          gateway._large_download_redirect(
              scope(GV), 200,
              {"content-type": "video/mp4", "content-length": "500000"}) is None)
    check("エラー頁は中継のまま",
          gateway._large_download_redirect(
              scope(GV), 200,
              {"content-type": "text/html", "content-length": "50000000"}) is None)
    check("エラー status は中継のまま",
          gateway._large_download_redirect(scope(GV), 502, big) is None)
    check("対象外パスは中継のまま",
          gateway._large_download_redirect(scope(GV, path="/watch"), 200, big) is None)
    check("許可外ホストへは誘導しない",
          gateway._large_download_redirect(
              scope("https://evil.example.com/file.mp4"), 200, big) is None)
    check("許可ホストでも対象外パスへは誘導しない",
          gateway._large_download_redirect(
              scope("https://rue-cobalt.xenon.zone/other"), 200, big) is None)
    check("サイズ不明のメディアは安全側で302対象",
          gateway._large_download_redirect(
              scope(GV), 200, {"content-type": "audio/mpeg"}) == GV)
    check("サイズ不明のJSONは中継のまま",
          gateway._large_download_redirect(
              scope(GV), 200, {"content-type": "application/json"}) is None)
    check("POSTは対象外",
          gateway._large_download_redirect(scope(GV, method="POST"), 200, big) is None)

    print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
