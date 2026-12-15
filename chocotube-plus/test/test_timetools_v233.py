"""v2.33 時間表示・細かい速度・シーク目安・画面保存の配線テスト。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")
import core
from routers.pages import CURRENT_VERSION
from routers import links_data
check("version sync", json.loads(read("version.json"))["ver"] == core.APP_VERSION == CURRENT_VERSION)
check("version >= 2.33", tuple(int(x) for x in core.APP_VERSION.split(".")) >= (2, 33))
check("readme badge", f"version-{core.APP_VERSION}-blue" in read("README.md"))
check("about changelog", "v2.33 — 時間表示・細かい速度・シーク目安・画面保存" in read("templates/about.html"))
check("links 186", len(links_data.DISTRIBUTION_LINKS) == 186)
js = read("templates/static/js/watch/watch-controls.js")
for needle in ["function formatTimeDisplay", "function nearestSpeedStep",
               "function clampFineSpeed", "function seekHoverText",
               "function screenshotFileName", "abe_time_display_mode",
               "nextTimeDisplayMode(timeDisplayMode)", "vcSpeedFine",
               "setSpeed(clampFineSpeed(vcSpeedFine.value), true)",
               "vcSeekTip", "pointermove", "captureScreenshot",
               "case 's': case 'S':", "この配信元ではブラウザの制限で画面保存できません"]:
    check("js " + needle, needle in js)
check("old speed step gone", "SPEEDS.indexOf(currentSpeed)" not in js)
html = read("templates/watch.html")
for needle in ['id="vcTime"', 'id="vcSeekTip"', 'id="vcSpeedFine"',
               'id="vcSpeedFineVal"', 'id="vcShot"', "画面を保存（PNG"]:
    check("html " + needle, needle in html)
css = read("templates/static/css/default/watch.css")
for needle in [".vctrls-seek-tip", ".vctrls-speed-fine", ".vc-shot-msg"]:
    check("css " + needle, needle in css)
print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
