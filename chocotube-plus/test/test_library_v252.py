"""v2.52 ライブラリ仕上げパックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/library-tools.js")
for needle in ["ABE_LIB_VIEW_SORTS", "ABE_LIB_FAV_SORT_KEY",
               "ABE_LIB_WL_SORT_KEY", "ABE_LIB_HIST_VIEW_KEY",
               "ABE_LIB_PINS_KEY", "ABE_LIB_PIN_MAX = 10",
               "ABE_LIB_QUEUE_BULK_MAX = 10",
               "function abeLibNormalizeViewSort",
               "function abeLibNormalizeHistView",
               "function abeLibViewVideos",
               "function abeLibGroupHistoryByChannel",
               "function abeLibFormatTotalDuration",
               "function abeLibTopForQueue",
               "function abeLibNormalizePins",
               "function abeLibTogglePin",
               "function abeLibResolvePins",
               "function abeLibPrunePins",
               "abePlViewVideos(videos, query, m)"]:
    check("tools " + needle, needle in js)
check("pure no fetch", "fetch(" not in js)
check("pure no localStorage", "localStorage" not in js)
check("pure no document", "document." not in js)

base = read("templates/base.html")
check("base loads library-tools after playlist-tools",
      base.index("playlist-tools.js") < base.index("library-tools.js"))
check("base loads library-tools before page-library",
      base.index("library-tools.js") < base.index("page-library.js"))

html = read("templates/library.html")
for needle in ['id="pinnedShelf"', 'id="pinnedGrid"', 'id="pinnedCount"',
               'id="pinnedMsg"', "ピン留め",
               'id="histViewSelect"', 'value="date"', 'value="channel"',
               "日付別", "チャンネル別まとめ",
               'id="histQueueBtn"', "表示中の上位10件をキューに追加",
               'id="histMsg"', 'id="histChannelGroups"',
               'id="favViewTools"', 'id="favSearch"', 'id="favSort"',
               'id="favViewCount"',
               'id="wlViewTools"', 'id="wlSearch"', 'id="wlSort"',
               'id="wlViewCount"',
               'value="added"', 'value="title"', 'value="length"',
               'value="channel"', "追加順", "タイトル順",
               "長さ順（長い順）", "チャンネル順",
               # 既存の器は不変
               'id="libCrossInput"', 'id="histGrid"', 'id="favGrid"',
               'id="wlGrid"', 'id="plGrid"', 'id="clearHistBtn"']:
    check("library.html " + needle, needle in html)

page = read("templates/static/js/pages/page-library.js")
for needle in ["function initLibViewTools()",
               "initLibViewTools();",
               "function renderPinnedShelf()",
               "renderPinnedShelf();",
               "function makePinButton(kind, id)",
               "function toggleLibPin(kind, id)",
               "makePinButton('fav-video', v.videoId)",
               "makePinButton('playlist', pl.id)",
               "abeLibTogglePin(getLibPins(), kind, id, Date.now())",
               "abeLibPrunePins(stored, favorites, playlists)",
               "ピン留めは最大",
               "function currentHistView()",
               "function renderHistoryChannelGroups(hist)",
               "abeLibGroupHistoryByChannel(hist)",
               "abeLibFormatTotalDuration(group.totalSec)",
               "動画一覧を開く",
               "function displayedHistoryItems(hist)",
               "abeLibTopForQueue(",
               "displayedHistoryItems(getHistory()), ABE_LIB_QUEUE_BULK_MAX",
               "addToPlayQueue(v)",
               "件を再生キューに追加しました",
               "abeLibViewVideos(favs, favViewQuery",
               "abeLibViewVideos(list, wlViewQuery",
               "localStorage.setItem(sortKey, abeLibNormalizeViewSort(sort.value))",
               "localStorage.setItem(ABE_LIB_HIST_VIEW_KEY",
               "件表示（全"]:
    check("page-library " + needle, needle in page)
# 新規配線は再取得しない（端末内処理のみ）
tools = page.split("/* ===== v2.52 ライブラリ仕上げ")[1]
check("v2.52 wiring no fetch", "fetch(" not in tools)
hist = page.split("function renderHistoryChannelGroups(hist)")[1] \
    .split("function renderHistory()")[0]
check("channel groups no fetch", "fetch(" not in hist)

css = read("templates/static/css/default/library.css")
for needle in [".lib-pinned-shelf", ".lib-pinned-grid", ".lib-pin-btn",
               ".lib-view-tools", ".lib-view-search",
               ".lib-hist-channels", ".lib-hist-channel-head",
               ".lib-cross-searching .lib-pinned-shelf"]:
    check("library css " + needle, needle in css)

settings_tools = read("templates/static/js/core/settings-tools.js")
for needle in ["abe_lib_fav_sort", "abe_lib_wl_sort",
               "abe_lib_hist_view", "abe_lib_pins_v1"]:
    check("storage category " + needle, needle in settings_tools)

about = read("templates/about.html")
check("about v2.52 library", "v2.52 — ライブラリ仕上げパック" in about)
check("about before v2.51",
      about.index("ライブラリ仕上げパック") < about.index("v2.51"))

ver = json.loads(read("version.json"))["ver"]
check("version >= 2.52",
      tuple(int(x) for x in ver.split(".")) >= (2, 52))
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))
check("readme library feature", "ピン留め（お気に入り・プレイリスト、最大10件）"
      in read("README.md"))

print(f"test_library_v252.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
