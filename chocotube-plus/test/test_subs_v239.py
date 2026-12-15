"""v2.39 登録・新着まわり強化パックの配線テスト（バージョン固定なし・同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/pages/page-subscriptions.js")
for needle in ["function abeSubsNormalize", "function abeSubsFilterChannels",
               "function abeSubsCountByChannel", "function abeSubsSortChannels",
               "function abeSubsFilterFeed", "abe_subs_sort", "abe_subs_unwatched",
               "subsFilterInput", "subsSortSelect", "subsUnwatchedToggle",
               "subsFilterEmpty", "subsFeedCount", "subs-fresh-badge",
               "subs-watched-badge", "視聴済み", "条件に合う新着動画はありません",
               "getShortsHistory"]:
    check("js " + needle, needle in js)
# 純粋関数セクションは通信なし
section = js.split("登録・新着まわり強化パック")[1].split(";(() => {")[0]
check("pure section no fetch", "fetch(" not in section)
check("pure section no localStorage", "localStorage" not in section)

html = read("templates/subscriptions.html")
for needle in ['id="subsFilterInput"', 'id="subsSortSelect"',
               'value="added">登録順', 'value="name">名前順',
               'value="fresh">新着が多い順', 'id="subsUnwatchedToggle"',
               'aria-pressed="false">未視聴のみ', 'id="subsFilterEmpty"',
               'id="subsFeedCount"', "絞り込みに合うチャンネルはありません"]:
    check("html " + needle, needle in html)

css = read("templates/static/css/default/library.css")
for needle in [".subs-toolbar", ".subs-filter-input", ".subs-sort-select",
               ".subs-toggle-btn.is-on", ".subs-fresh-badge",
               ".subs-watched-badge", ".subs-card--watched"]:
    check("css " + needle, needle in css)

about = read("templates/about.html")
check("about v2.39", "v2.39 — 登録・新着まわり強化パック" in about)
check("about before v2.38", about.index("v2.39") < about.index("v2.38 —"))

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

print(f"test_subs_v239.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
