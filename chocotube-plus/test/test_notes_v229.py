"""v2.29 時刻付きメモ・集中モードの配線テスト。"""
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
check("readme badge", "version-" + core.APP_VERSION + "-blue" in read("README.md"))
check("about changelog", "v2.29 — 時刻付きメモと集中モード"
      in read("templates/about.html"))

lib = read("templates/static/js/core/library.js")
for needle in [
    "abe_video_notes_v1", "function normalizeVideoNote",
    "function getVideoNotes", "function addVideoNote",
    "function removeVideoNote", "function mergeVideoNotes",
    "videoNotes: getAllVideoNotes()",
    "summary.videoNotes = mergeVideoNotes(data.videoNotes)",
    "VIDEO_NOTES_PER_VIDEO_MAX = 200", "VIDEO_NOTE_TEXT_MAX = 500",
]:
    check("library " + needle, needle in lib)

notes_js = read("templates/static/js/watch/watch-notes.js")
for needle in [
    "function abeNoteFmtTime", "function abeNotesToText",
    "addVideoNote(videoKey", "removeVideoNote(videoKey",
    "noteMarkers", "abe_focus_mode_v1", "focus-mode",
    "text.textContent = n.text",
]:
    check("watch-notes " + needle, needle in notes_js)
check("no innerHTML in notes", "innerHTML" not in notes_js)

watch = read("templates/watch.html")
for needle in [
    'id="notesSection"', 'id="noteInput"', 'id="noteAddBtn"',
    'id="notesList"', 'id="notesCopyBtn"', 'id="notesTxtBtn"',
    'id="focusModeToggle"', "集中モード", "時刻付きメモ",
    "body.page-watch.focus-mode .related-list",
    "body.page-watch.focus-mode .comments-section",
    "<kbd>N</kbd>",
]:
    check("watch.html " + needle, needle in watch)
# 集中モードで再生設定トリガー（watch-right 全体）は隠さない
check("focus keeps settings trigger",
      "focus-mode .watch-right" not in watch)

check("base loads watch-notes",
      "watch/watch-notes.js" in read("templates/base.html"))

print(f"{passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
