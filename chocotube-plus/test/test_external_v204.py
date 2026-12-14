"""v2.04 チャンネル／キーワードブロッカーの配線テスト。"""
import importlib.util
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        failures.append(name)


def read(p):
    return (ROOT / p).read_text(encoding="utf-8")


ver = json.loads(read("version.json"))["ver"]
check("version sync", f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))

base = read("templates/base.html")
check("blocker loaded before components",
      base.index("core/blocker.js") < base.index("core/components.js"))

comp = read("templates/static/js/core/components.js")
for fn in ("createVideoCard", "createChannelCard", "createShortsCard"):
    check(f"{fn} checks blocker",
          ("AbeBlocker.isBlocked" in comp[comp.index(f"function {fn}"):comp.index(f"function {fn}")+300]))

html = read("templates/settings.html")
for el_id in ("blockerChannelInput", "blockerKeywordInput",
              "blockerChannelAddBtn", "blockerKeywordAddBtn", "blockerList"):
    check(f"settings {el_id}", el_id in html)
check("settings initBlocker", "initBlocker" in read("templates/static/js/pages/page-settings.js"))

bjs = read("templates/static/js/core/blocker.js")
check("blocker local only", "localStorage" in bjs and "fetch(" not in bjs)

spec = importlib.util.spec_from_file_location("ld", ROOT / "routers/links_data.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
check("links 186", len(m.DISTRIBUTION_LINKS) == 186)

if failures:
    print("FAILURES:", failures)
    sys.exit(1)
print("test_external_v204.py: all passed")
