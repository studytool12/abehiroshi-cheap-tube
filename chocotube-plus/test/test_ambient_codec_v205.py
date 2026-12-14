"""v2.05 アンビエントライト＋コーデック適応選択（配線・バージョン同期）。"""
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

ambient = (ROOT / "templates/static/js/watch/watch-ambient.js").read_text()
check("ambient default off guard", "abeAmbientAllowed" in ambient)
check("ambient no network", "fetch(" not in ambient and "XMLHttpRequest" not in ambient)
watch = (ROOT / "templates/watch.html").read_text()
check("settings UI wired", 'id="ambientToggle"' in watch and 'id="codecPrefSelect"' in watch)
about = (ROOT / "templates/about.html").read_text()
check("about changelog", "v2.05" in about and "アンビエントライト" in about)

if failures:
    print("FAILURES:", failures); sys.exit(1)
print("test_ambient_codec_v205.py: all passed")
