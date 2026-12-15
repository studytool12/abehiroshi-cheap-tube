"""v2.08 劣化応答判定の拡張＋形式マージ。

劣化（itag 18 のみ／360p 以下統合のみで adaptive 無し／音声なし等）は
即確定せず次の経路も試し、形式を統合して返す。全経路が劣化／失敗なら
最良の劣化結果を最後の砦として返し、キャッシュは短 TTL にする。
単一経路指定（SVIP の単一選択）時は他経路へ逃げない。
"""
import asyncio, importlib.util, json, pathlib, sys, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
from routers.videos import watch as W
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
check("about changelog", "v2.08" in about and "劣化応答" in about)
check("readme badge", ("version-" + core.APP_VERSION) in (ROOT / "README.md").read_text())

def muxed(itag, label, url):
    return {"url": url, "itag": str(itag), "type": "video/mp4",
            "quality": label, "qualityLabel": label, "size": "",
            "bitrate": "500000", "container": "mp4", "encoding": "H.264"}
def vadaptive(itag, label, url):
    return {"url": url, "itag": str(itag), "type": "video/mp4; codecs=\"avc1\"",
            "quality": label, "qualityLabel": label, "size": "",
            "bitrate": "2000000", "container": "mp4", "encoding": "H.264"}
def aadaptive(itag, url):
    return {"url": url, "itag": str(itag), "type": "audio/mp4; codecs=\"mp4a\"",
            "quality": "", "qualityLabel": "", "size": "",
            "bitrate": "128000", "container": "m4a", "encoding": "aac"}

R = W._stream_degraded_reason
# ── 劣化判定3種＋α ──
check("itag18 only degraded",
      R({"formatStreams": [muxed(18, "360p", "u18")], "adaptiveFormats": []})
      == "itag18_only")
check("itag18 only without label degraded",
      R({"formatStreams": [muxed(18, "", "u18")], "adaptiveFormats": []})
      == "itag18_only")
check("low muxed only degraded",
      R({"formatStreams": [muxed(5, "240p", "u5"), muxed(17, "144p", "u17")],
         "adaptiveFormats": []}) == "low_quality_muxed_only")
check("no audio degraded",
      R({"formatStreams": [], "adaptiveFormats": [vadaptive(136, "720p", "v136")]})
      == "no_audio")
check("no video degraded",
      R({"formatStreams": [], "adaptiveFormats": [aadaptive(140, "a140")]})
      == "no_video")
# ── 劣化でないもの ──
FULL = {"formatStreams": [muxed(18, "360p", "u18")],
        "adaptiveFormats": [vadaptive(136, "720p", "v136"), aadaptive(140, "a140")],
        "_source": "innertube-self-worker", "title": "t"}
check("full result not degraded", R(FULL) is None)
check("muxed 720 only not degraded",
      R({"formatStreams": [muxed(22, "720p", "u22")], "adaptiveFormats": []}) is None)
check("unknown height muxed not degraded (no false positive)",
      R({"formatStreams": [muxed(99, "", "u99")], "adaptiveFormats": []}) is None)
check("empty not degraded (failure, not fallback)",
      R({"formatStreams": [], "adaptiveFormats": []}) is None and R(None) is None)
check("live hls not degraded",
      R({"formatStreams": [{"url": "https://x/live.m3u8", "itag": "",
                            "type": "application/x-mpegURL",
                            "qualityLabel": "ライブ"}], "adaptiveFormats": [],
         "isLive": True}) is None)

# ── 形式マージ・重複除去 ──
base = {"formatStreams": [muxed(18, "360p", "u18")],
        "adaptiveFormats": [aadaptive(140, "a140")],
        "_source": "innertube-self-worker", "title": ""}
extra = {"formatStreams": [muxed(18, "360p", "u18"),          # 同一URL重複
                           muxed(22, "720p", "u22")],
         "adaptiveFormats": [vadaptive(136, "720p", "v136"),
                             vadaptive(999, "720p", "v136"),  # 同一URL重複
                             {"url": "", "itag": "137"}],     # URL無しは足さない
         "_source": "gas-innertube", "title": "filled"}
merged = W._merge_stream_results(base, extra)
check("merge dedupes by url",
      [f["url"] for f in merged["formatStreams"]] == ["u18", "u22"]
      and [f["url"] for f in merged["adaptiveFormats"]] == ["a140", "v136"])
