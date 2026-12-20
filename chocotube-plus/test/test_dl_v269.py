"""v2.69 ダウンロード・バリエーション回帰テスト。

owner要望（2026-12-20）「david cyrilのダウンロードに限らず、
ダウンロード全般が動画と音声がセットになったダウンロード欄が
表示されない。360pだけでなく、バリエーションを増やす。
サムネイルの取得はいらない。ダウンロードのバリエーションを
増やしつつ、改良を行う。」
"""
import asyncio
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


from routers.videos import watch as w  # noqa: E402
from routers.videos import download as dl  # noqa: E402

# Cobaltファイル名から実際の画質を取る（1080指定で720実物など）
check("filename height 720",
      w._cobalt_filename_height("title (720p, h264).mp4", 1080) == 720)
check("filename height fallback",
      w._cobalt_filename_height("title.mp4", 360) == 360)
entry = w._cobalt_variation_entry("https://x/tunnel/a", "t (480p, h264).mp4", 1080)
check("variation entry label", entry["qualityLabel"] == "480p")
check("variation entry direct", entry["dlDirect"] is True)
audio = w._cobalt_audio_entry("https://x/tunnel/b", 320)
check("audio entry mp3", audio["container"] == "mp3"
      and audio["bitrate"] == "320000" and audio["type"] == "audio/mpeg")

# マージ：adaptiveのみ（統合なし）でもセット欄が埋まる
out = {"formatStreams": [],
       "adaptiveFormats": [{"url": "https://gv/v", "type": "video/mp4",
                            "qualityLabel": "1080p", "container": "mp4"}]}
var = {"formatStreams": [
           w._cobalt_variation_entry("https://x/tunnel/1", "t (1080p, h264).mp4", 1080),
           w._cobalt_variation_entry("https://x/tunnel/2", "t (360p, h264).mp4", 360),
           w._cobalt_variation_entry("https://x/tunnel/3", "t (144p, h264).mp4", 144)],
       "adaptiveFormats": [w._cobalt_audio_entry("https://x/tunnel/4", 320),
                           w._cobalt_audio_entry("https://x/tunnel/5", 128)]}
merged = w._merge_dl_variations(out, var)
labels = [f["qualityLabel"] for f in merged["formatStreams"]]
check("merge combined labels", labels == ["1080p", "360p", "144p"])
check("merge mp3 first", merged["adaptiveFormats"][0]["container"] == "mp3"
      and merged["adaptiveFormats"][1]["container"] == "mp3")

# マージ：既存360p統合は同じ画質のバリエーションと重複させない、
# バリエーションに無い画質（240p）は残す
out2 = {"formatStreams": [
            {"url": "https://gv/360", "qualityLabel": "360p", "container": "mp4"},
            {"url": "https://gv/240", "qualityLabel": "240p", "container": "mp4"}],
        "adaptiveFormats": []}
merged2 = w._merge_dl_variations(out2, var)
labels2 = [f["qualityLabel"] for f in merged2["formatStreams"]]
check("merge dedupe height", labels2 == ["1080p", "360p", "240p", "144p"])
check("merge keeps existing 240",
      any(f["url"] == "https://gv/240" for f in merged2["formatStreams"]))

# レベル制限：一般は144pまで、VIPは720pまで、ownerは全部
limited_general = w._limit_formats_for_role(var, "general")
check("general 144 only",
      [f["qualityLabel"] for f in limited_general["formatStreams"]] == ["144p"])
limited_vip = w._limit_formats_for_role(var, "vip")
check("vip up to 720",
      "1080p" not in [f["qualityLabel"] for f in limited_vip["formatStreams"]])
limited_owner = w._limit_formats_for_role(var, "owner")
check("owner all", len(limited_owner["formatStreams"]) == 3)

# /download のホスト許可：Cobalt tunnel / Prince は通し、他は通さない
check("allow cobalt tunnel",
      dl._host_allowed("https://rue-cobalt.xenon.zone/tunnel/abc"))
check("allow cobalt liubquanti",
      dl._host_allowed("https://api.cobalt.liubquanti.click/tunnel/abc"))
check("allow prince dl",
      dl._host_allowed("https://api.princetechn.com/dl/mp4.php/session=x"))
check("deny cobalt other path",
      not dl._host_allowed("https://rue-cobalt.xenon.zone/admin"))
check("deny unknown host",
      not dl._host_allowed("https://example.com/tunnel/abc"))
check("allow googlevideo kept",
      dl._host_allowed("https://redirector.googlevideo.com/videoplayback?x=1"))

# フロント配線
page_dl = (ROOT / "templates/static/js/pages/page-dl.js").read_text()
check("dl page combined always", "音声+動画セットは取得できませんでした" in page_dl)
check("dl page no thumb section", "dls-thumb-grid" not in page_dl
      and "thumbDefaults" not in page_dl)
check("dl page dlDirect", "fmt.dlDirect" in page_dl)
check("dl page mp3 codec", "return 'MP3'" in page_dl)

player = (ROOT / "templates/static/js/watch/watch-player.js").read_text()
check("watch modal variations fetch", "/api/dl-variations/" in player)
check("watch modal combined always",
      "音声+動画セットは取得できませんでした" in player)
check("watch modal no thumb section", "thumbDefs" not in player
      and "makeSection('サムネイル'" not in player)
check("watch modal mp3 codec", "return 'MP3'" in player)

watch_py = (ROOT / "routers/videos/watch.py").read_text()
check("endpoint dl-variations", '"/api/dl-variations/{video_id}"' in watch_py)
check("dlstream enrich", "_dlstream_finish" in watch_py
      and "_enrich_dlstream_variations" in watch_py)
check("qualities set", "_DL_VAR_QUALITIES = (1080, 720, 480, 360, 240, 144)"
      in watch_py)

# バージョン同期（3か所＋About＋README）
ver = json.loads((ROOT / "version.json").read_text())["ver"]
check("version 2.69+", tuple(int(x) for x in ver.split(".")) >= (2, 69))
check("version sync",
      f'APP_VERSION = "{ver}"' in (ROOT / "core.py").read_text()
      and f'CURRENT_VERSION = "{ver}"' in (ROOT / "routers/pages.py").read_text())
about = (ROOT / "templates/about.html").read_text()
check("about v2.69", "v2.69 — ダウンロードのバリエーション追加" in about)
check("about order", about.index("v2.69 —") < about.index("v2.68 —"))
check("readme badge", f"badge/version-{ver}-blue"
      in (ROOT / "README.md").read_text())

# 配布リンク186件維持
from routers.links_data import DISTRIBUTION_LINKS  # noqa: E402
check("links 186", len(DISTRIBUTION_LINKS) == 186)

print(f"\n{len(failures)} failures")
sys.exit(1 if failures else 0)
