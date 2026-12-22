"""v2.16 検索／動画の経路分離（検索専用・動画専用インスタンス）。"""
import asyncio, json, pathlib, sys
ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import core
from routers.pages import CURRENT_VERSION

fails = []
def check(name, cond):
    print(("ok  " if cond else "FAIL"), name)
    if not cond: fails.append(name)

check("version sync", json.loads((ROOT/"version.json").read_text())["ver"]==core.APP_VERSION==CURRENT_VERSION)
about=(ROOT/"templates/about.html").read_text()
check("about changelog", "v2.16" in about and "経路分離" in about)
check("readme badge", f"version-{core.APP_VERSION}" in (ROOT/"README.md").read_text())
import routers.links_data as ld
check("links_data 186", len(ld.DISTRIBUTION_LINKS) == 186)

M = core.SEARCH_ONLY_INSTANCES[0]
D = core.VIDEO_ONLY_INSTANCES[0]
base = list(core.FALLBACK_INSTANCES)

# v2.71: 固定5件のみ。検索系・その他は実測速度順の5件、
# 動画は検索専用（動画500）を外した3件。入力一覧は使わない。
for cat in ["search", "search_suggestions", "trending", "trending_music",
            "popular", "hashtag", "channel_search",
            "comments", "channel", "channel_videos", "playlist", "captions"]:
    out = core._instances_for_category(base + [D], cat)
    check(f"{cat}: fixed 5", out == list(core.FIXED_INSTANCES))

out = core._instances_for_category(base + [M], "video")
check("video: main + reserves",
      out == list(core.FALLBACK_INSTANCES) + list(core.VIDEO_ONLY_INSTANCES))
check("video: search-only excluded", M not in out)
check("dedup", core._instances_for_category([M] + base + [M], "search")
      == list(core.FIXED_INSTANCES))

# get_instances / get_video_back_instances が分離を通る
async def fake_list():
    return base + [M, D, "https://registry.example"]
core._fetch_invidious_list = fake_list
s = asyncio.run(core.get_instances("search"))
v = asyncio.run(core.get_video_back_instances())
check("get_instances search", s == list(core.FIXED_INSTANCES))
check("get_video_back", D in v and M not in v)

# proxy_parallel: レジストリ取得失敗時のフォールバックにも分離が効く
async def boom(category):
    raise RuntimeError("registry down")
core.get_instances = boom
seen = []
async def fake_try(base_url, path):
    seen.append(base_url)
    raise RuntimeError("down")
core._try_instance = fake_try
core._proxy_resp_cache.clear(); core._proxy_inflight.clear()
core._INSTANCE_HEALTH.clear(); core._INSTANCE_STATS.clear()
try:
    asyncio.run(core.proxy_parallel("search", "/api/v1/search?q=x", budget=5))
except Exception:
    pass
check("fallback search tries fixed", M in seen and D in seen)
seen.clear()
try:
    asyncio.run(core.proxy_parallel("video", "/api/v1/videos/abcdefghijk", budget=5))
except Exception:
    pass
check("fallback video tries video-only", D in seen and M not in seen)

print("FAILURES:", fails if fails else "none")
sys.exit(1 if fails else 0)
