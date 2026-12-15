"""v2.47 検索強化パックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/search-tools.js")
for needle in ["ABE_SEARCH_SORTS", "ABE_SEARCH_LENGTHS", "ABE_SEARCH_BULK_MAX",
               "ABE_SEARCH_PREFS_KEY", "ABE_SEARCH_SUGGEST_MAX",
               "function abeSearchNormalizeText",
               "function abeSearchNormalizePrefs",
               "function abeSearchLengthBucket",
               "function abeSearchViewCount",
               "function abeSearchPublishedTs",
               "function abeSearchFilter",
               "function abeSearchSort",
               "function abeSearchApply",
               "function abeSearchBulkPlan",
               "function abeSearchLocalSuggestions",
               "function abeSearchNextSuggestIndex",
               "'relevance', 'views', 'newest', 'shortest', 'longest'"]:
    check("tools " + needle, needle in js)
# 純粋関数のみ: 通信・保存・DOMなし
check("pure no fetch", "fetch(" not in js)
check("pure no localStorage", "localStorage" not in js)
check("pure no document", "document." not in js)

base = read("templates/base.html")
check("base loads search-tools before library",
      base.index("search-tools.js") < base.index("core/library.js"))
check("base loads search-tools before header",
      base.index("search-tools.js") < base.index("core/header.js"))
check("base loads search-tools before page-search",
      base.index("search-tools.js") < base.index("page-search.js"))

html = read("templates/search.html")
for needle in ['id="searchViewBar"', 'id="searchLocalSort"',
               'value="relevance"', 'value="views"', 'value="newest"',
               'value="shortest"', 'value="longest"',
               "関連度順（既定）", "再生回数順", "新しい順", "短い順", "長い順",
               'data-search-length="all"', 'data-search-length="short"',
               'data-search-length="medium"', 'data-search-length="long"',
               "4分未満", "4〜20分", "20分以上",
               'id="searchHideWatched"', "視聴済みを除外",
               'id="searchSubsOnly"', "登録チャンネルのみ",
               'id="searchViewCount"', 'id="searchViewNote"',
               "シークレットモード中は視聴済みを除外できません",
               'id="searchBulkQueue"', "上位10件をキューへ",
               'id="searchBulkWatchLater"', "上位10件をあとで見るへ",
               # 既存フィルター・保存した検索は不変
               'id="sortSelect"', 'id="durationSelect"',
               'id="savedSearchBar"', 'id="resultGrid"']:
    check("search.html " + needle, needle in html)

page = read("templates/static/js/pages/page-search.js")
for needle in ["function loadSearchViewPrefs()",
               "function saveSearchViewPrefs()",
               "function syncSearchViewBar()",
               "function renderDisplayedResults()",
               "function bulkAddSearchResults(kind)",
               "function initSearchViewBar()",
               "initSearchViewBar();",
               "abeSearchApply(lastResults,",
               "localStorage.setItem(ABE_SEARCH_PREFS_KEY",
               "localStorage.getItem(ABE_SEARCH_PREFS_KEY",
               "abeSearchBulkPlan(",
               "addToPlayQueue(v)",
               "toggleWatchLater(v)",
               "showCopyToast(msg)",
               "絞り込みを解除",
               "件表示（全",
               "getShortsHistory()",
               "getSubscriptions()"]:
    check("page-search " + needle, needle in page)
# 並び替え・絞り込み・一括操作は再取得しない
view = page.split("/* ===== v2.47 検索強化")[1] \
    .split("function renderRegularResults")[0]
check("view tools no fetch", "fetch(" not in view)
# 既存の検索取得・保存した検索は不変
for needle in ["function doSearch(", "function renderSavedSearches()",
               "buildSelfApiPath", "initHeaderSearch({ onSubmit:"]:
    check("page-search kept " + needle, needle in page)

header = read("templates/static/js/core/header.js")
for needle in ["function localSuggestItems(q, limit)",
               "abeSearchLocalSuggestions(q, {",
               "getSavedSearches()", "getSubscriptions()",
               "secretMode: typeof isSecretMode === 'function' && isSecretMode()",
               "function renderSuggestItems(",
               "function showSuggestions(serverItems, q)",
               "localSuggestItems(q, 4)",
               "保存した検索", "登録チャンネル", "履歴をすべて削除",
               "abeSearchNextSuggestIndex(suggestIndex, items.length,",
               "e.key === 'ArrowDown' || e.key === 'ArrowUp'",
               "e.key === 'Enter' && suggestIndex >= 0",
               "e.key === 'Escape'",
               "suggestOriginal",
               "aria-activedescendant", "aria-expanded",
               "chooseSuggestion(items[suggestIndex].dataset.suggestText)"]:
    check("header " + needle, needle in header)
# サーバー候補の取得経路は不変（通信は増やさない）
for needle in ["fetchGoogleSuggestions", "fetchInvSuggestions",
               "/api/suggestions?q=", "/proxy/main/api/search/suggestions?q="]:
    check("header kept " + needle, needle in header)

css = read("templates/static/css/default/search.css")
check("suggest-kind css", ".suggest-kind" in css)
check("suggest-text css", ".suggest-text" in css)

settings_tools = read("templates/static/js/core/settings-tools.js")
check("storage category key", "abe_search_view_prefs_v1" in settings_tools)

about = read("templates/about.html")
check("about v2.47 search", "v2.47 — 検索強化パック" in about)
check("about before v2.46",
      about.index("検索強化パック") < about.index("v2.46"))

ver = json.loads(read("version.json"))["ver"]
check("version >= 2.47",
      tuple(int(x) for x in ver.split(".")) >= (2, 47))
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))

print(f"test_search_v247.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
