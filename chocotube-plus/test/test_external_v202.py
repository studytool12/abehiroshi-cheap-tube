"""v2.02 外部プロジェクト取り込み（字幕・自動送り・登録フィード・チャプター）。"""
import importlib.util, json, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import core
from routers.pages import CURRENT_VERSION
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

wh = (ROOT / "templates/watch.html").read_text()
wt = (ROOT / "templates/static/js/watch/watch-transcript.js").read_text()
wc = (ROOT / "templates/static/js/watch/watch-controls.js").read_text()
wi = (ROOT / "templates/static/js/watch/watch-info.js").read_text()
ps = (ROOT / "templates/static/js/pages/page-subscriptions.js").read_text()
lib = (ROOT / "templates/static/js/core/library.js").read_text()
about = (ROOT / "templates/about.html").read_text()
readme = (ROOT / "README.md").read_text()

check("caption overlay UI", 'id="captionOverlay"' in wh and 'id="vcCc"' in wh)
check("caption memory", "chocotube_caption_on" in wt and "chocotube_caption_lang" in wt)
check("transcript kept", "renderTranscriptLines" in wt and 'id="transcriptSection"' in wh)
check("autonext defaults off", "autoNextMaxMin: 0" in lib and "autoNextSkipRecent: false" in lib)
check("autonext picker wired", "pickAutoNext(_related" in wc and 'id="pbAutoNextMaxMin"' in wh)
check("subs chunked", "FEED_CHUNK = 5" in ps and "feedPerChannel" in ps
      and "FEED_MAX_CHANNELS" not in ps)
check("chapters", "extractChapters" in wi and 'id="chapterSection"' in wh
      and 'id="chapterMarkers"' in wh)
check("about changelog + credit", "v2.02" in about and "siatube" in about
      and "FreeTube" in about)
check("readme badge", f"version-{core.APP_VERSION}" in readme)
check("no websocket added", "new WebSocket" not in wt + wc + wi + ps)

if failures:
    print("FAILURES:", failures); sys.exit(1)
print("ALL PASS")