check("merge fills title and records sources",
      merged["title"] == "filled"
      and merged["_merged_sources"] == ["innertube-self-worker", "gas-innertube"]
      and merged["_source"] == "innertube-self-worker")
check("merge does not mutate base",
      len(base["formatStreams"]) == 1 and "_merged_sources" not in base)
check("merge resolves degraded",
      R({"formatStreams": [muxed(18, "360p", "u18")], "adaptiveFormats": []})
      == "itag18_only"
      and R(W._merge_stream_results(
          {"formatStreams": [muxed(18, "360p", "u18")], "adaptiveFormats": []},
          {"formatStreams": [], "adaptiveFormats": [vadaptive(136, "720p", "v136"),
                                                   aadaptive(140, "a140")]})) is None)

VID = "dQw4w9WgXcQ"
DEGRADED18 = {"formatStreams": [muxed(18, "360p", "u18")], "adaptiveFormats": [],
              "_source": "innertube-self-worker", "title": "t"}

async def chain_cases():
    orig = (W._fetch_via_instance, W._fetch_via_gas,
            W._fetch_via_vercel, W._fetch_via_direct)
    calls = []
    def mk(name, result):
        async def fn(video_id, cache_key, deadline=None):
            calls.append(name)
            return json.loads(json.dumps(result)) if result else None
        return fn
    def must_not_call(name):
        async def fn(video_id, cache_key, deadline=None):
            calls.append(name)
            raise AssertionError(f"{name} must not be called")
        return fn
    try:
        # 劣化 → 次経路成功でマージして通常成功。残り経路は試さない
        W._SELF_CACHE.clear(); W._ROUTE_HEALTH.clear(); calls.clear()
        W._fetch_via_instance = mk("instance", DEGRADED18)
        W._fetch_via_gas = mk("gas", {"formatStreams": [],
            "adaptiveFormats": [vadaptive(136, "720p", "v136"), aadaptive(140, "a140")],
            "_source": "gas-innertube", "title": "t"})
        W._fetch_via_vercel = must_not_call("vercel")
        W._fetch_via_direct = must_not_call("self")
        out = await W._fetch_self_innertube_once(VID, "auto", time.monotonic() + 10)
        check("degraded then next route merged success",
              calls == ["instance", "gas"] and out is not None
              and R(out) is None
              and {f["url"] for f in out["formatStreams"]} == {"u18"}
              and {f["url"] for f in out["adaptiveFormats"]} == {"v136", "a140"})
        check("merged success cached full ttl",
              W._SELF_CACHE[VID][2] == W._SELF_TTL)

        # 全部劣化 → 統合した最良の劣化結果を返し、短TTLでキャッシュ
        W._SELF_CACHE.clear(); calls.clear()
        W._fetch_via_instance = mk("instance", DEGRADED18)
        W._fetch_via_gas = mk("gas", {"formatStreams": [muxed(5, "240p", "u5")],
                                      "adaptiveFormats": [], "_source": "gas-innertube"})
        W._fetch_via_vercel = mk("vercel", None)
        W._fetch_via_direct = mk("self", None)
        out = await W._fetch_self_innertube_once(VID, "auto", time.monotonic() + 10)
        check("all degraded returns best merged fallback",
              calls == ["instance", "gas", "vercel", "self"]
              and out is not None and R(out) == "low_quality_muxed_only"
              and {f["url"] for f in out["formatStreams"]} == {"u18", "u5"})
        check("degraded fallback cached short ttl",
              W._SELF_CACHE[VID][2] == W._DEGRADED_TTL == 60)

        # 劣化 → 残り全滅でも劣化結果を返す（見れないより360p）。再試行で二重に回さない
        W._SELF_CACHE.clear(); W._SELF_INFLIGHT.clear(); calls.clear()
        W._fetch_via_gas = mk("gas", None)
        out = await W._fetch_self_innertube(VID, route="auto",
                                            deadline=time.monotonic() + 10)
        check("degraded last resort, no retry pass",
              out is not None and R(out) == "itag18_only"
              and calls == ["instance", "gas", "vercel", "self"])

        # 通常成功は従来通り即確定（余計な経路試行をしない）
        W._SELF_CACHE.clear(); calls.clear()
        W._fetch_via_instance = mk("instance", FULL)
        W._fetch_via_gas = must_not_call("gas")
        out = await W._fetch_self_innertube_once(VID, "auto", time.monotonic() + 10)
        check("full success stops chain", calls == ["instance"] and R(out) is None)

        # 単一経路指定は劣化でも他経路へ逃げない
        W._SELF_CACHE.clear(); calls.clear()
        W._fetch_via_instance = mk("instance", DEGRADED18)
        out = await W._fetch_self_innertube_once(VID, "cloudflare",
                                                 time.monotonic() + 10)
        check("single route degraded does not escape",
              calls == ["instance"] and R(out) == "itag18_only")

        # 劣化キャッシュは短TTLで切れて取り直す／期限内はヒットする
        W._SELF_CACHE.clear(); calls.clear()
        W._self_cache_put(VID, json.loads(json.dumps(DEGRADED18)))
        check("degraded put short ttl", W._SELF_CACHE[VID][2] == W._DEGRADED_TTL)
        out = await W._fetch_self_innertube_once(VID, "auto", time.monotonic() + 10)
        check("fresh degraded cache hit skips routes",
              calls == [] and R(out) == "itag18_only")
        ts, cached, ttl = W._SELF_CACHE[VID]
        W._SELF_CACHE[VID] = (ts - ttl - 1, cached, ttl)
        W._fetch_via_instance = mk("instance", FULL)
        out = await W._fetch_self_innertube_once(VID, "auto", time.monotonic() + 10)
        check("expired degraded cache refetched",
              calls == ["instance"] and R(out) is None)
    finally:
        (W._fetch_via_instance, W._fetch_via_gas,
         W._fetch_via_vercel, W._fetch_via_direct) = orig
        W._SELF_CACHE.clear(); W._ROUTE_HEALTH.clear()

