"""v2.06 コメント返信展開（配線・バージョン同期）。"""
import importlib.util, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
ROOT = pathlib.Path(__file__).resolve().parent.parent
failures=[]
def check(name,cond):
    print(("PASS " if cond else "FAIL ")+name)
    if not cond: failures.append(name)
check("version sync", json.loads((ROOT/"version.json").read_text())["ver"]==core.APP_VERSION==CURRENT_VERSION)
spec=importlib.util.spec_from_file_location("ld",ROOT/"routers/links_data.py")
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
check("links 186", len(m.DISTRIBUTION_LINKS)==186)
about=(ROOT/"templates/about.html").read_text()
check("about changelog", "v2.06" in about and "返信" in about)
check("readme badge", "version-"+core.APP_VERSION in (ROOT/"README.md").read_text())
comp=(ROOT/"templates/static/js/core/components.js").read_text()
check("shared helpers", "commentReplyInfo" in comp and "attachCommentExtras" in comp)
if failures: print("FAILURES:",failures); sys.exit(1)
print("test_comments_v206.py: all passed")
