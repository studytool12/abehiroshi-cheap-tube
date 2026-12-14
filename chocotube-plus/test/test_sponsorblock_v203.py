"""v2.03 SponsorBlock 連携（区間取得・正規化・キャッシュ・配線）。"""
import asyncio, importlib.util, json, pathlib, sys, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
from routers.videos import watch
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

# ── _sb_normalize ──
payload = [
    {"videoID": "otherVideo1", "segments": [
        {"category": "sponsor", "actionType": "skip", "segment": [1, 9], "UUID": "x"}]},
    {"videoID": "targetVid01", "segments": [
        {"category": "sponsor", "actionType": "skip", "segment": [30.5, 60], "UUID": "u1"},
        {"category": "selfpromo", "actionType": "mute", "segment": [5, 8], "UUID": "u2"},
        {"category": "poi_highlight", "actionType": "poi", "segment": [100, 100], "UUID": "u3"},
        {"category": "unknown_cat", "actionType": "skip", "segment": [1, 2], "UUID": "u4"},
        {"category": "sponsor", "actionType": "skip", "segment": [70, 65], "UUID": "u5"},
        {"category": "sponsor", "actionType": "skip", "segment": [-1, 10], "UUID": "u6"},
        {"category": "sponsor", "actionType": "skip", "segment": ["a", 10], "UUID": "u7"},
        {"category": "sponsor", "actionType": "skip", "segment": [True, 10], "UUID": "u8"},
        {"category": "intro", "segment": [0, 4], "UUID": "u9"},
    ]},
]
segs = watch._sb_normalize(payload, "targetVid01")
check("normalize filters other videos", all(s["uuid"] != "x" for s in segs))
check("normalize keeps valid sorted",
      [s["uuid"] for s in segs] == ["u9", "u2", "u1", "u3"])
check("normalize default actionType skip",
      [s for s in segs if s["uuid"] == "u9"][0]["actionType"] == "skip")
check("normalize poi point kept",
      [s for s in segs if s["uuid"] == "u3"][0]["start"] == 100.0)
check("normalize junk payloads",
      watch._sb_normalize(None, "targetVid01") == []
      and watch._sb_normalize({"a": 1}, "targetVid01") == []
      and watch._sb_normalize([{"videoID": "targetVid01"}], "targetVid01") == [])
many = [{"videoID": "targetVid01", "segments": [
    {"category": "sponsor", "actionType": "skip",
     "segment": [i * 10, i * 10 + 5], "UUID": f"u{i}"} for i in range(300)]}]
check("normalize caps count",
      len(watch._sb_normalize(many, "targetVid01")) == watch._SB_MAX_SEGMENTS)

# ── エンドポイント（上流スタブ） ──
class FakeResp:
    def __init__(self, status, data=None):
        self.status_code = status
        self._data = data
    def json(self):
        return self._data
    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

class FakeClient:
    def __init__(self, resp):
        self.resp = resp
        self.calls = []
    async def get(self, url, timeout=None, headers=None):
        self.calls.append(url)
        if isinstance(self.resp, Exception):
            raise self.resp
        return self.resp

async def run_endpoint():
    orig = watch.get_client
    try:
        # 正常系＋キャッシュ
        watch._SB_CACHE.clear(); watch._SB_INFLIGHT.clear()
        fake = FakeClient(FakeResp(200, payload))
        watch.get_client = lambda: asyncio.sleep(0, result=fake)
        r = await watch.sponsorblock_segments("targetVid01")
        body = json.loads(r.body)
        check("endpoint returns segments", len(body["segments"]) == 4)
        check("endpoint hash prefix only",
              "/api/skipSegments/" in fake.calls[0]
              and "targetVid01" not in fake.calls[0])
        r2 = await watch.sponsorblock_segments("targetVid01")
        check("endpoint cache hit", len(fake.calls) == 1
              and json.loads(r2.body)["segments"] == body["segments"])
        check("endpoint cache ttl long",
              watch._SB_CACHE["targetVid01"][0] - time.time() > 3600)

        # 404 = 区間なし（正常）
        watch._SB_CACHE.clear()
        fake404 = FakeClient(FakeResp(404))
        watch.get_client = lambda: asyncio.sleep(0, result=fake404)
        r = await watch.sponsorblock_segments("noSegVideo1")
        check("endpoint 404 empty", json.loads(r.body)["segments"] == [])
        ttl404 = watch._SB_CACHE["noSegVideo1"][0] - time.time()
        check("endpoint 404 ttl short", 0 < ttl404 <= watch._SB_TTL_EMPTY + 5)

        # 上流エラーでも空で返す（fail-open）
        watch._SB_CACHE.clear()
        fake_err = FakeClient(RuntimeError("boom"))
        watch.get_client = lambda: asyncio.sleep(0, result=fake_err)
        r = await watch.sponsorblock_segments("errVideo001")
        check("endpoint fail-open", r.status_code == 200
              and json.loads(r.body)["segments"] == [])

        # 不正ID
        r = await watch.sponsorblock_segments("../etc/passwd")
        check("endpoint invalid id 400", r.status_code == 400)
    finally:
        watch.get_client = orig
        watch._SB_CACHE.clear(); watch._SB_INFLIGHT.clear()

asyncio.run(run_endpoint())

# ── 配線（静的確認） ──
wh = (ROOT / "templates/watch.html").read_text()
base = (ROOT / "templates/base.html").read_text()
sb = (ROOT / "templates/static/js/watch/watch-sponsorblock.js").read_text()
lib = (ROOT / "templates/static/js/core/library.js").read_text()
about = (ROOT / "templates/about.html").read_text()
readme = (ROOT / "README.md").read_text()
check("markers + notice UI", 'id="sbMarkers"' in wh and 'id="sbNotice"' in wh)
check("settings UI", 'id="sbMasterToggle"' in wh
      and wh.count('class="sb-cat-check"') == 8)
check("attribution in UI + about",
      "CC BY-NC-SA 4.0" in wh and "CC BY-NC-SA 4.0" in about
      and "sponsor.ajay.app" in about)
check("script loaded", "watch-sponsorblock.js" in base)
check("defaults sponsor+selfpromo",
      "sponsorBlock: true" in lib and "sponsor: true, selfpromo: true" in lib)
check("frontend fail-open fetch", "/api/sponsorblock/" in sb and ".catch(" in sb)
check("about changelog v2.03", "v2.03" in about and "SponsorBlock" in about)
check("readme badge", ("version-" + json.loads((ROOT / "version.json").read_text())["ver"]) in readme)
check("no websocket added", "new WebSocket" not in sb)

if failures:
    print("FAILURES:", failures); sys.exit(1)
print("ALL PASS")
