"""v2.61 回帰テスト：RapidAPI を選択欄から外し Acethinker / Freemake を個別選択に。

owner要望（2026-12-18）「さっき入れた動画のAPI、個別選択できるようにして。
rapidAPIを消して、そこに2つともいれて個別選択欄をつけて。」
"""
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
watch_html = (ROOT / "templates/watch.html").read_text()
settings_html = (ROOT / "templates/settings.html").read_text()
controls = (ROOT / "templates/static/js/watch/watch-controls.js").read_text()
components = (ROOT / "templates/static/js/core/components.js").read_text()

# UI選択欄：rapidapi が消え、2つが入っている（3か所＋経路ラジオ）
for name, html in (("watch.html", watch_html), ("settings.html", settings_html)):
    check(f"{name} に rapidapi 選択肢なし", 'data-src="rapidapi"' not in html
          and 'value="rapidapi"' not in html)
    check(f"{name} に acethinker 選択肢", "acethinker" in html)
    check(f"{name} に freemake 選択肢", "freemake" in html)
check("経路ラジオに acethinker", 'name="pbsetSelfRoute" value="acethinker"' in watch_html)
check("経路ラジオに freemake", 'name="pbsetSelfRoute" value="freemake"' in watch_html)

# サーバー：個別エンドポイントと経路ホワイトリスト、rapidstream 削除
check("rapidstream エンドポイント削除", "/api/rapidstream" not in watch_py)
check("acethinkerstream エンドポイント", "/api/acethinkerstream/{video_id}" in watch_py)
check("freemakestream エンドポイント", "/api/freemakestream/{video_id}" in watch_py)
check("route ホワイトリストに2経路",
      watch_py.count('"acethinker", "freemake", "cobalt"') == 2)  # v2.62で拡張

# フロント：個別取得と auto フォールバック、autoレース置換
check("fetchAcethinkerStream", "fetchAcethinkerStream" in components)
check("fetchFreemakeStream", "fetchFreemakeStream" in components)
check("fetchRapidStream 削除", "fetchRapidStream" not in components + controls)
for src in ("acethinker", "freemake"):
    check(f"単一選択 {src} は失敗時 auto へ",
          f"src === '{src}'" in controls and "fetchAutoRace(videoId, invPath)" in controls)
check("autoレースに ace", "['ace'," in controls)

# auto チェーン自体は不変
from routers.videos import watch as w  # noqa: E402
import inspect  # noqa: E402
src = inspect.getsource(w._fetch_self_innertube_once)
check("autoチェーン順序不変",
      '("instance", _fetch_via_instance)' in src
      and '("acethinker", _fetch_via_acethinker)' in src
      and '("freemake", _fetch_via_freemake)' in src)

# バージョン3か所
import json  # noqa: E402
check("version.json 2.63", json.loads((ROOT / "version.json").read_text())["ver"] == "2.63")
check("pages CURRENT_VERSION 2.63",
      'CURRENT_VERSION = "2.63"' in (ROOT / "routers/pages.py").read_text())
check("core APP_VERSION 2.63", 'APP_VERSION = "2.63"' in (ROOT / "core.py").read_text())

# 配布リンク186件
from routers.links_data import DISTRIBUTION_LINKS  # noqa: E402
check("配布リンク186件", len(DISTRIBUTION_LINKS) == 186)

if failures:
    print("FAILURES:", failures)
    sys.exit(1)
print("ALL PASS")
