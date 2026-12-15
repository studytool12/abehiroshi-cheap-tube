"""v2.50 再生まわり総仕上げパックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/playback-tools.js")
for needle in ["ABE_SLEEP_MINUTES", "ABE_SLEEP_FADE_MS", "ABE_DOUBLE_TAP_SECS",
               "ABE_PLAYBACK_MEMORY_MAX",
               "function abeSleepNormalizeMode", "function abeSleepIsEndMode",
               "function abeSleepRemainingText", "function abeSleepFadeVolume",
               "function abeDoubleTapSeekSeconds", "function abeDoubleTapSide",
               "function abeNormalizeSpeedValue", "function abeNormalizeVolumeValue",
               "function abeSpeedMemoryNormalize", "function abeVolumeMemoryNormalize",
               "function abeSpeedMemoryGet", "function abeVolumeMemoryGet",
               "function abeSpeedMemorySet", "function abeVolumeMemorySet",
               "function abeMuteRestorePlan",
               "function abeChapterAt", "function abeSeekPreviewText"]:
    check("tools " + needle, needle in js)
check("pure no fetch", "fetch(" not in js)
check("pure no localStorage", "localStorage" not in js)
check("pure no document", "document." not in js)
check("no webaudio normalize", "AudioContext" not in js)

base = read("templates/base.html")
check("base loads playback-tools", "core/playback-tools.js" in base)
check("base playback-tools before library",
      base.index("playback-tools.js") < base.index("core/library.js"))
check("base playback-tools before watch-controls",
      base.index("playback-tools.js") < base.index("watch-controls.js"))

library = read("templates/static/js/core/library.js")
for needle in ["channelSpeedMemory: false", "channelVolumeMemory: false",
               "doubleTapSeekSec: 10"]:
    check("library defaults " + needle, needle in library)

settings_html = read("templates/settings.html")
for needle in ['id="channelSpeedMemoryToggle"', 'id="channelVolumeMemoryToggle"',
               'id="doubleTapSeekSelect"', "再生速度を動画・チャンネルごとに覚える",
               "音量・ミュートを動画・チャンネルごとに覚える",
               "ダブルタップのシーク秒数", 'value="5"', 'value="15"', 'value="30"']:
    check("settings.html " + needle, needle in settings_html)

settings_js = read("templates/static/js/pages/page-settings.js")
for needle in ["channelSpeedMemoryToggle", "channelVolumeMemoryToggle",
               "doubleTapSeekSelect", "abeDoubleTapSeekSeconds",
               "channelSpeedMemory:", "channelVolumeMemory:", "doubleTapSeekSec:"]:
    check("page-settings " + needle, needle in settings_js)

watch_html = read("templates/watch.html")
for needle in ['data-min="15"', 'data-min="30"', 'data-min="60"',
               'data-min="end"', "動画終了時", 'id="sleepRemaining"',
               'id="sleepOverlay"', 'id="vcSeekTip"']:
    check("watch.html " + needle, needle in watch_html)

sleep = read("templates/static/js/watch/watch-sleep.js")
for needle in ["abeSleepNormalizeMode", "abeSleepFadeVolume", "ABE_SLEEP_FADE_MS",
               "__abeSleepEndArmed", "_sleepFadeOutThenStop", "_restoreSleepVolume",
               "addEventListener('ended'", "動画終了時（残り "]:
    check("watch-sleep " + needle, needle in sleep)
check("sleep not persisted", "localStorage" not in sleep)

controls = read("templates/static/js/watch/watch-controls.js")
for needle in ["abe_speed_memory_v1", "abe_volume_memory_v1",
               "channelSpeedMemory", "channelVolumeMemory",
               "abeSpeedMemoryGet", "abeVolumeMemoryGet",
               "abeSpeedMemorySet", "abeVolumeMemorySet",
               "abeMuteRestorePlan", "__abeApplyPlaybackMemory",
               "isSecretMode", "abeSeekPreviewText", "showSeekTip",
               "abeDoubleTapSide", "abeDoubleTapSeekSeconds",
               "doubleTapSeekSec", "__abeSleepEndArmed"]:
    check("watch-controls " + needle, needle in controls)
# 既存の速度・音量・全画面は不変
for needle in ["choco_last_speed", "abe_pref_speed", "vcFs.click()",
               "seekHoverText"]:
    check("watch-controls keep " + needle, needle in controls)

info = read("templates/static/js/watch/watch-info.js")
check("watch-info applies memory", "__abeApplyPlaybackMemory" in info)

gesture = read("templates/static/js/watch/watch-gesture.js")
for needle in ["abeDoubleTapSide", "abeDoubleTapSeekSeconds", "_lastTap", "350"]:
    check("watch-gesture " + needle, needle in gesture)

playlist = read("templates/static/js/watch/watch-playlist.js")
check("playlist sleep-end guard", "__abeSleepEndArmed" in playlist)

tools = read("templates/static/js/core/settings-tools.js")
check("storage category speed", "abe_speed_memory_v1" in tools)
check("storage category volume", "abe_volume_memory_v1" in tools)

about = read("templates/about.html")
check("about v2.50 playback", "v2.50 — 再生まわり総仕上げパック" in about)
check("about before v2.49",
      about.index("再生まわり総仕上げパック") < about.index("v2.49 —"))
check("about restart first",
      about.index("として再出発") < about.index("v2.50 —"))

ver = json.loads(read("version.json"))["ver"]
check("version >= 2.50",
      tuple(int(x) for x in ver.split(".")) >= (2, 50))
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))

print(f"test_playback_v250.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
