"""v2.30 キュー強化・メモ横断検索の配線テスト。"""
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
check("about changelog", "v2.30 — キュー強化とメモ横断検索"
      in read("templates/about.html"))

queue = read("templates/static/js/core/play-queue.js")
for needle in [
    "function movePlayQueueItem", "function shufflePlayQueue",
    "function playQueueTotalSeconds", "function formatQueueTotal",
    "function savePlayQueueAsPlaylist", "data-qup", "data-qdown",
    "queueShuffleBtn", "queueSavePlBtn", "プレイリストに保存",
    "シャッフル", "合計約",
]:
    check("queue " + needle, needle in queue)

lib = read("templates/static/js/core/library.js")
for needle in ["function searchAllVideoNotes", "function countAllVideoNotes"]:
    check("library " + needle, needle in lib)

page = read("templates/static/js/pages/page-library.js")
for needle in [
    "function renderNotesPanel", "renderNotesPanel();",
    "searchAllVideoNotes(input.value)", "countAllVideoNotes()",
    "'&t=' + n.t", "text.textContent = n.text",
]:
    check("page-library " + needle, needle in page)

html = read("templates/library.html")
for needle in [
    'id="notesPanel"', 'id="notesSearchInput"', 'id="notesList"',
    'id="notesCount"', "時刻付きメモ（この端末だけ）",
]:
    check("library.html " + needle, needle in html)

css = read("templates/static/css/default/watch.css")
for needle in [".queue-move-btn", ".queue-panel-actions"]:
    check("css " + needle, needle in css)

print(f"{passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
