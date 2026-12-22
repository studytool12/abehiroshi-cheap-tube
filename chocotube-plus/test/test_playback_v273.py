"""v2.73 回帰テスト：再生は自前最優先・外部は予備。

owner要望「再生も全て自前で完結させようぜ？」をユーザーが
「自前を最優先にして外部は予備に残して」と確定（2026-12-23）。
- サーバー auto チェーン: self（自前Innertube直結）即時開始、
  外部（cobalt/instance/freemake/prince/acethinker）は短い
  ヘッジ遅延で並行開始、残り（piped/typetype/gas/vercel/
  davidcyril）は直列予備。prexzy は auto 除外を維持。
- フロント auto レース: altstream（自前含む）と companion 即時、
  外部は800ms以降のヘッジ開始。
- 自前が速く成功すれば外部は開始しない。自前が失敗すれば
  外部へ落ちて再生できる（見れること最優先）。
"""
import asyncio
import inspect
import json
import pathlib
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

failures = []


def check(name, cond):
    print(("PASS" if cond else "FAIL"), name)
    if not cond:
        failures.append(name)


from routers.videos import watch as w  # noqa: E402
import core  # noqa: E402
from routers.pages import CURRENT_VERSION  # noqa: E402
from routers.links_data import DISTRIBUTION_LINKS  # noqa: E402

check("version 2.73 sync",
      json.loads((ROOT / "version.json").read_text())["ver"]
      == core.APP_VERSION == CURRENT_VERSION == "2.73")
check("links 186", len(DISTRIBUTION_LINKS) == 186)
check("about changelog v2.73",
      "v2.73" in (ROOT / "templates/about.html").read_text())

src = inspect.getsource(w._fetch_self_innertube_once)
check("server self first in routes",
      src.index('("self", _fetch_via_direct)')
      < src.index('("cobalt", _fetch_via_cobalt)'))
check("server hedge self immediate, external delayed",
      '"self": 0.0' in src and '"cobalt": 0.8' in src
      and '"instance": 0.8' in src and '"freemake": 1.0' in src
      and '"prince": 1.8' in src and '"acethinker": 2.8' in src)
check("server prexzy excluded from auto", '("prexzy"' not in src)
check("server external fallback retained",
      all(f'("{n}"' in src for n in
          ("cobalt", "instance", "freemake", "prince", "acethinker",
           "piped", "typetype", "gas", "vercel", "davidcyril")))

controls = (ROOT / "templates/static/js/watch/watch-controls.js").read_text()
check("front comp immediate",
      "['comp',   sig => fetchCompanionStream(videoId, sig), 0]" in controls)
check("front external hedged 800ms+",
      "['cobalt', sig => fetchCobaltStream(videoId, sig), 800]" in controls
      and "['inv',    sig => fetchStream(invPath, sig), 800]" in controls
      and "['free',   sig => fetchFreemakeStream(videoId, sig), 1000]" in controls
      and "['prince', sig => fetchPrinceStream(videoId, sig), 1800]" in controls)
check("front alt immediate", "const AUTO_RACE_HEDGE_MS = 0;" in controls)


def _full(source):
    return {"formatStreams": [{"url": f"https://example.com/{source}.mp4",
                               "itag": "22", "type": "video/mp4",
                               "quality": "720p", "qualityLabel": "720p",
                               "size": "", "bitrate": "2000000",
                               "container": "mp4", "encoding": "H.264"}],
            "adaptiveFormats": [], "_source": source, "title": "t"}


async def _scenario(self_delay, self_ok, video_id):
    started = []
    orig = {}
    names = ["_fetch_via_direct", "_fetch_via_cobalt", "_fetch_via_instance",
             "_fetch_via_freemake", "_fetch_via_prince",
             "_fetch_via_acethinker", "_fetch_via_piped",
             "_fetch_via_typetype", "_fetch_via_gas", "_fetch_via_vercel",
             "_fetch_via_davidcyril"]
    for n in names:
        orig[n] = getattr(w, n)

    def make(name, delay, ok):
        async def fn(video_id_, cache_key, deadline=None):
            started.append(name)
            await asyncio.sleep(delay)
            return _full(name) if ok else None
        return fn

    w._fetch_via_direct = make("self", self_delay, self_ok)
    for n in names[1:]:
        setattr(w, n, make(n.replace("_fetch_via_", ""), 0.01, True))
    w._SELF_CACHE.pop(video_id, None)
    w._ROUTE_HEALTH.clear()
    try:
        t0 = time.monotonic()
        out = await w._fetch_self_innertube_once(
            video_id, route="auto", deadline=time.monotonic() + 20)
        return out, started, time.monotonic() - t0
    finally:
        for n, fn in orig.items():
            setattr(w, n, fn)
        w._SELF_CACHE.pop(video_id, None)


# 自前が速く成功 → 外部は開始しない
out, started, elapsed = asyncio.run(_scenario(0.05, True, "v273selfok1"))
check("self fast success wins", bool(out) and out.get("_source") == "self")
check("external not started when self fast", started == ["self"])

# 自前が即失敗 → 外部へ落ちて再生できる（遅延を待たない）
out, started, elapsed = asyncio.run(_scenario(0.01, False, "v273selffail"))
check("self failure falls back to external",
      bool(out) and out.get("_source") != "self")
check("fallback starts without hedge wait", elapsed < 0.8)

# 自前が遅い（2秒）→ 外部が予備として先に返し、大きく遅れない
out, started, elapsed = asyncio.run(_scenario(2.0, True, "v273selfslow"))
check("slow self does not block playback",
      bool(out) and elapsed < 1.8)
check("external started as hedge while self pending",
      "cobalt" in started)

print("FAILURES:", failures if failures else "none")
sys.exit(1 if failures else 0)
