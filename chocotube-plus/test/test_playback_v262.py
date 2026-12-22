"""v2.62 回帰テスト：ダウンローダー系取得元を5つ追加。

owner要望（2026-12-19）「他にacethinker系統のやつでなんかあったら
たくさん追加しといて」「それに付随する箇所も」。
実測で使えた Cobalt / Prince / DavidCyril / Prexzy / Piped を、
自動チェーン・個別選択欄3か所・経路ラジオ・ホワイトリスト・
個別エンドポイント・autoレースまで全部そろえて追加した。
"""
import ast
import inspect
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

failures = []


def check(name, cond):
    print(("PASS" if cond else "FAIL"), name)
    if not cond:
        failures.append(name)


NEW = ["cobalt", "prince", "davidcyril", "prexzy", "piped"]
watch_py = (ROOT / "routers/videos/watch.py").read_text()
watch_html = (ROOT / "templates/watch.html").read_text()
settings_html = (ROOT / "templates/settings.html").read_text()
controls = (ROOT / "templates/static/js/watch/watch-controls.js").read_text()
components = (ROOT / "templates/static/js/core/components.js").read_text()
modebar = (ROOT / "templates/static/js/watch/watch-modebar.js").read_text()
pbset = (ROOT / "templates/static/js/watch/watch-pbset.js").read_text()
shorts = (ROOT / "templates/static/js/pages/page-shorts.js").read_text()

from routers.videos import watch as w  # noqa: E402

# パーサ単体
out = w._parse_result_download(
    {"result": {"download_url": "https://x/videoplayback?itag=22",
                "quality": "720p", "title": "t"}}, "prince")
check("prince/david パーサ", bool(out) and out["formatStreams"][0]["qualityLabel"] == "720p"
      and out["_source"] == "prince")
check("result無しはNone", w._parse_result_download({}, "prince") is None)

out = w._parse_prexzy(
    {"status": True, "info": {"title": "t"}, "qualities": [
        {"download_url": "https://x/v?itag=137", "format_id": 137,
         "quality": "1080p", "ext": "mp4", "vcodec": "avc1", "fps": 30,
         "tbr": 4000}]},
    {"status": True, "download_url": "https://x/a?itag=140"})
check("prexzy パーサ（映像+音声adaptive）",
      bool(out) and len(out["adaptiveFormats"]) == 2
      and not w._is_degraded_stream(out))
check("prexzy 失敗応答はNone",
      w._parse_prexzy({"status": False}, None) is None)

out = w._parse_piped({"title": "t", "videoStreams": [
    {"url": "https://proxy/v", "quality": "360p", "format": "MPEG_4",
     "videoOnly": False},
    {"url": "https://ody/v.mp4", "quality": "LBRY", "format": "MP4",
     "videoOnly": False},
    {"url": "https://ody/hls", "quality": "LBRY HLS", "format": "HLS",
     "videoOnly": False}], "audioStreams": []})
check("piped パーサ（HLS除外・360p先頭）",
      bool(out) and len(out["formatStreams"]) == 2
      and out["formatStreams"][0]["qualityLabel"] == "360p")

# 自動チェーン順序
src = inspect.getsource(w._fetch_self_innertube_once)
tree = ast.parse(src)
names = None
for node in ast.walk(tree):
    if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "routes" \
            and isinstance(node.value, ast.List):
        names = [elt.elts[0].value for elt in node.value.elts]
        break
check("autoチェーン順序",
      names == ["self", "cobalt", "instance", "freemake", "prince",
                "acethinker", "piped", "typetype", "gas", "vercel",
                "davidcyril"]  # v2.73 自前優先)

# 個別エンドポイント・ホワイトリスト・単一経路
for name in NEW:
    check(f"{name}stream エンドポイント", f"/api/{name}stream/{{video_id}}" in watch_py)
    check(f"{name} fetcher登録", f'"{name}": _fetch_via_{name}' in watch_py)
check("route ホワイトリスト2か所に新経路",
      watch_py.count('"cobalt", "prince", "davidcyril", "prexzy", "piped", "gas"') == 2)
check("単一経路 dispatch", "if route in _NAMED_FETCHERS:" in watch_py)

# UI付随箇所：選択欄3か所＋経路ラジオ
for name in NEW:
    check(f"watch.html 取得元メニュー {name}",
          f'class="pc-stream-src-item" data-src="{name}"' in watch_html)
    check(f"watch.html 再生設定 {name}",
          f'class="pbset-mode-btn" data-src="{name}"' in watch_html)
    check(f"watch.html 経路ラジオ {name}",
          f'name="pbsetSelfRoute" value="{name}"' in watch_html)
    check(f"settings.html {name}", f'<option value="{name}">' in settings_html)
    check(f"modebar ラベル {name}", f"{name}:" in modebar)
    check(f"controls 単一選択 {name} は失敗時autoへ",
          f"src === '{name}'" in controls)
    check(f"controls ラベル {name}", f"invInstance === '{name}'" in controls)
for fn in ("fetchCobaltStream", "fetchPrinceStream", "fetchDavidcyrilStream",
           "fetchPrexzyStream", "fetchPipedStream", "fetchFreemakeStream"):
    check(f"components {fn}", fn in components)
    check(f"autoレース {fn}", fn in controls)
for name, text in (("controls", controls), ("pbset", pbset), ("shorts", shorts)):
    check(f"{name} 経路allowlistに新経路",
          "'cobalt', 'prince', 'davidcyril', 'prexzy', 'piped'" in text)

# バージョン3か所・リンク186件
check("version.json 2.68", json.loads((ROOT / "version.json").read_text())["ver"] == "2.68")
check("pages CURRENT_VERSION 2.68",
      'CURRENT_VERSION = "2.68"' in (ROOT / "routers/pages.py").read_text())
check("core APP_VERSION 2.68", 'APP_VERSION = "2.68"' in (ROOT / "core.py").read_text())
from routers.links_data import DISTRIBUTION_LINKS  # noqa: E402
check("配布リンク186件", len(DISTRIBUTION_LINKS) == 186)
check("about v2.62", "v2.62" in (ROOT / "templates/about.html").read_text())

if failures:
    print("FAILURES:", failures)
    sys.exit(1)
print("ALL PASS")
