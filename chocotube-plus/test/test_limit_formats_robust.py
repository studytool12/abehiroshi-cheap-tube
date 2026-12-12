"""レベル別形式制限（_limit_formats_for_role）の堅牢化テスト。

検証すること:
- 高さ判定: 720p60 / hd720 / size / medium を読み、"4K" を 4 と誤読しない
- 上限レベルでは高さ不明の形式・HLS（isHls / .m3u8 URL含む）を残さない
- bitrate が "128000.0" 等でも落ちず、最低音質だけ残る
- 形式リストに dict 以外が混ざっても落ちない
- 緊急モードでは高さ不明しか無くても1本だけ残る
- プレミアム（無制限）は従来通り素通し

実行: python3 test/test_limit_formats_robust.py
"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from routers.videos.watch import _fmt_height, _limit_formats_for_role


def fmt(url, label=None, **kw):
    d = {"url": url, "container": "mp4", "type": "video/mp4"}
    if label:
        d["qualityLabel"] = label
    d.update(kw)
    return d


def main():
    passed = 0

    assert _fmt_height({"qualityLabel": "720p60"}) == 720
    assert _fmt_height({"quality": "hd1080"}) == 1080
    assert _fmt_height({"size": "1280x720"}) == 720
    assert _fmt_height({"quality": "medium"}) == 360
    assert _fmt_height({"qualityLabel": "4K"}) == 0
    assert _fmt_height(None) == 0
    passed += 6

    data = {
        "formatStreams": [
            fmt("u144", "144p"),
            fmt("u360", "360p"),
            fmt("u720", "720p"),
            fmt("u-unknown"),  # 高さ不明
            fmt("u-hls", "144p", isHls=True, container="mp4"),
            fmt("https://example.invalid/x.m3u8", "144p"),
            None,
            "junk",
        ],
        "adaptiveFormats": [
            fmt("v144", "144p"),
            fmt("v1080", "1080p"),
            fmt("v-unknown"),
            {"url": "a-low", "type": "audio/mp4", "bitrate": "48000.0"},
            {"url": "a-high", "type": "audio/mp4", "bitrate": "128000"},
            None,
        ],
    }

    # 一般（144pまで・最低音質のみ）
    out = _limit_formats_for_role(data, "general")
    assert [f["url"] for f in out["formatStreams"]] == ["u144"], out["formatStreams"]
    urls = [f["url"] for f in out["adaptiveFormats"]]
    assert urls == ["v144", "a-low"], urls
    passed += 2

    # VIP（720pまで・音質無制限）
    out = _limit_formats_for_role(data, "vip")
    assert [f["url"] for f in out["formatStreams"]] == ["u144", "u360", "u720"]
    urls = [f["url"] for f in out["adaptiveFormats"]]
    assert urls == ["v144", "a-low", "a-high"], urls
    passed += 2

    # プレミアムは素通し（同一オブジェクト）
    assert _limit_formats_for_role(data, "premium") is data
    passed += 1

    # 緊急モード: 高さ不明しか無くても1本だけ
    em = {"formatStreams": [fmt("x1"), fmt("x2")], "adaptiveFormats": []}
    out = _limit_formats_for_role(em, "premium", emergency=True)
    assert [f["url"] for f in out["formatStreams"]] == ["x1"]
    passed += 1

    # 元データは汚れない
    assert len(data["formatStreams"]) == 8
    passed += 1

    print(f"test_limit_formats_robust: {passed} passed")


if __name__ == "__main__":
    main()
