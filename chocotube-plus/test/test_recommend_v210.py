"""v2.10 ローカル推薦＋透明性＋先読みの配線確認。"""
import importlib.util, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []
def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond: failures.append(name)

check("version sync 2.10",
      json.loads((ROOT / "version.json").read_text())["ver"]
      == core.APP_VERSION == CURRENT_VERSION == "2.10")
spec = importlib.util.spec_from_file_location("ld", ROOT / "routers/links_data.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
check("links 186", len(m.DISTRIBUTION_LINKS) == 186)
about = (ROOT / "templates/about.html").read_text()
check("about changelog", "v2.10" in about and "ローカル並び替え" in about)
check("readme badge", "version-2.10" in (ROOT / "README.md").read_text())
base = (ROOT / "templates/base.html").read_text()
check("base loads recommend after library",
      base.index("core/library.js") < base.index("core/recommend.js"))
lib = (ROOT / "templates/static/js/core/library.js").read_text()
check("settings defaults", "localRecommend: true" in lib and "hoverPrefetch: true" in lib)
watch = (ROOT / "templates/watch.html").read_text()
check("watch toggles", 'id="recToggleWatch"' in watch and 'id="prefetchToggle"' in watch)
check("reason css", ".related-reason" in watch)
pw = (ROOT / "templates/static/js/watch/page-watch.js").read_text()
check("related ranking wired", "abeRankRelated" in pw and "_recReason" in pw)
library = (ROOT / "templates/library.html").read_text()
check("library panel", 'id="recPanel"' in library and "おすすめの材料" in library)
rec = (ROOT / "templates/static/js/core/recommend.js").read_text()
check("no server send of affinity", "/api/recommend" not in rec and "sendBeacon" not in rec)
check("prefetch guards", "saveData" in rec and "hoverPrefetch" in rec)
# Jinja render smoke
from jinja2 import Environment, FileSystemLoader
env = Environment(loader=FileSystemLoader(str(ROOT / "templates")))
for name in ["watch.html", "library.html", "about.html"]:
    try:
        env.get_template(name)
        check("jinja parse " + name, True)
    except Exception as e:
        check("jinja parse " + name + f" ({e})", False)
print("FAILURES", failures)
sys.exit(1 if failures else 0)
