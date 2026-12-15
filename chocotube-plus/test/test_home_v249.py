"""v2.49 ホーム・発見棚強化パックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/home-tools.js")
for needle in ["ABE_HOME_SHELVES", "'recentFresh', 'watchLater', 'savedSearches'",
               "ABE_HOME_SHELF_VIDEO_LIMIT", "ABE_HOME_RECENT_CHANNELS",
               "ABE_HOME_FRESH_PER_CHANNEL",
               "function abeHomeNormalizeText",
               "function abeHomeShelfPrefs",
               "function abeHomeVisibleShelves",
               "function abeHomeMoveShelf",
               "function abeHomeRecentChannels",
               "function abeHomeFreshShelf",
               "function abeHomeWatchLaterShelf",
               "function abeHomeSavedSearchShelf"]:
    check("tools " + needle, needle in js)
# 純粋関数のみ: 通信・保存・DOMなし
check("pure no fetch", "fetch(" not in js)
check("pure no localStorage", "localStorage" not in js)
check("pure no document", "document." not in js)

search_tools = read("templates/static/js/core/search-tools.js")
check("merge fn", "function abeSearchMergeSuggestions" in search_tools)
check("merge pure", "fetch(" not in search_tools
      and "localStorage" not in search_tools)

base = read("templates/base.html")
check("base loads home-tools", "core/home-tools.js" in base)
check("base home-tools before library",
      base.index("home-tools.js") < base.index("core/library.js"))
check("base home-tools before page-home",
      base.index("home-tools.js") < base.index("page-home.js"))

html = read("templates/index.html")
for needle in ['id="homeShelves"', 'class="home-shelves" id="homeShelves" hidden',
               ".home-shelf-grid", ".home-shelf-chip", ".home-shelf-move",
               # 既存ホーム（検索専用・6カード・VIP欄）は不変
               'id="heroSearchForm"', 'id="heroSuggestions"',
               'id="vipUrlBox"', 'id="vipLockedBox"',
               'href="/library"', 'href="/dl"', 'href="/tool"',
               'href="/chat"', 'href="/browse"', 'href="/settings"']:
    check("index.html " + needle, needle in html)
check("six shortcut cards", html.count('class="shortcut-card') == 6)

page = read("templates/static/js/pages/page-home.js")
for needle in ["function localSuggestItems(q, limit)",
               "abeSearchLocalSuggestions(q, {",
               "getSearchHistory()", "getSavedSearches()", "getSubscriptions()",
               "abeSearchMergeSuggestions(local, server, 8)",
               "function showQuickActions()",
               "最近の検索・保存した検索・登録チャンネル",
               "履歴をすべて削除",
               "abeSearchNextSuggestIndex(",
               "aria-activedescendant", "aria-expanded",
               "function renderShelves()",
               "abeHomeVisibleShelves(prefs, secret)",
               "abeHomeFreshShelf(readFeedCacheItems(), history,",
               "abeHomeWatchLaterShelf(list, readPositions(),",
               "abeHomeSavedSearchShelf(saved)",
               "abeHomeMoveShelf(cur.order, id, dir,",
               "homeShelfOrder: order",
               "chocotube_subs_feed", "chocotube_subs_fresh",
               "chocotube_positions",
               "savedSearchUrl(entry)", "savedSearchFilterLabel(entry)",
               "createVideoCard(v)", "renderShelves();",
               # 既存の取得経路・VIP欄は不変
               "/api/search/suggestions?q=", "/api/suggestions?q=",
               "/api/vip/status", "/api/vip/open-url?url="]:
    check("page-home " + needle, needle in page)
# 棚描画で新規通信をしない（fetch は候補とVIP判定の既存分だけ）
check("page-home fetch count", page.count("fetch(") == 3
      and page.count("fetchMain(") == 1)

header = read("templates/static/js/core/header.js")
check("header uses merge", "abeSearchMergeSuggestions(local, server, 8)" in header)

library = read("templates/static/js/core/library.js")
for needle in ["homeShelves: { recentFresh: false, watchLater: false, savedSearches: false }",
               "homeShelfOrder: ['recentFresh', 'watchLater', 'savedSearches']"]:
    check("library defaults " + needle, needle in library)

settings_html = read("templates/settings.html")
for needle in ['id="homeShelfRecentFreshToggle"',
               'id="homeShelfWatchLaterToggle"',
               'id="homeShelfSavedSearchesToggle"',
               "ホーム棚：最近見たチャンネルの新着",
               "ホーム棚：あとで見るの続き",
               "ホーム棚：保存した検索",
               "既定はオフ"]:
    check("settings.html " + needle, needle in settings_html)

settings_js = read("templates/static/js/pages/page-settings.js")
for needle in ["homeShelfToggles", "homeShelfRecentFreshToggle",
               "homeShelfWatchLaterToggle", "homeShelfSavedSearchesToggle",
               "function persistHomeShelves()",
               "abeHomeShelfPrefs(settings)",
               "addEventListener('change', persistHomeShelves)"]:
    check("page-settings " + needle, needle in settings_js)

about = read("templates/about.html")
check("about v2.49 home", "v2.49 — ホーム・発見棚強化パック" in about)
check("about before v2.48",
      about.index("ホーム・発見棚強化パック") < about.index("v2.48 — チャンネル"))
# 移転先の再出発エントリ（条件付き）は v2.49 より前を維持
check("about restart first",
      about.index("として再出発") < about.index("v2.49 —"))

ver = json.loads(read("version.json"))["ver"]
check("version >= 2.49",
      tuple(int(x) for x in ver.split(".")) >= (2, 49))
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))

print(f"test_home_v249.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
