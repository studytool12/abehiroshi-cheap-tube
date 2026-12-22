"""v2.63 回帰テスト：自動再生チェーンを速度が速い順に並び替え。

owner要望（2026-12-19）「速度早いじゅんにして」。全取得元を同じ
動画5本で実測（cobalt 5/5・0.44秒、instance 4/5・1.55秒、
freemake 2/5・失敗0.4秒、prince 4/5・2.59秒、piped 1/5、
davidcyril 5/5だが劣化のみ、gas/vercel 1/5、acethinker 1/5で
失敗12秒待ち、prexzy 0/5で失敗約13秒待ち、self は本番遮断済み）。
"""
import ast
import inspect
import json
import pathlib
import sys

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

# 自動チェーン順序（速度順）
src = inspect.getsource(w._fetch_self_innertube_once)
tree = ast.parse(src)
names = None
for node in ast.walk(tree):
    if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "routes" \
            and isinstance(node.value, ast.List):
        names = [elt.elts[0].value for elt in node.value.elts]
        break
# v2.73で自前最優先（self先頭）に変更。外部の相対順序は維持。
check("autoチェーン自前優先順",
      names == ["self", "cobalt", "instance", "freemake", "prince",
                "acethinker", "piped", "typetype", "gas", "vercel",
                "davidcyril"])
check("cloudflareは再生経路に無い", "cloudflare" not in (names or []))

# 段階ヘッジ（v2.65で freemake即時・prince 1.0秒に更新）
check("ヘッジ遅延表", '"self": 0.0' in src and '"cobalt": 0.8' in src
      and '"instance": 0.8' in src and '"freemake": 1.0' in src
      and '"prince": 1.8' in src)  # v2.73 自前優先

# 失敗待ち短縮
check("acethinkerタイムアウト7秒",
      "_budget_timeout(deadline, 7.0)" in inspect.getsource(w._fetch_via_acethinker))
check("freemakeタイムアウト6秒",
      "_budget_timeout(deadline, 6.0)" in inspect.getsource(w._fetch_via_freemake))

# フロントautoレースも速度順（v2.65で free即時、prince 1000ms）
check("フロントレース cobalt 800ms予備", "['cobalt', sig => fetchCobaltStream(videoId, sig), 800]" in controls)
check("フロントレース free 1000ms予備", "['free',   sig => fetchFreemakeStream(videoId, sig), 1000]" in controls)
check("フロントレース prince 1800ms予備", "['prince', sig => fetchPrinceStream(videoId, sig), 1800]" in controls)
check("フロントレース aceは2.5秒ヘッジのまま",
      "['ace',    sig => fetchAcethinkerStream(videoId, sig), AUTO_RACE_SECONDARY_HEDGE_MS]" in controls)

# 個別選択・ホワイトリスト・個別エンドポイントは不変
for name in ["acethinker", "freemake", "cobalt", "prince", "davidcyril", "prexzy", "piped"]:
    check(f"{name}stream エンドポイント", f"/api/{name}stream/{{video_id}}" in watch_py)
check("ホワイトリスト不変",
      watch_py.count('"cobalt", "prince", "davidcyril", "prexzy", "piped", "gas", "self"') == 2)

# About注記文
check("about v2.63速度順", "v2.63" in about and "Cobalt → インスタンス → Freemake" in about)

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
