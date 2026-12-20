"""owner要望（2026-12-20）: オーナーパネル整理・health整理・
TypeType追加（GitHubのYouTube代替プロジェクト群から発見）の回帰テスト。
バージョンは上げない指示のため v2.70 のまま。"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

failures = []


def check(name, cond):
    print(("PASS" if cond else "FAIL"), name)
    if not cond:
        failures.append(name)


def read(rel):
    return (ROOT / rel).read_text()


settings_js = read("templates/static/js/pages/page-settings.js")
check("owner organize function exists", "function organizeOwnerPanel" in settings_js)
check("owner dashboard + accordion", "owner-dash" in settings_js and "owner-group" in settings_js)
check("owner search opens groups", "settingsSearchInput" in settings_js.split("organizeOwnerPanel")[1][:4000])
ios = read("templates/static/css/default/ios.css")
check("owner css present", ".owner-dash-chip" in ios and ".owner-desc-clamp" in ios)

health = read("templates/health.html")
check("health summary cards", 'id="statOk"' in health and 'id="statCooling"' in health)
check("health problem-only toggle", 'id="segProblem"' in health)
check("health rate bars", "className = 'bar'" in health)
check("health endpoints preserved", "/api/health" in health and "/api/health/deep" in health)
check("health dark mode", "prefers-color-scheme: dark" in health)

watch = read("routers/videos/watch.py")
check("typetype fetcher", "async def _fetch_via_typetype" in watch)
check("typetype endpoint", '"/api/typetypestream/{video_id}"' in watch)
check("typetype in chain before self",
      '("typetype", _fetch_via_typetype),\n        ("self"' in watch)
check("typetype dl source label", '"typetype": "TypeType"' in watch)
dl = read("routers/videos/download.py")
check("typetype relay allowlist",
      '"typetype.1356.horse": ("/api/downloader/jobs/",)' in dl)
for rel in ("templates/dl.html", "templates/settings.html", "templates/watch.html"):
    check(f"typetype option in {rel}", "typetype" in read(rel))
for rel in ("templates/static/js/core/components.js",
            "templates/static/js/watch/watch-controls.js",
            "templates/static/js/watch/watch-player.js",
            "templates/static/js/pages/page-dl.js"):
    check(f"typetype wiring in {rel}", "typetype" in read(rel).lower())

from routers.videos import watch as w  # noqa: E402
out = w._single_muxed("https://typetype.1356.horse/api/downloader/jobs/x/artifact",
                      "720p", "typetype", "title")
check("typetype muxed shape",
      out["_source"] == "typetype"
      and out["formatStreams"][0]["qualityLabel"] == "720p")
check("version stays 2.70", '"2.70"' in read("version.json") or "2.70" in read("version.json"))

print("FAILURES:", failures if failures else "none")
sys.exit(1 if failures else 0)
