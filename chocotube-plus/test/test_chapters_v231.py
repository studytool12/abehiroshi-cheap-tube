"""v2.31 チャプターパック＋説明文時刻シークの配線テスト。"""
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
from routers import links_data

check("version sync", json.loads(read("version.json"))["ver"]
      == core.APP_VERSION == CURRENT_VERSION)
check("readme badge", f"version-{core.APP_VERSION}-blue" in read("README.md"))
check("about changelog", "v2.31 — チャプター強化と説明文の時刻ジャンプ"
      in read("templates/about.html"))
check("links 186", len(links_data.DISTRIBUTION_LINKS) == 186)

info = read("templates/static/js/watch/watch-info.js")
for needle in [
    "function currentChapterIndex", "function prevChapterTarget",
    "function nextChapterTarget", "function chapterListText",
    "function _updateChapterNow", "function _bindChapterTools",
    "_chapters = chapters", "aria-current", "いま: ",
    "chapterPrevBtn", "chapterNextBtn", "chapterCopyBtn",
    "chapterCopyFallback", "navigator.clipboard.writeText",
    "コピーしました", "addEventListener('timeupdate', _updateChapterNow)",
    "addEventListener('seeked', _updateChapterNow)",
    "closest('.desc-ts-link')", "dataset.tsBound",
]:
    check("watch-info " + needle, needle in info)
# 現在チャプターが変わった時だけDOM更新する間引き
check("throttle guard", "if (idx !== _chapterIdx)" in info)
check("nav state guard", "state !== _chapterNavState" in info)
# コメント時刻とは別クラス（干渉しない）
check("comment ts kept", "closest('.comment-ts-link')" in info)

player = read("templates/static/js/watch/watch-player.js")
for needle in [
    "function findDescTimestamps", "function parseYtStartSeconds",
    "function ytWatchHref", "function linkifyDescriptionText",
    "desc-ts-link", "ytWatchHref(href)",
    "createTreeWalker", "NodeFilter.SHOW_TEXT",
    "parent.closest('a, button, script, style')",
    "doc.createElement('button')", "btn.textContent = ts.text",
]:
    check("watch-player " + needle, needle in player)

html = read("templates/watch.html")
for needle in [
    'id="chapterNow"', 'id="chapterPrevBtn"', 'id="chapterNextBtn"',
    'id="chapterCopyBtn"', 'id="chapterCopyMsg"',
    'id="chapterCopyFallback"', "⏮前", "次⏭", "一覧をコピー",
    ".chapter-btn.current", ".desc-ts-link", ".chapter-tool-btn:disabled",
]:
    check("watch.html " + needle, needle in html)

print(f"{passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
