"""v2.42 ショート視聴強化パックの配線テスト（バージョン同期確認）。"""
import json, os, pathlib, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/pages/page-shorts.js")
for needle in ["ABE_SHORTS_SPEEDS", "function abeShortsNormalizeSpeed",
               "function abeShortsNextSpeed", "function abeShortsSavePayload",
               "function abeShortsShareUrl", "function abeShortsMakeResume",
               "function abeShortsParseResume", "function abeShortsIsBlockedChannel",
               "function abeShortsFilterQueue", "ABE_SHORTS_RESUME_KEY",
               "toggleFavorite(payload)", "toggleWatchLater(payload)",
               "isFavorite(vid)", "isWatchLater(vid)",
               "AbeBlocker.addChannel", "sfFilterNew(",
               "abeShortsShareUrl(location.origin, vid)",
               "localStorage.setItem(ABE_SHORTS_SPEED_KEY",
               "playbackRate = sfSpeed", "sfUserMuted",
               "urlParams.get('resume') === '1'", "resumeRestored"]:
    check("js " + needle, needle in js)
# 純粋関数セクションは通信・保存・DOMなし
section = js.split("v2.42 ショート視聴強化（純粋関数）")[1].split("(() => {")[0]
check("pure section no fetch", "fetch(" not in section)
check("pure section no localStorage", "localStorage" not in section)
check("pure section no document", "document." not in section)
# シークレットモードでは続きから位置を記憶しない
check("resume secret guard",
      "if (typeof isSecretMode === 'function' && isSecretMode()) return;" in js)
# 明示ミュートを pointerdown で勝手に解除しない
check("mute not auto-unmuted", "if (sfUserMuted !== null) return;" in js)
# 既存の共有パネルは維持
check("share panel kept", "setupSharePanel(shareBtn, sharePanel" in js)

html = read("templates/shorts.html")
for needle in ['id="sfFavBtn"', 'id="sfWatchLaterBtn"', 'id="sfSpeedBtn"',
               'id="sfSpeedLabel"', 'id="sfMuteBtn"', 'id="sfMuteLabel"',
               'id="sfNotInterestedBtn"', "お気に入り", "あとで見る",
               "興味なし", 'id="sfShareBtn"', 'aria-pressed']:
    check("shorts.html " + needle, needle in html)

css = read("templates/static/css/default/shorts.css")
for needle in [".sf-fav-btn.active", ".sf-speed-value", "max-height: 840px",
               "overflow-y: auto"]:
    check("css " + needle, needle in css)

lib_html = read("templates/library.html")
check("library resume btn", 'id="shortsResumeBtn"' in lib_html
      and "ショートの続きから見る" in lib_html)
lib_js = read("templates/static/js/pages/page-library.js")
check("library resume wiring", "abeShortsParseResume(" in lib_js
      and "?resume=1" in lib_js)
# 続きから配線はショート履歴側（視聴履歴側ではない）
check("resume in shorts history fn",
      lib_js.index("function renderShortsHistory") < lib_js.index("shortsResumeBtn")
      or lib_js.index("shortsResume") > lib_js.index("function renderShortsHistory"))
core_lib = read("templates/static/js/core/library.js")
check("clear shorts history clears resume",
      "localStorage.removeItem('abe_shorts_resume_v1')" in core_lib)
# 解除UIは既存の設定ブロッカー
settings = read("templates/settings.html")
check("settings blocker unblock ui", 'id="blockerList"' in settings)

about = read("templates/about.html")
check("about v2.42", "v2.42 — ショート視聴強化パック" in about)
check("about before v2.41", about.index("v2.42") < about.index("v2.41"))

ver = json.loads(read("version.json"))["ver"]
check("version sync", ver == "2.42"
      and f'APP_VERSION = "{ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge", f"badge/version-{ver}-blue" in read("README.md"))

print(f"test_shorts_v242.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
