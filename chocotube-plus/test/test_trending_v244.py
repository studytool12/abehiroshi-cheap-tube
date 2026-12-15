"""v2.44 トレンド・発見強化パックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/pages/page-trending.js")
for needle in ["ABE_TREND_SORTS", "ABE_TREND_LENGTHS", "ABE_TREND_BULK_MAX",
               "ABE_TREND_PREFS_KEY", "function abeTrendNormalizeText",
               "function abeTrendTokens", "function abeTrendLengthBucket",
               "function abeTrendPublishedTs", "function abeTrendNormalizePrefs",
               "function abeTrendFilter", "function abeTrendSort",
               "function abeTrendApply", "function abeTrendBulkPlan",
               "abeTrendApply(rawData, filterOpts())",
               "localStorage.setItem(ABE_TREND_PREFS_KEY",
               "addToPlayQueue({", "toggleWatchLater({",
               "isWatchLater(video.videoId)", "showCopyToast(msg)",
               "PLAY_QUEUE_MAX", "LIB_WL_MAX",
               "trendSecretNote", "getHistory()", "getSubscriptions()"]:
    check("js " + needle, needle in js)
# 純粋関数セクションは通信・保存・DOMなし
section = js.split("v2.44 トレンド・発見強化（純粋関数）")[1].split("トレンド画面の配線")[0]
check("pure section no fetch", "fetch(" not in section)
check("pure section no localStorage", "localStorage" not in section)
check("pure section no document", "document." not in section)
# シークレットモードでは履歴照合しない
check("secret skips history in filter",
      "!secret && o.hideWatched" in js and "!secret && o.hideSeenChannels" in js)
check("secret disables toggles", "el.disabled = true" in js)
check("secret no history read", "if (!secret && (prefs.hideWatched" in js)
# 絞り込み・並び替えは再取得しない（fetchはloadTrending内のみ）
check("single fetch site", js.count("fetchMain(endpoint)") == 1)
check("render no fetch", "fetch" not in js.split("function render()")[1].split("async function loadTrending")[0])
# 既存の地域・カテゴリ取得は維持
check("region/category kept", "/api/trending/${category}?region=${region}" in js
      and "populateRegionSelect" in js and "initCategoryTabs" in js)

html = read("templates/trending.html")
for needle in ['id="trendToolbar"', 'id="trendFilterInput"', 'id="trendLengthSelect"',
               'id="trendSortSelect"', 'id="trendHideWatched"',
               'id="trendHideSeenChannels"', 'id="trendSubsOnly"',
               'id="trendClearBtn"', 'id="trendCount"', 'id="trendQueueTopBtn"',
               'id="trendWlTopBtn"', 'id="trendSecretNote"',
               "視聴済みを除外", "見たチャンネルを除外", "登録済みチャンネルだけ",
               "おすすめ順", "再生回数順", "新しい順", "短い順",
               "上位10件をキューへ", "上位10件をあとで見るへ",
               'id="regionSelect"', 'id="categoryTabs"', 'id="trendingGrid"']:
    check("trending.html " + needle, needle in html)

css = read("templates/static/css/default/global.css")
for needle in [".trend-toolbar", ".trend-filter-input", ".trend-tool-select",
               ".trend-tool-btn", ".trend-count",
               "html body.has-wallpaper .trend-tool-btn"]:
    check("css " + needle, needle in css)

# カードのあとで見るボタン誤配線の修正
comp = read("templates/static/js/core/components.js")
check("wl btn selector fixed",
      "el.querySelector('.card-wl-btn:not(.card-queue-btn)')" in comp)
check("queue btn selector kept", "el.querySelector('.card-queue-btn')" in comp)

about = read("templates/about.html")
check("about v2.44", "v2.44 — トレンド・発見強化パック" in about)
check("about before v2.43", about.index("v2.44") < about.index("v2.43"))

ver = json.loads(read("version.json"))["ver"]
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))

print(f"test_trending_v244.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
