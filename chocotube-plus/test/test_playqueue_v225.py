"""v2.25 再生キュー・コメント内検索の配線テスト。"""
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
check("readme badge", "version-" in read("README.md"))
check("about changelog", "v2.25 — 再生キューとコメント内検索"
      in read("templates/about.html"))

q = read("templates/static/js/core/play-queue.js")
for name, needle in [
    ("queue key", "abe_play_queue_v1"),
    ("queue add", "function addToPlayQueue"),
    ("queue take", "function takeNextFromPlayQueue"),
    ("queue panel", "function renderPlayQueuePanel"),
    ("queue consume on open", "consumePlayQueueItem(v)"),
]:
    check(name, needle in q)

base = read("templates/base.html")
check("base loads queue before components",
      base.index("play-queue.js") < base.index("components.js"))
check("card queue btn", "card-queue-btn" in read("templates/static/js/core/components.js"))
check("css card queue", ".card-queue-btn" in read("templates/static/css/default/global.css"))

watch = read("templates/watch.html")
check("queue panel el", 'id="queuePanel"' in watch)
check("comment search el", 'id="commentSearchInput"' in watch)

rel = read("templates/static/js/watch/page-watch.js")
check("related next btn", "data-qnext" in rel and "data-qadd" in rel)

ctrl = read("templates/static/js/watch/watch-controls.js")
# キュー優先は自動再生OFF判定より前、ループ判定より後
check("ended queue priority",
      ctrl.index("if (_player.loop) return;")
      < ctrl.index("takeNextFromPlayQueue(videoId)")
      < ctrl.index("if (!_currentSettings.autoplayNext) return;"))

info = read("templates/static/js/watch/watch-info.js")
check("comment matcher", "function commentMatchesQuery" in info)
check("comment filter", "function applyCommentFilter" in info)
check("comment searchText", "dataset.searchText" in info)
check("filter reapplied after load",
      0 < info.index("commentsLoading = false;")
      < info.index("applyCommentFilter(); // v2.25"))

css = read("templates/static/css/default/watch.css")
check("css queue panel", ".queue-panel" in css)
check("css comment search", ".comment-search-input" in css)
check("links_data 186", sum("http" in line for line in
      read("routers/links_data.py").splitlines()) == 186)

print(f"test_playqueue_v225.py: {passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
