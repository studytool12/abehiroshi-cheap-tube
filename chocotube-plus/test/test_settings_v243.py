"""v2.43 設定・データ管理強化パックの配線テスト（バージョン固定なし・同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/settings-tools.js")
for needle in ["function abeSettingsNormalize", "function abeSettingsTerms",
               "function abeSettingsMatches", "ABE_STORAGE_CATEGORIES",
               "function abeStorageCategory", "function abeStorageUsage",
               "function abeFormatBytes", "function abeBackupPreview",
               "ABE_BACKUP_ARRAY_FIELDS", "function abeSettingsLogPush",
               "function abeSettingsLogParse", "ABE_SETTINGS_LOG_MAX"]:
    check("js " + needle, needle in js)
# 純粋関数は通信・保存・DOMなし
check("pure no fetch", "fetch(" not in js)
check("pure no localStorage", "localStorage." not in js)
check("pure no document", "document." not in js)

page = read("templates/static/js/pages/page-settings.js")
for needle in ["initSettingsTools", "initSettingsSearch", "initStorageUsage",
               "initSettingsChangeLog", "settingsSearchInput",
               "abeSettingsMatches", "settings-searching",
               "settings-row--filtered", "settingsSearchEmpty",
               "storageUsageList", "abeStorageUsage", "abeFormatBytes",
               "clearHistBtn", "clearFavBtn", "clearPlaylistsBtn",
               "clearSubsBtn", "resetSettingsBtn",
               "abeBackupPreview", "backupPreviewApplyBtn",
               "backupPreviewCancelBtn", "取り込めません",
               "abe_settings_change_log_v1", "abeSettingsLogPush",
               "isSecretMode", "data-panel=\"owner\""]:
    check("page " + needle, needle in page)
# プレビュー確認前に importLibrary を呼ばない（apply内でのみ）
check("import only after preview",
      page.index("abeBackupPreview(await file.text())")
      < page.index("await importLibrary(file)"))
check("import called once", page.count("importLibrary(file)") == 1)
# 変更履歴はパスワード等を記録しない
check("log excludes password", "'password'" in page)

html = read("templates/settings.html")
for needle in ['id="settingsSearchInput"', 'id="settingsSearchClearBtn"',
               'id="settingsSearchCount"', 'id="settingsSearchEmpty"',
               "設定を検索", 'id="backupPreview"', 'id="backupPreviewText"',
               'id="backupPreviewApplyBtn"', 'id="backupPreviewCancelBtn"',
               'id="storageUsageList"', 'id="storageUsageRefreshBtn"',
               "端末データの使用量", 'id="settingsChangeLogList"',
               'id="settingsChangeLogClearBtn"', "設定の変更履歴",
               "シークレットモード中は記録しません"]:
    check("html " + needle, needle in html)
# 既存導線は維持
for needle in ['id="backupExportBtn"', 'id="backupImportBtn"',
               'id="opmlExportBtn"', 'id="resetSettingsBtn"',
               'id="clearHistBtn"', 'id="secretModeToggle"']:
    check("html keep " + needle, needle in html)

base = read("templates/base.html")
check("base loads settings-tools", "/static/js/core/settings-tools.js" in base)
check("tools before page-settings",
      base.index("core/settings-tools.js") < base.index("pages/page-settings.js"))

css = read("templates/static/css/default/settings.css")
for needle in [".settings-search-input", ".settings-search-empty",
               ".settings-searching .settings-tab-panel",
               ".settings-row--filtered", ".backup-preview",
               ".storage-usage-bar", ".settings-changelog-row"]:
    check("css " + needle, needle in css)

about = read("templates/about.html")
check("about v2.43", "v2.43 — 設定・データ管理強化パック" in about)
check("about before v2.42", about.index("v2.43") < about.index("v2.42"))

# バージョン3か所一致＋READMEバッジ
ver = json.loads(read("version.json"))["ver"]
check("core version sync", f'APP_VERSION = "{ver}"' in read("core.py"))
check("pages version sync", f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge sync", f"version-{ver}-blue" in read("README.md"))

print(f"test_settings_v243.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
