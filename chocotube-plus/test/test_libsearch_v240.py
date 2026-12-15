"""v2.40 ライブラリ横断検索パックの配線テスト（バージョン固定なし・同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/pages/page-library.js")
for needle in ["function abeLibNormalize", "function abeLibSearchTerms",
               "function abeLibMatchAll", "function abeLibCrossSearch",
               "function abeLibFormatNoteTime", "ABE_LIB_CROSS_GROUPS",
               "function initCrossSearch", "function runCrossSearch",
               "function collectCrossSearchData", "function renderCrossChips",
               "libCrossInput", "libCrossClear", "libCrossChips",
               "libCrossResults", "libCrossSummary", "libCrossGroups",
               "lib-cross-searching", "getFavoritePlaylists",
               "getFavoriteMixes", "getAllVideoNotes", "openPlaylistDetail",
               "シークレットモード中は視聴履歴・ショート履歴を検索しません"]:
    check("js " + needle, needle in js)
# 純粋関数セクションは通信・保存なし
section = js.split("v2.40 ライブラリ横断検索（純粋関数")[1].split(";(() => {")[0]
check("pure section no fetch", "fetch(" not in section)
check("pure section no localStorage", "localStorage." not in section)
check("pure section secret gate", "secretMode" in section)
# 結果描画は textContent（保存データのHTML注入なし）
ui = js.split("v2.40 ライブラリ横断検索（UI配線")[1].split("SUBSCRIPTIONS: NEW VIDEOS")[0]
check("ui uses textContent", ui.count("textContent") >= 8)
check("ui no innerHTML", "innerHTML" not in ui)
check("ui debounce 150ms", ", 150)" in ui)
check("ui chips read-only saved search",
      "getSavedSearches" in ui and "saveSearch(" not in ui
      and "removeSavedSearch" not in ui and "addSearchHistory" not in ui)
check("init wired", "initCrossSearch();" in js)

html = read("templates/library.html")
for needle in ['id="libCrossInput"', 'id="libCrossClear"', 'id="libCrossChips"',
               'id="libCrossResults"', 'id="libCrossSummary"',
               'id="libCrossGroups"', "ライブラリを横断検索",
               'aria-live="polite"']:
    check("html " + needle, needle in html)
check("cross box above tabs", html.index("libCrossInput") < html.index('class="lib-tabs"'))

css = read("templates/static/css/default/library.css")
for needle in [".lib-cross-input", ".lib-cross-chip", ".lib-cross-group-head",
               ".lib-cross-item", ".lib-cross-searching"]:
    check("css " + needle, needle in css)

about = read("templates/about.html")
check("about v2.40", "v2.40 — ライブラリ横断検索パック" in about)
check("about before v2.39", about.index("v2.40") < about.index("v2.39 —"))

# バージョン3か所＋READMEバッジ同期（固定値ではなく一致を確認）
ver = json.loads(read("version.json"))["ver"]
check("core version sync", f'APP_VERSION = "{ver}"' in read("core.py"))
check("pages version sync", f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge sync", f"version-{ver}-blue" in read("README.md"))
check("root readme badge sync",
      f"version-{ver}-blue" in (ROOT.parent / "README.md").read_text(encoding="utf-8"))

# links_data 186件維持
import importlib.util
spec = importlib.util.spec_from_file_location("ld", ROOT / "routers/links_data.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
check("links_data 186", len(m.DISTRIBUTION_LINKS) == 186)

print(f"test_libsearch_v240.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
