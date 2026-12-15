"""v2.41 操作性・アクセシビリティ強化パックの配線テスト（バージョン固定なし・同期確認）。"""
import json, os, pathlib, re, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
ROOT = pathlib.Path(__file__).resolve().parent.parent
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1
    else: failed += 1; print("FAIL", name)
def read(p): return (ROOT / p).read_text(encoding="utf-8")

js = read("templates/static/js/core/a11y.js")
for needle in ["function abeA11yNormalize", "function abeA11yTerms",
               "ABE_FONT_SIZES", "function abeNormalizeFontSize",
               "function abeFontSizePercent", "function abeShortcutFilter",
               "function abeFocusTrapIndex", "ABE_SHORTCUTS",
               "window.abeAnnounce", "window.abeOpenDialog",
               "window.abeCloseDialog", "window.abeOpenShortcutHelp",
               "abeLiveRegion", "aria-live", "skip-link",
               "kbShortcutSearch", "shortcutHelpBtn",
               "aria-expanded", "stopPropagation"]:
    check("js " + needle, needle in js)
# 純粋関数セクションは通信・保存なし
section = js.split("v2.41 アクセシビリティ（純粋関数）")[1].split("v2.41 アクセシビリティ（UI配線）")[0]
check("pure section no fetch", "fetch(" not in section)
check("pure section no localStorage", "localStorage" not in section)
check("pure section no document", "document." not in section)
# Esc はモーダル/サイドバーが開いているときだけ介入（パニック素通し）
check("esc only when dialog open", "var top = topDialog();" in js
      and "if (top) {" in js)
check("question mark opens help", "e.key === '?'" in js)
check("tab trap wraps only at edges", "abeFocusTrapIndex(items.length, idx, e.shiftKey)" in js)

base = read("templates/base.html")
for needle in ['class="skip-link" href="#mainContent"', "本文へスキップ",
               'id="shortcutHelpBtn"', "/static/js/core/a11y.js",
               "abe_pref_font_size", "'93.75%'", "'112.5%'", "'125%'",
               "--focus-ring"]:
    check("base " + needle, needle in base)
check("a11y loaded before panic",
      base.index("core/a11y.js") < base.index("pages/panic.js"))
check("a11y loaded before watch controls",
      base.index("core/a11y.js") < base.index("watch/watch-controls.js"))
# 標準・不正値ではルートフォントサイズを触らない
check("font standard untouched", "st.removeProperty('font-size')" in base)

css = read("templates/static/css/default/base.css")
for needle in [":focus-visible", "--focus-ring", ".skip-link",
               ".skip-link:focus-visible", ".abe-visually-hidden",
               ".abe-dialog-backdrop", ".abe-shortcut-search",
               "prefers-reduced-motion"]:
    check("css " + needle, needle in css)

# 全テーマに --focus-ring があり、背景に対してコントラスト3:1以上（非テキストAA）
def luminance(hexcolor):
    h = hexcolor.lstrip('#')
    rgb = [int(h[i:i+2], 16) / 255 for i in (0, 2, 4)]
    rgb = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
def contrast(a, b):
    la, lb = luminance(a), luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)
for theme in ["pro", "midnight", "graphite", "ember"]:
    tcss = read(f"templates/static/css/{theme}/base.css")
    bg = re.search(r"--bg:\s*(#[0-9a-fA-F]{6})", tcss).group(1)
    ring = re.search(r"--focus-ring:\s*(#[0-9a-fA-F]{6})", tcss).group(1)
    check(f"{theme} focus ring contrast >= 3 ({contrast(ring, bg):.2f})",
          contrast(ring, bg) >= 3.0)
    text = re.search(r"--text:\s*(#[0-9a-fA-F]{6})", tcss).group(1)
    check(f"{theme} text contrast >= 4.5 ({contrast(text, bg):.2f})",
          contrast(text, bg) >= 4.5)

# 設定: 文字サイズ選択・保存・リセット・バックアップ対象
settings_html = read("templates/settings.html")
for needle in ['id="prefFontSizeSelect"', 'value="small"', 'value="standard"',
               'value="large"', 'value="xlarge"', "文字サイズ",
               'id="savedToast" role="status" aria-live="polite"']:
    check("settings html " + needle, needle in settings_html)
settings_js = read("templates/static/js/pages/page-settings.js")
for needle in ["prefFontSizeSelect", "abe_pref_font_size",
               "__applyDisplayPrefs", "設定を保存しました"]:
    check("settings js " + needle, needle in settings_js)
check("settings toast re-announces", settings_js.count("toast.textContent = ''") >= 2)
check("backup pref key", "'abe_pref_font_size'" in read("templates/static/js/core/library.js"))

# 既存モーダル/通知の aria-live・フォーカス管理
watch_html = read("templates/watch.html")
for needle in ['id="kbShortcutSearch"', 'id="kbShortcutCount"',
               'id="kbShortcutEmpty"', 'id="kbModalBackdrop" hidden role="dialog"',
               'id="qrModalBackdrop" hidden role="dialog"',
               'id="dlModalBackdrop" hidden role="dialog"',
               'id="sbNotice" hidden role="status" aria-live="polite"']:
    check("watch html " + needle, needle in watch_html)
check("watch controls dialog", "abeOpenDialog(kbBackdrop" in read("templates/static/js/watch/watch-controls.js"))
check("watch play aria-label", "aria-label', player.paused ? '再生' : '一時停止'"
      in read("templates/static/js/watch/watch-controls.js"))
check("shot msg aria-live", "vc-shot-msg" in read("templates/static/js/watch/watch-controls.js")
      and "aria-live', 'polite'" in read("templates/static/js/watch/watch-controls.js"))
player_js = read("templates/static/js/watch/watch-player.js")
check("qr/dl dialog focus", player_js.count("abeOpenDialog(backdrop") >= 2
      and player_js.count("abeCloseDialog(backdrop") >= 2)
check("copy toast aria-live", "aria-live', 'polite'" in read("templates/static/js/core/components.js"))
check("gesture toast aria-live", "aria-live', 'polite'" in read("templates/static/js/watch/watch-gesture.js"))
check("library modal dialog", 'id="newPlModal" hidden role="dialog"' in read("templates/library.html")
      and "abeOpenDialog(modal" in read("templates/static/js/pages/page-library.js"))
# panic: hidden な dialog で Esc が死なない
panic = read("templates/static/js/pages/panic.js")
check("panic ignores hidden dialog", "el.hidden || el.closest('[hidden]')" in panic)
check("panic still goes login", "PANIC_URL = '/login'" in panic)

about = read("templates/about.html")
check("about v2.41", "v2.41 — 操作性・アクセシビリティ強化パック" in about)
check("about before v2.40", about.index("v2.41") < about.index("v2.40 —"))

# バージョン3か所＋READMEバッジ同期（固定値ではなく一致を確認）
ver = json.loads(read("version.json"))["ver"]
check("core version sync", f'APP_VERSION = "{ver}"' in read("core.py"))
check("pages version sync", f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py"))
check("readme badge sync", f"version-{ver}-blue" in read("README.md"))
check("root readme badge sync",
      f"version-{ver}-blue" in (ROOT.parent / "README.md").read_text(encoding="utf-8"))

# links_data 186件維持
import importlib.util
spec = importlib.util.spec_from_file_location("ld", ROOT / "routers/links_data.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
check("links_data 186", len(m.DISTRIBUTION_LINKS) == 186)

print(f"test_a11y_v241.py: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
