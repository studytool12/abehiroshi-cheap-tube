"""v2.48 チャンネルページ強化パックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/channel-tools.js")
for needle in ["ABE_CHANNEL_SORTS", "ABE_CHANNEL_LENGTHS",
               "ABE_CHANNEL_BULK_MAX", "ABE_CHANNEL_PREFS_KEY",
               "ABE_CHANNEL_NOTES_KEY", "ABE_CHANNEL_NOTE_MAX",
               "function abeChannelNormalizePrefs",
               "function abeChannelFilter",
               "function abeChannelSort",
               "function abeChannelApply",
               "function abeChannelBulkPlan",
               "function abeChannelNotesSanitize",
               "function abeChannelNoteGet",
               "function abeChannelNoteSet",
               "function abeChannelNotesMerge",
               "'newest', 'views', 'shortest', 'longest', 'fetched'"]:
    check("tools " + needle, needle in js)
# 純粋関数のみ: 通信・保存・DOMなし
check("pure no fetch", "fetch(" not in js)
check("pure no localStorage", "localStorage" not in js)
check("pure no document", "document." not in js)

base = read("templates/base.html")
check("base loads channel-tools after search-tools",
      base.index("search-tools.js") < base.index("channel-tools.js"))
check("base loads channel-tools before library",
      base.index("channel-tools.js") < base.index("core/library.js"))
check("base loads channel-tools before page-channel",
      base.index("channel-tools.js") < base.index("page-channel.js"))

html = read("templates/channel.html")
for needle in ['id="chViewBar"', 'id="chViewSearch"', 'id="chLocalSort"',
               'value="newest"', 'value="views"', 'value="shortest"',
               'value="longest"', 'value="fetched"',
               "新着順（既定）", "再生回数順", "短い順", "長い順", "取得順",
               'data-ch-length="all"', 'data-ch-length="short"',
               'data-ch-length="medium"', 'data-ch-length="long"',
               "4分未満", "4〜20分", "20分以上",
               'id="chHideWatched"', "視聴済みを除外",
               'id="chViewCount"', 'id="chViewNote"',
               "シークレットモード中は視聴済みを除外できません",
               'id="chBulkQueue"', "上位10件をキューへ",
               'id="chBulkWatchLater"', "上位10件をあとで見るへ",
               'id="channelBlockBtn"', 'id="channelNote"',
               'id="channelNoteInput"', 'id="channelNoteSave"',
               "このチャンネルのメモ",
               # 既存タブ・取得時並び順・チャンネル内検索は不変
               'id="sortSelect"', 'id="chSearchForm"', 'data-tab="home"',
               'data-tab="playlists"', 'data-tab="community"',
               'id="channelSubBtn"', 'id="loadMoreBtn"']:
    check("channel.html " + needle, needle in html)

page = read("templates/static/js/pages/page-channel.js")
for needle in ["CH_VIDEO_TABS", "chItems", "chDisplayed", "chViewPrefs",
               "loadChViewPrefs", "saveChViewPrefs", "syncChViewBar",
               "renderChItems", "appendChItems", "bulkAddChItems",
               "bindChViewBar", "abeChannelApply", "abeChannelBulkPlan",
               "件表示（全", "絞り込みに合う動画はありません",
               "絞り込みを解除",
               "initChannelBlockBtn", "isChannelBlocked",
               "removeChannelById", "AbeBlocker.addChannel",
               "このチャンネルをブロック", "ブロック中（解除する）",
               "initChannelNote", "getChannelNote", "setChannelNote",
               "シークレットモード中はメモを記録しません",
               "addToPlayQueue", "toggleWatchLater",
               # 既存取得経路は不変（通信は増やさない）
               "/api/channels/${encodeURIComponent(channelId)}/videos",
               "/api/channels/${encodeURIComponent(channelId)}/search",
               "/api/channel-home/${encodeURIComponent(channelId)}"]:
    check("page-channel " + needle, needle in page)

blocker = read("templates/static/js/core/blocker.js")
for needle in ["function isChannelBlocked", "function removeChannelById",
               "isChannelBlocked: isChannelBlocked",
               "removeChannelById: removeChannelById",
               "abe_blocker_v1"]:
    check("blocker " + needle, needle in blocker)

library = read("templates/static/js/core/library.js")
for needle in ["function getChannelNotes", "function getChannelNote",
               "function setChannelNote", "function mergeChannelNotes",
               "channelNotes: getChannelNotes()",
               "summary.channelNotes = mergeChannelNotes(data.channelNotes)"]:
    check("library " + needle, needle in library)
# シークレットモードではメモを記録しない
note_fn = library.split("function setChannelNote")[1].split("function ")[0]
check("setChannelNote secret guard", "isSecretMode()" in note_fn)

subs_page = read("templates/static/js/pages/page-subscriptions.js")
for needle in ["subs-channel-note", "getChannelNotes",
               "abeSubsFilterChannels(subs, _subsQuery, notes)"]:
    check("page-subscriptions " + needle, needle in subs_page)
subs_html = read("templates/subscriptions.html")
check("subs placeholder mentions memo", "チャンネル名・メモ・新着タイトル" in subs_html)

settings_tools = read("templates/static/js/core/settings-tools.js")
for needle in ["abe_channel_view_prefs_v1", "abe_channel_notes_v1",
               "チャンネルのメモ"]:
    check("settings-tools " + needle, needle in settings_tools)

css = read("templates/static/css/default/channel.css")
for needle in [".ch-view-bar", ".channel-note", ".channel-block-btn"]:
    check("channel css " + needle, needle in css)
lib_css = read("templates/static/css/default/library.css")
check("subs note css", ".subs-channel-note" in lib_css)

about = read("templates/about.html")
check("about v2.48 channel", "v2.48 — チャンネルページ強化パック" in about)
check("about before v2.47",
      about.index("チャンネルページ強化パック") < about.index("v2.47"))

ver = json.loads(read("version.json"))["ver"]
check("version >= 2.48",
      tuple(int(x) for x in ver.split(".")) >= (2, 48))
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))

print(f"test_channel_v248.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
