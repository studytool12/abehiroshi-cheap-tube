"""v2.51 ダウンロード・オフライン整理パックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/dl-tools.js")
for needle in ["ABE_DL_PRESET_MAX", "ABE_DL_PRUNE_DAYS",
               "function abeDlKindOf", "function abeDlFilterHistory",
               "function abeDlQualities", "function abeDlExportText",
               "function abeDlExportCsv", "function abeDlPruneOld",
               "function abeDlPresetNormalize", "function abeDlPresetUpsert",
               "function abeDlPresetMatchIndex", "function abeDlEstimateBytes",
               "function abeDlFormatBytes", "function abeDlSizeText",
               "function abeDlRemainingNote"]:
    check("tools " + needle, needle in js)
check("pure no fetch", "fetch(" not in js)
check("pure no localStorage", "localStorage" not in js)
check("pure no document", "document." not in js)

base = read("templates/base.html")
check("base loads dl-tools", "core/dl-tools.js" in base)
check("base dl-tools before page-dl",
      base.index("dl-tools.js") < base.index("pages/page-dl.js"))

dl_html = read("templates/dl.html")
for needle in ['id="dlHistSearch"', 'id="dlHistKind"', 'id="dlHistQuality"',
               'id="dlHistSort"', 'id="dlHistCount"', 'id="dlHistNoMatch"',
               'id="dlHistExportTxtBtn"', 'id="dlHistExportCsvBtn"',
               'id="dlHistPruneBtn"', '90日より古い履歴を整理',
               'id="dlPresetName"', 'id="dlPresetKind"', 'id="dlPresetQuality"',
               'id="dlPresetSaveBtn"', 'id="dlPresetList"', 'よく使う設定',
               'value="title"', 'value="kind"', '新しい順']:
    check("dl.html " + needle, needle in dl_html)

page = read("templates/static/js/pages/page-dl.js")
for needle in ["dlHistView", "abeDlFilterHistory", "abeDlExportText",
               "abeDlExportCsv", "abeDlPruneOld", "confirm(",
               "abe_dl_presets_v1", "abeDlPresetUpsert", "abeDlPresetMatchIndex",
               "applyDlPreset", "initDlPresets", "abeDlSizeText",
               "abeDlRemainingNote", "dataset.dlKind", "dataset.dlQuality",
               "kind: row", "quality: row"]:
    check("page-dl " + needle, needle in page)
# 既存の回数バナー・履歴記録は壊さない
check("limit banner kept", "今日のダウンロード：あと" in page)
check("history key kept", "chocotube_dl_history" in page)

css = read("templates/static/css/default/library.css")
for needle in [".dl-history-tools", ".dl-preset-chip", ".dl-preset-hit"]:
    check("css " + needle, needle in css)

about = read("templates/about.html")
check("about v2.51 dl", "v2.51 — ダウンロード・オフライン整理パック" in about)
check("about before v2.50",
      about.index("ダウンロード・オフライン整理パック") < about.index("v2.50 —"))
check("about restart first",
      about.index("として再出発") < about.index("v2.51 —"))

ver = json.loads(read("version.json"))["ver"]
check("version >= 2.51",
      tuple(int(x) for x in ver.split(".")) >= (2, 51))
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))

print(f"test_dl_v251.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
