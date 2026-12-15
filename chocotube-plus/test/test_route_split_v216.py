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

# 検索系: 検索専用が末尾、動画専用は混ざっていても除外
for cat in ["search", "search_suggestions", "trending", "trending_music",
            "popular", "hashtag", "channel_search"]:
    out = core._instances_for_category(base + [D], cat)
    check(f"{cat}: search-only last", out[-len(core.SEARCH_ONLY_INSTANCES):] == list(core.SEARCH_ONLY_INSTANCES) and out[:len(base)] == base)
    check(f"{cat}: video-only excluded", D not in out)

# 動画: 動画専用が末尾、検索専用は混ざっていても除外
out = core._instances_for_category(base + [M], "video")
check("video: video-only last", out[-1] == D and out[:len(base)] == base)
check("video: search-only excluded", M not in out)

# その他カテゴリ: どちらも足さず、混ざっていれば外す
for cat in ["comments", "channel", "channel_videos", "playlist", "captions"]:
    out = core._instances_for_category(base + [M, D], cat)
    check(f"{cat}: neither", M not in out and D not in out and out == base)

# 重複しない・順序維持
out = core._instances_for_category([M] + base + [M], "search")
check("dedup", out.count(M) == 1 and out[-len(core.SEARCH_ONLY_INSTANCES):] == list(core.SEARCH_ONLY_INSTANCES))

# get_instances / get_video_back_instances が分離を通る
async def fake_list():
    return base + [M, D, "https://registry.example"]
core._fetch_invidious_list = fake_list
s = asyncio.run(core.get_instances("search"))
v = asyncio.run(core.get_video_back_instances())
check("get_instances search", M in s and D not in s)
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
check("fallback search tries search-only", M in seen and D not in seen)
seen.clear()
try:
    asyncio.run(core.proxy_parallel("video", "/api/v1/videos/abcdefghijk", budget=5))
except Exception:
    pass
check("fallback video tries video-only", D in seen and M not in seen)

print("FAILURES:", fails if fails else "none")
sys.exit(1 if fails else 0)
