"""v2.26 文字起こし検索・書き出し／A-Bリピート／字幕サイズの配線テスト。"""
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
      == core.APP_VERSION == CURRENT_VERSION == "2.26")
check("readme badge", "version-2.26-blue" in read("README.md"))
check("about changelog", "v2.26 — 文字起こし検索・書き出しとA-Bリピート"
      in read("templates/about.html"))

watch = read("templates/watch.html")
for needle in [
    'id="transcriptSearchInput"', 'id="transcriptSearchPrev"',
    'id="transcriptSearchNext"', 'id="transcriptCopyBtn"',
    'id="transcriptTxtBtn"', 'id="transcriptSrtBtn"',
    'id="abRepeatBtn"', 'id="abRepeatStatus"', 'id="captionSizeSelect"',
    "caption-size-s", "caption-size-l", "ts-match", "ts-current",
    "<kbd>A</kbd>", "<kbd>B</kbd>",
]:
    check("watch " + needle, needle in watch)

ts = read("templates/static/js/watch/watch-transcript.js")
for needle in [
    "function abeTranscriptSearch", "function abeTranscriptText",
    "function abeTranscriptSrt", "function abeSrtTime",
    "function abeResolveCaptionSize", "_applyTranscriptSearch(false)",
    "_transcriptRenderedLines = abeTranscriptNormalize(lines)",
    "captionSize: abeResolveCaptionSize(sizeSelect.value)",
]:
    check("transcript " + needle, needle in ts)

ab = read("templates/static/js/watch/watch-abrepeat.js")
for needle in [
    "function abeAbNext", "function abeAbLoopTarget",
    "getElementById('abRepeatBtn')", "hqAudio",
]:
    check("abrepeat " + needle, needle in ab)

check("base loads abrepeat",
      "watch-abrepeat.js" in read("templates/base.html"))
check("settings default captionSize",
      "captionSize: 'm'" in read("templates/static/js/core/library.js"))

print(f"test_study_v226.py: {passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
