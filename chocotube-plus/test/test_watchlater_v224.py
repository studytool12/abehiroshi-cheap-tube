"""v2.24 あとで見る・続きから見る棚の配線テスト。"""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0


def check(name, cond):
    global passed, failed
    if cond:
        passed += 1
    else:
        failed += 1
        print("FAIL", name)


def read(p):
    return (ROOT / p).read_text(encoding="utf-8")


import core
from routers.pages import CURRENT_VERSION

check("version sync", json.loads(read("version.json"))["ver"]
      == core.APP_VERSION == CURRENT_VERSION)
check("readme badge", f"version-{core.APP_VERSION}-blue" in read("README.md"))
check("about changelog", "v2.24 — 「あとで見る」と「続きから見る」棚"
      in read("templates/about.html"))

lib = read("templates/static/js/core/library.js")
for name, needle in [
    ("wl key", "chocotube_watch_later"),
    ("wl toggle", "function toggleWatchLater"),
    ("wl prune", "function pruneWatchedWatchLater"),
    ("resume list", "function getResumeList"),
    ("sync merge wl", "tomb.watchLater"),
    ("backup wl", "watchLater: getWatchLater()"),
    ("import wl", "Array.isArray(data.watchLater)"),
]:
    check(name, needle in lib)

comp = read("templates/static/js/core/components.js")
check("card wl btn", "card-wl-btn" in comp)
check("card progress", "card-progress" in comp)
check("css wl", ".card-wl-btn" in read("templates/static/css/default/global.css"))
check("css watch wl", ".watch-wl-btn" in read("templates/static/css/default/watch.css"))
check("watch btn", 'id="watchWlBtn"' in read("templates/watch.html"))
check("watch init", "function initWlBtn" in read("templates/static/js/watch/watch-player.js"))
check("watch call", "initWlBtn(videoId, meta)" in read("templates/static/js/watch/watch-info.js"))
check("library tab", 'data-tab="watchlater"' in read("templates/library.html"))
check("resume shelf", 'id="resumeShelf"' in read("templates/library.html"))
page = read("templates/static/js/pages/page-library.js")
check("library renderers", "renderWatchLater" in page and "renderResumeShelf" in page)
check("links_data 186", sum("http" in line for line in
      read("routers/links_data.py").splitlines()) == 186)

print(f"test_watchlater_v224.py: {passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
