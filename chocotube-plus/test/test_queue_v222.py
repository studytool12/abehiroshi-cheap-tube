"""v2.22 シャッフル/リピート・ミニプレイヤー・時刻付き共有の配線テスト。"""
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

lib = read("templates/static/js/core/library.js")
check("miniPlayer default on", "miniPlayer: true" in lib)
check("playlist prefs defaults",
      "playlistShuffle: false" in lib and "playlistRepeat: 'off'" in lib)

pl = read("templates/static/js/watch/watch-playlist.js")
check("plNextIndex exists", "function plNextIndex" in pl)
check("shuffle/repeat buttons", 'data-pl-mode="shuffle"' in pl
      and 'data-pl-mode="repeat"' in pl)
check("ended uses plNextIndex", "plNextIndex(total, activeIndex" in pl)
check("repeat one replays in place", "player.currentTime = 0" in pl)

mini = read("templates/static/js/watch/watch-miniplayer.js")
check("mini guards fullscreen/pip",
      "fullscreenElement" in mini and "pictureInPictureElement" in mini)
check("mini respects setting", "s.miniPlayer !== false" in mini)
check("mini placeholder", "mini-player-placeholder" in mini)
check("mini toggle wired", "miniPlayerToggle" in mini)

watch = read("templates/watch.html")
check("mini css", ".player-wrap.mini-player" in watch)
check("mini toggle in pbset", 'id="miniPlayerToggle"' in watch)
check("share timestamp item", 'data-action="copy-app-t"' in watch)
check("pl mode css", ".pl-mode-btn" in watch)

base = read("templates/base.html")
check("mini script included", "watch-miniplayer.js" in base)

comp = read("templates/static/js/core/components.js")
check("share handler appUrlT", "info.appUrlT" in comp)

player = read("templates/static/js/watch/watch-player.js")
check("appUrlT built with t", "searchParams.set('t'" in player)

pw = read("templates/static/js/watch/page-watch.js")
check("parseStartTimeParam", "function parseStartTimeParam" in pw)

ctrl = read("templates/static/js/watch/watch-controls.js")
check("t param beats saved position", "_tParam > 0 ? _tParam : getSavedPosition" in ctrl)

about = read("templates/about.html")
check("about changelog v2.22", "v2.22 — シャッフル・リピート" in about)

print(f"test_queue_v222.py: {passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
