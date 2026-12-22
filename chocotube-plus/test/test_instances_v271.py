"""v2.71 回帰テスト：外部インスタンス5件固定＋Orange Pi経路。"""
import asyncio
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import core
from routers.pages import CURRENT_VERSION
from routers.videos import watch as w

fails = []


def check(name, cond):
    print(("ok  " if cond else "FAIL"), name)
    if not cond:
        fails.append(name)


check("version sync 2.71",
      json.loads((ROOT / "version.json").read_text())["ver"]
      == core.APP_VERSION == CURRENT_VERSION == "2.71")
check("about changelog", "v2.71" in (ROOT / "templates/about.html").read_text())
check("readme badge", "version-2.71" in (ROOT / "README.md").read_text())
import routers.links_data as ld
check("links_data 186", len(ld.DISTRIBUTION_LINKS) == 186)

# 固定5件・レジストリ廃止
check("fixed 5 instances", len(core.FIXED_INSTANCES) == 5)
check("no registry fetch", not hasattr(core, "_fetch_registry_instances"))
check("deleted candidates gone",
      not any(x in b for b in core.FIXED_INSTANCES
              for x in ("y.com.sb", "darkness", "ritoge", "nerdvpn")))
check("fetch list is fixed",
      asyncio.run(core._fetch_invidious_list()) == core.FIXED_INSTANCES)

# カテゴリ別順序
check("search order",
      core._instances_for_category([], "search") == core.FIXED_INSTANCES)
check("video excludes search-only",
      core._instances_for_category([], "video")
      == ["https://yt.chocolatemoo53.com", "https://inv.nadeko.net",
          "https://invidious.tiekoetter.com"])
check("registry junk ignored",
      "https://registry.example" not in
      core._instances_for_category(["https://registry.example"], "search"))

# Orange Pi経路: directのみ・_source=orangepi
async def fake_direct(video_id, cache_key, deadline=None):
    return {"formatStreams": [{"url": "https://example.com/v.mp4"}],
            "adaptiveFormats": [], "_source": "innertube-self"}


orig_direct = w._fetch_via_direct
w._fetch_via_direct = fake_direct
try:
    out = asyncio.run(w._fetch_self_innertube_once(
        "abcdefghijk", route="orangepi"))
    check("orangepi route uses direct", bool(out) and out["_source"] == "orangepi")
finally:
    w._fetch_via_direct = orig_direct

# UI選択肢
watch_html = (ROOT / "templates/watch.html").read_text()
check("orangepi radio", 'value="orangepi"' in watch_html
      and "Orange Pi（自宅）" in watch_html)
for js in ("templates/static/js/watch/watch-controls.js",
           "templates/static/js/watch/watch-pbset.js",
           "templates/static/js/pages/page-shorts.js"):
    check(f"orangepi allowed in {js}",
          "'orangepi'" in (ROOT / js).read_text())

print("FAILURES:", fails if fails else "none")
sys.exit(1 if fails else 0)