async def altstream_cases():
    import routers.vip as vip
    orig_self = W._fetch_self_innertube
    orig_alt = W._fetch_alt_invidious
    orig_tier = vip._tier_of
    orig_emg = W.is_emergency
    async def premium(request): return "premium"
    async def no_emergency(): return False
    vip._tier_of = premium
    W.is_emergency = no_emergency
    try:
        # auto: 自前チェーン劣化 → Invidious とマージ
        W._ALT_CACHE.clear()
        async def self_degraded(video_id, route="auto", deadline=None, exclude=""):
            return json.loads(json.dumps(DEGRADED18))
        async def alt_full(video_id, deadline=None):
            return ({"formatStreams": [muxed(22, "720p", "u22")],
                     "adaptiveFormats": [aadaptive(140, "a140")],
                     "_source": "invidious-alt"}, "https://inv.example")
        W._fetch_self_innertube = self_degraded
        W._fetch_alt_invidious = alt_full
        resp = await W.api_alt_stream(VID, object(), route="auto")
        body = json.loads(resp.body)
        check("altstream degraded returned without instance re-scan (v2.18)",
              resp.status_code == 200
              and {f["url"] for f in body["formatStreams"]} == {"u18"}
              and R(body) == "itag18_only")
        check("altstream degraded cached short ttl",
              W._ALT_CACHE[VID][3] == W._DEGRADED_TTL)

        # 単一経路指定: 劣化でも Invidious へ逃げず短TTLで返す
        W._ALT_CACHE.clear()
        async def alt_must_not(video_id, deadline=None):
            raise AssertionError("invidious must not be called")
        W._fetch_alt_invidious = alt_must_not
        resp = await W.api_alt_stream(VID, object(), route="cloudflare")
        body = json.loads(resp.body)
        check("altstream single route degraded stays",
              resp.status_code == 200 and R(body) == "itag18_only")
        check("altstream degraded cached short ttl",
              W._ALT_CACHE[f"{VID}|instance"][3] == W._DEGRADED_TTL)

        # auto: Invidious も取れなければ劣化結果を最後の砦として返す
        W._ALT_CACHE.clear()
        async def alt_none(video_id, deadline=None):
            return None, None
        W._fetch_alt_invidious = alt_none
        resp = await W.api_alt_stream(VID, object(), route="auto")
        body = json.loads(resp.body)
        check("altstream degraded last resort",
              resp.status_code == 200 and R(body) == "itag18_only")
    finally:
        W._fetch_self_innertube = orig_self
        W._fetch_alt_invidious = orig_alt
        vip._tier_of = orig_tier
        W.is_emergency = orig_emg
        W._ALT_CACHE.clear()

asyncio.run(chain_cases())
asyncio.run(altstream_cases())
if failures: print("FAILURES:", failures); sys.exit(1)
print("ALL PASS")
