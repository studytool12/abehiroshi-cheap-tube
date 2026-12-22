"""v2.60 回帰テスト：Acethinker / Freemake を再生経路に追加。

yt-proxy（新しいチョコチューブ v1.50）の2取得元をこちらにも実装。
- auto チェーンは instance → acethinker → freemake → gas → vercel → self
- route=acethinker / route=freemake の単一指定が使える
- パーサは空応答で None、統合/分離形式を正しく振り分ける
"""
import ast
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = (ROOT / "routers/videos/watch.py").read_text(encoding="utf-8")
sys.path.insert(0, str(ROOT))


def test_auto_order():
    tree = ast.parse(SRC)
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "routes":
            names = [elt.elts[0].value for elt in node.value.elts]
            assert names == ["self", "cobalt", "instance", "freemake", "prince",
                             "acethinker", "piped", "typetype", "gas",
                             "vercel", "davidcyril"], names  # v2.73 自前優先
            return
    raise AssertionError("routes list not found")


def test_single_routes():
    assert 'route == "acethinker"' in SRC
    assert 'route == "freemake"' in SRC


def test_parsers():
    from routers.videos.watch import _parse_acethinker, _parse_freemake
    assert _parse_acethinker({}, "x") is None
    assert _parse_acethinker({"res_data": {"formats": []}}, "x") is None
    out = _parse_acethinker({"res_data": {"title": "t", "duration": 100,
        "formats": [
            {"url": "https://gv.example/v?itag=18", "quality": "360p",
             "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a"},
            {"url": "https://gv.example/v?itag=137", "quality": "1080p",
             "ext": "mp4", "vcodec": "avc1", "acodec": "none"},
            {"url": "https://gv.example/v?itag=140", "quality": "",
             "ext": "m4a", "vcodec": "none", "acodec": "mp4a"},
        ]}}, "x")
    assert len(out["formatStreams"]) == 1 and len(out["adaptiveFormats"]) == 2
    assert _parse_freemake({}, "x") is None
    out = _parse_freemake({"metaInfo": {"title": "t"}, "qualities": [
        {"url": "https://gv.example/v?itag=18",
         "qualityInfo": {"itag": 18, "format": "mp4",
                         "qualityLabel": "360p", "audioBitrate": 96}},
        {"url": "https://gv.example/v?itag=137",
         "qualityInfo": {"itag": 137, "format": "mp4",
                         "qualityLabel": "1080p", "audioBitrate": 0}},
    ]}, "x")
    assert len(out["formatStreams"]) == 1 and len(out["adaptiveFormats"]) == 1


if __name__ == "__main__":
    test_auto_order()
    test_single_routes()
    test_parsers()
    print("PASS")
