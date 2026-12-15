"""v2.28 保存した検索・視聴統計・検索履歴管理の配線テスト。"""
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
check("about changelog", "v2.28 — 保存した検索と視聴の記録"
      in read("templates/about.html"))

lib = read("templates/static/js/core/library.js")
for needle in [
    "abe_saved_searches_v1", "function saveSearch", "function removeSavedSearch",
    "function isSavedSearch", "function mergeSavedSearches",
    "function savedSearchUrl", "function savedSearchFilterLabel",
    "function computeLibraryStats", "function removeSearchHistoryTerm",
    "savedSearches: getSavedSearches()", "mergeSavedSearches(data.savedSearches)",
    "_SAVED_SEARCH_FILTERS", "SAVED_SEARCH_MAX = 30",
]:
    check("library " + needle, needle in lib)

search_html = read("templates/search.html")
for needle in ['id="savedSearchBar"', 'id="savedSearchChips"',
               'id="saveSearchBtn"', "保存した検索"]:
    check("search.html " + needle, needle in search_html)

page_search = read("templates/static/js/pages/page-search.js")
for needle in ["function renderSavedSearches", "saveSearch(filters.q, filters)",
               "removeSavedSearch(entry)", "a.textContent = entry.q"]:
    check("page-search " + needle, needle in page_search)
# 保存語を innerHTML に流し込まない
check("no innerHTML with saved q", "innerHTML" not in page_search.split(
    "function renderSavedSearches")[1].split("function init")[0])

library_html = read("templates/library.html")
for needle in ['id="statsPanel"', 'id="statsGrid"', 'id="statsTopChannels"',
               'id="statsSavedSearches"', 'id="statsSearchHistory"',
               "視聴の記録"]:
    check("library.html " + needle, needle in library_html)

page_library = read("templates/static/js/pages/page-library.js")
for needle in ["function renderStatsPanel", "computeLibraryStats()",
               "removeSearchHistoryTerm(term)", "clearSearchHistory()",
               "renderStatsPanel();"]:
    check("page-library " + needle, needle in page_library)

print(f"{passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
