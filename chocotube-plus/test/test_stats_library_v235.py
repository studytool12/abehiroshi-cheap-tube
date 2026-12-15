"""v2.35 再生統計オーバーレイ＋ライブラリ整理の配線テスト（バージョン固定なし）。"""
import os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

# ── 再生統計オーバーレイ ──
js = read("templates/static/js/watch/watch-stats.js")
for needle in ["function abeStatsBufferedAhead", "function abeStatsBuildLines",
               "function abeStatsStateLabel", "abe_stats_overlay",
               "getVideoPlaybackQuality", "navigator.connection",
               "hqAudio", "setInterval(render, 500)", "clearInterval",
               "pagehide", "clipboard", "コピーできませんでした",
               "textContent = lastText"]:
    check("stats js " + needle, needle in js)
check("stats js no innerHTML", "innerHTML" not in js)
check("stats js no fetch", "fetch(" not in js)

html = read("templates/watch.html")
for needle in ['id="statsOverlay" hidden', 'id="statsOverlayText"',
               'id="statsOverlayCopy"', 'id="statsOverlayMsg"',
               'id="statsOverlayToggle" aria-checked="false"',
               "再生統計を表示", ".stats-overlay {", "pointer-events: none",
               ".stats-overlay-copy"]:
    check("watch html " + needle, needle in html)
# 既定OFF: トグルは unchecked、オーバーレイは hidden で始まる
check("stats default off toggle",
      'id="statsOverlayToggle" aria-checked="false" data-state="unchecked"' in html)
check("stats default off overlay", 'class="stats-overlay" id="statsOverlay" hidden' in html)

base = read("templates/base.html")
check("base loads watch-stats",
      '/static/js/watch/watch-stats.js?v={{ static_ver }}' in base)

# ── ライブラリ整理 ──
lib = read("templates/static/js/pages/page-library.js")
for needle in ["function abeLibSortPlaylists", "function abeLibNormalizePlSort",
               "function abeLibHistoryGroup", "function abeLibGroupHistory",
               "abe_lib_pl_sort", "plSortSelect", "lib-hist-group-head",
               "libGroupHead", "initPlaylistSort",
               "abeLibSortPlaylists(getPlaylists(), currentPlSort())",
               "abeLibGroupHistory(hist, Date.now())"]:
    check("lib js " + needle, needle in lib)
check("lib head textContent", "head.textContent = group.label" in lib)

lhtml = read("templates/library.html")
for needle in ['id="plSortSelect"', '<option value="updated" selected>更新順</option>',
               '<option value="name">名前順</option>',
               '<option value="count">件数順</option>']:
    check("library html " + needle, needle in lhtml)

css = read("templates/static/css/default/library.css")
for needle in [".lib-hist-group-head", ".lib-pl-sort-select", "grid-column: 1 / -1"]:
    check("library css " + needle, needle in css)

# ── Jinja 実描画 ──
from jinja2 import Environment, FileSystemLoader
env = Environment(loader=FileSystemLoader(str(ROOT / "templates")))
rendered = {}
for name in ["watch.html", "library.html", "about.html"]:
    try:
        rendered[name] = env.get_template(name).render(static_ver="test")
        check("jinja render " + name, len(rendered[name]) > 0)
    except Exception as e:
        check(f"jinja render {name} ({e})", False)
check("rendered watch has overlay", "statsOverlay" in rendered.get("watch.html", ""))
check("rendered watch loads stats js", "watch-stats.js?v=test" in rendered.get("watch.html", ""))
check("rendered library has sort", "plSortSelect" in rendered.get("library.html", ""))

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
