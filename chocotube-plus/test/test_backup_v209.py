"""v2.09 完全バックアップ＋OPML／他アプリ登録取り込み。"""
import importlib.util, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []
def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond: failures.append(name)

check("version sync",
      json.loads((ROOT / "version.json").read_text())["ver"]
      == core.APP_VERSION == CURRENT_VERSION)
spec = importlib.util.spec_from_file_location("ld", ROOT / "routers/links_data.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
check("links 186", len(m.DISTRIBUTION_LINKS) == 186)
about = (ROOT / "templates/about.html").read_text()
check("about changelog", "v2.09" in about and "完全バックアップ" in about and "OPML" in about)
check("readme badge", "version-" + core.APP_VERSION in (ROOT / "README.md").read_text())
lib = (ROOT / "templates/static/js/core/library.js").read_text()
for token in ["buildOpmlSubscriptions", "parseOpmlSubscriptions",
              "normalizeImportedSubscriptions", "sanitizeImportedSettings",
              "sanitizeImportedPrefs", "exportOpml", "version: 3"]:
    check("library " + token, token in lib)
html = (ROOT / "templates/settings.html").read_text()
check("settings opml button", 'id="opmlExportBtn"' in html and ".opml" in html)
ps = (ROOT / "templates/static/js/pages/page-settings.js").read_text()
check("settings wiring", "exportOpml()" in ps and "summary.subscriptions" in ps)
if failures:
    print("FAILURES", failures); sys.exit(1)
print("test_backup_v209.py: all passed")
