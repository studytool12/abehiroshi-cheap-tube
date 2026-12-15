"""v2.46 プレイリスト強化パックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/playlist-tools.js")
for needle in ["ABE_PL_VIDEO_SORTS", "ABE_PL_VIDEO_SORT_KEY",
               "ABE_PL_IMPORT_MAX",
               "function abePlNormalizeText",
               "function abePlNormalizeVideoSort",
               "function abePlFilterVideos",
               "function abePlSortEntries",
               "function abePlViewVideos",
               "function abePlDedupeVideos",
               "function abePlMergeVideos",
               "function abePlDuplicateName",
               "function abePlBuildText",
               "function abePlBuildM3u",
               "function abePlParseUrlList",
               "function abePlStats",
               "function abePlFormatDuration"]:
    check("tools " + needle, needle in js)
# 純粋関数のみ: 通信・保存・DOMなし
check("pure no fetch", "fetch(" not in js)
check("pure no localStorage", "localStorage" not in js)
check("pure no document", "document." not in js)

base = read("templates/base.html")
check("base loads playlist-tools before library",
      base.index("playlist-tools.js") < base.index("core/library.js"))
check("base loads playlist-tools before page-library",
      base.index("playlist-tools.js") < base.index("page-library.js"))

lib = read("templates/static/js/core/library.js")
for needle in ["function duplicatePlaylist(id)",
               "function mergePlaylists(idA, idB, name)",
               "function importPlaylistFromText(name, text)",
               "function exportPlaylistText(id)",
               "function exportPlaylistM3u(id)",
               "abePlDuplicateName(src.name",
               "abePlMergeVideos(_clonePlaylistVideos(a.videos)",
               "abePlParseUrlList(text)",
               "abePlBuildText(pl.name, pl.videos)",
               "abePlBuildM3u(pl.name, pl.videos)"]:
    check("library " + needle, needle in lib)
# 既存のプレイリスト操作は不変
for needle in ["function createPlaylist(name)",
               "function deletePlaylist(id)",
               "function addVideoToPlaylist(id, video)",
               "function removeVideoFromPlaylist(playlistId, videoId)"]:
    check("library kept " + needle, needle in lib)

html = read("templates/library.html")
for needle in ['id="plDetailSearch"', 'id="plDetailSort"',
               'value="added"', 'value="title"', 'value="length"',
               'value="channel"', "登録順", "タイトル順",
               "長さ順（長い順）", "チャンネル順",
               'id="plDetailViewCount"', 'id="plDetailStats"',
               'id="plDuplicateBtn"', 'id="plMergeBtn"',
               'id="plExportTextBtn"', 'id="plExportM3uBtn"',
               'id="plMergePanel"', 'id="plMergeSelect"',
               'id="plMergeName"', 'id="plMergeOk"',
               "元の2つはそのまま残ります",
               'id="plImportBtn"', 'id="plImportPanel"',
               'id="plImportName"', 'id="plImportText"',
               'id="plImportFile"', 'id="plImportOk"',
               "URL一覧から読み込む",
               'id="plRenameBtn"', 'id="plDeleteBtn"',
               'id="newPlBtn"', 'id="plSortSelect"']:
    check("library.html " + needle, needle in html)

page = read("templates/static/js/pages/page-library.js")
for needle in ["function initPlaylistTools()",
               "initPlaylistTools();",
               "abePlViewVideos(pl.videos, plDetailQuery, currentPlVideoSort())",
               "localStorage.setItem(ABE_PL_VIDEO_SORT_KEY",
               "localStorage.getItem(ABE_PL_VIDEO_SORT_KEY",
               "function renderPlDetailStats(pl)",
               "abePlStats(videos)",
               "合計 ${abePlFormatDuration(st.totalSec)}",
               "平均 ${abePlFormatDuration(st.avgSec)}",
               "チャンネル内訳: ",
               "条件に合う動画はありません",
               "件表示（全${pl.videos.length}本）",
               "duplicatePlaylist(currentPlId)",
               "mergePlaylists(currentPlId, mergeSelect.value",
               "importPlaylistFromText(",
               "abePlParseUrlList(text)",
               "不正な行 ${result.invalid}件を除外",
               "exportPlaylistText(currentPlId)",
               "exportPlaylistM3u(currentPlId)",
               "entries.forEach(({ video: v, index: idx })",
               "index=${idx}"]:
    check("page-library " + needle, needle in page)
# 絞り込み・並び替え表示は再取得しない
detail = page.split("function renderPlaylistDetail(id)")[1] \
    .split("/* ===== v2.46")[0]
check("detail render no fetch", "fetch(" not in detail)
tools = page.split("function initPlaylistTools()")[1] \
    .split("/* ===== NEW PLAYLIST MODAL")[0]
check("playlist tools no fetch", "fetch(" not in tools)

css = read("templates/static/css/default/library.css")
for needle in [".lib-pl-detail-stats", ".lib-pl-detail-tools",
               ".lib-pl-detail-search", ".lib-pl-view-count",
               ".lib-pl-panel", ".lib-pl-panel-textarea"]:
    check("library css " + needle, needle in css)

settings_tools = read("templates/static/js/core/settings-tools.js")
check("storage category key", "abePlVideoSort" in settings_tools)

about = read("templates/about.html")
check("about v2.46 playlist", "v2.46 — プレイリスト強化パック" in about)
check("about before v2.45",
      about.index("プレイリスト強化パック") < about.index("v2.45"))

ver = json.loads(read("version.json"))["ver"]
check("version >= 2.46",
      tuple(int(x) for x in ver.split(".")) >= (2, 46))
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))

print(f"test_playlist_v246.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
