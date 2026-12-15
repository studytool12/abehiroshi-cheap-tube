"""v2.37 ライブラリ書き出し・整理パックの配線テスト（バージョン固定なし・同期確認）。"""
import importlib.util, json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

# ── core/library.js: 純粋関数＋書き出し＋整理 ──
js = read("templates/static/js/core/library.js")
for needle in ["function buildHistoryCsv", "function buildVideoListText",
               "function buildPlaylistsText", "function exportHistoryCsv",
               "function exportSavedListsText", "function dedupeLibrary",
               "function pruneOldHistory", "function _csvCell",
               "見た日時", "長さ(秒)",
               "https://www.youtube.com/watch?v=",
               "abehiroshi-cheap-history-", "abehiroshi-cheap-saved-lists-",
               "text/csv;charset=utf-8", "text/plain;charset=utf-8",
               "_libTombstone(name, item.videoId)",
               "tomb.history", "tomb.shorts"]:
    check("library js " + needle, needle in js)
check("csv BOM", "\\uFEFF" in js)
check("csv CRLF", "join('\\r\\n')" in js)
# 新規セクションは端末内処理のみ（fetchなし）
section = js.split("書き出し・整理パック")[1].split("function exportLibrary")[0]
check("export section no fetch", "fetch(" not in section)
# dedupe は墓標を付けない（セクション内の _libTombstone は prune のみ）
check("only prune tombstones", section.count("_libTombstone(") == 1)

# ── library.html: ボタン ──
lhtml = read("templates/library.html")
for btn_id, label in [("exportHistoryCsvBtn", "履歴をCSVで書き出す"),
                      ("exportSavedListsBtn", "保存一覧をテキストで書き出す"),
                      ("dedupeLibraryBtn", "重複を整理"),
                      ("pruneOldHistoryBtn", "90日より古い履歴を削除")]:
    check("button " + btn_id,
          f'class="lib-action-btn" id="{btn_id}" type="button">{label}</button>' in lhtml)

# ── page-library.js: 配線・confirm・結果表示・再描画 ──
page = read("templates/static/js/pages/page-library.js")
for needle in ["exportHistoryCsvBtn", "exportSavedListsBtn",
               "dedupeLibraryBtn", "pruneOldHistoryBtn",
               "exportHistoryCsv()", "exportSavedListsText()",
               "dedupeLibrary()", "pruneOldHistory(90)",
               "renderAllLibrary()",
               "視聴履歴が空のため、書き出すものがありません",
               "書き出すものがありません",
               "重複はありませんでした",
               "90日より古い履歴はありませんでした"]:
    check("page js " + needle, needle in page)
check("dedupe confirm", page.count("confirm('履歴・お気に入り") == 1)
check("prune confirm", page.count("confirm('90日より古い視聴履歴") == 1)

# ── バージョン同期（3か所＋READMEバッジ） ──
ver = json.loads(read("version.json"))["ver"]
check("version sync core", f'APP_VERSION = "{ver}"' in read("core.py"))
check("version sync pages", f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"version-{ver}" in read("README.md"))
root_readme = ROOT.parent / "README.md"
check("root readme badge",
      root_readme.exists() and f"version-{ver}" in root_readme.read_text(encoding="utf-8"))

# ── links_data 186件 ──
spec = importlib.util.spec_from_file_location("ld", ROOT / "routers/links_data.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
check("links 186", len(m.DISTRIBUTION_LINKS) == 186)

# ── Jinja 実描画 ──
from jinja2 import Environment, FileSystemLoader
env = Environment(loader=FileSystemLoader(str(ROOT / "templates")))
rendered = {}
for name in ["library.html", "about.html"]:
    try:
        rendered[name] = env.get_template(name).render(
            static_ver="test", current_version=ver)
        check("jinja render " + name, len(rendered[name]) > 0)
    except Exception as e:
        check(f"jinja render {name} ({e})", False)
for btn_id in ["exportHistoryCsvBtn", "exportSavedListsBtn",
               "dedupeLibraryBtn", "pruneOldHistoryBtn"]:
    check("rendered library " + btn_id, btn_id in rendered.get("library.html", ""))
check("about changelog v2.37", "v2.37 — ライブラリ書き出し・整理パック"
      in rendered.get("about.html", ""))

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
