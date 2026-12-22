"""v2.65 回帰テスト：再生開始の高速化・安定化（並行取得の強化）。

owner指示（2026-12-19夜）「高速化を開始して。帯域は無制限でいい。
安定感と高速が大事」。同日夜の再実測（通常動画5本）:
cobalt xenon 5/5・中央値0.33秒、liubquanti 1/5で失敗約6.3秒待ち、
freemake 5/5・0.47秒（回復）、prince 4/5・2.52秒。
- Cobalt 3台直列 → ヘッジ付き並行（0.5秒間隔、1台上限4秒）
- freemake ヘッジ0.8秒 → 即時開始（サーバー・フロント両方）
- prince ヘッジ1.6秒 → 1.0秒（サーバー・フロント両方）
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


watch_py = (ROOT / "routers/videos/watch.py").read_text()
controls = (ROOT / "templates/static/js/watch/watch-controls.js").read_text()
about = (ROOT / "templates/about.html").read_text()

from routers.videos import watch as w  # noqa: E402

# Cobalt 並行ヘッジ化
cobalt_src = inspect.getsource(w._fetch_via_cobalt)
check("cobalt ヘッジ0.5秒", "hedge = 0.5" in cobalt_src)
check("cobalt 1台上限4秒", "_budget_timeout(deadline, 4.0)" in cobalt_src)
check("cobalt 並行開始（ensure_future）", "asyncio.ensure_future(_one(base))" in cobalt_src)
check("cobalt 直列ループ廃止", "for base in _COBALT_INSTANCES" not in cobalt_src)
check("cobalt インスタンス3台のまま", len(w._COBALT_INSTANCES) == 3)

# サーバー側ヘッジ表
src = inspect.getsource(w._fetch_self_innertube_once)
check("ヘッジ表 v2.73自前優先 self即時・freemake1.0秒・prince1.8秒",
      '"self": 0.0' in src and '"freemake": 1.0' in src
      and '"prince": 1.8' in src)
check("cloudflareは再生経路に無い", '("cloudflare"' not in src)

# フロント側レース
check("フロント free 1000ms予備（v2.73）",
      "['free',   sig => fetchFreemakeStream(videoId, sig), 1000]" in controls)
check("フロント prince 1800ms予備（v2.73）",
      "['prince', sig => fetchPrinceStream(videoId, sig), 1800]" in controls)

# 動作確認: 1台目が遅くても2台目の成功で即返る（直列なら遅い台を待つ）
class _Resp:
    def __init__(self, url):
        self.status_code = 200
        self._url = url

    def json(self):
        return {"status": "tunnel", "url": self._url, "filename": "t"}


class _FakeClient:
    async def post(self, url, json=None, headers=None, timeout=None):
        if "xenon" in url:
            await asyncio.sleep(3.0)  # 遅い1台目
            return _Resp("https://example.com/slow.mp4")
        await asyncio.sleep(0.05)
        return _Resp("https://example.com/fast.mp4")


async def _run_cobalt():
    orig = w.get_client

    async def fake_get_client():
        return _FakeClient()

    w.get_client = fake_get_client
    try:
        t0 = time.monotonic()
        out = await w._fetch_via_cobalt("dQw4w9WgXcQ", "test|v265",
                                        time.monotonic() + 10)
        return out, time.monotonic() - t0
    finally:
        w.get_client = orig


out, elapsed = asyncio.run(_run_cobalt())
check("cobalt 遅い1台目を待たず2台目で返る",
      bool(out) and elapsed < 1.5
      and out["formatStreams"][0]["url"].endswith("fast.mp4"))

# About注記文
check("about v2.65", "v2.65" in about and "並行" in about)

# バージョン3か所
check("version.json 2.68", json.loads((ROOT / "version.json").read_text())["ver"] == "2.68")
check("pages CURRENT_VERSION 2.68",
      'CURRENT_VERSION = "2.68"' in (ROOT / "routers/pages.py").read_text())
check("core APP_VERSION 2.68", 'APP_VERSION = "2.68"' in (ROOT / "core.py").read_text())

# 配布リンク186件
from routers.links_data import DISTRIBUTION_LINKS  # noqa: E402
check("配布リンク186件", len(DISTRIBUTION_LINKS) == 186)

print("FAILURES:", failures if failures else "none")
sys.exit(1 if failures else 0)
