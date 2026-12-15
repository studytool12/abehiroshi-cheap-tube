"""v2.36 デザイン批評 第2・3弾の回帰テスト（静的検証のみ）。

最優先は「種別」重複バグ: switchSourceUI が self/worker/ytapi を
data-search-source にそのまま入れ、CSS の非表示ルール（invidious /
youtubei の2値のみ）が当たらず両方の種別が出ていた。
JS の正規化と CSS の fail-safe の両方で固定する。
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


def test_version_three_places_agree():
    ver = json.loads(read("version.json"))["ver"]
    assert tuple(int(x) for x in ver.split(".")) >= (2, 36)
    assert f'APP_VERSION = "{ver}"' in read("core.py")
    assert f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py")
    assert f"v{ver}" in read("templates/about.html")


def test_shubetsu_duplication_bug_fixed():
    js = read("templates/static/js/pages/page-search.js")
    # JS: youtubei 以外は invidious 系に正規化して属性へ入れる
    assert "source === 'youtubei' ? 'youtubei' : 'invidious'" in js
    # 生の source をそのまま属性に入れる旧コードが残っていない
    assert "setAttribute('data-search-source', source)" not in js
    # CSS: 未知値でも youtubei 用は隠れる（fail-safe）
    css = read("templates/static/css/default/search.css")
    assert ('.filter-bar:not([data-search-source="youtubei"]) '
            '.filter-group[data-source="youtubei"] { display: none; }') in css
    assert ('.filter-bar[data-search-source="youtubei"] '
            '.filter-group[data-source="invidious"] { display: none; }') in css
    # 旧ルール（invidious のときだけ隠す）は残っていない
    assert '[data-search-source="invidious"] .filter-group' not in css
    # 種別セレクトは2つ存在する前提（ソース別）
    html = read("templates/search.html")
    assert 'id="typeSelect"' in html and 'id="yjFilterSelect"' in html


def test_shorts_shelf_state_separation():
    comp = read("templates/static/js/core/components.js")
    # 読み込み中・0件では件数を出さない
    assert "loading = false" in comp
    assert "loading || !shorts.length ? ' hidden' : ''" in comp
    js = read("templates/static/js/pages/page-search.js")
    assert "createShortsShelf([], { searchQuery: q, loading: true })" in js
    assert "ショートを検索中..." in js
    assert "ショートは見つかりませんでした" in js
    assert "ショートを取得できませんでした" in js
    assert "shorts-retry-btn" in js
    assert "shorts-shelf--empty" in js
    css = read("templates/static/css/default/search.css")
    assert ".shorts-shelf--empty .shorts-shelf-scroll" in css


def test_filter_spacing_and_chips():
    css = read("templates/static/css/default/search.css")
    assert "gap: 12px 16px" in css          # 項目間16・行間12
    assert "gap: 12px;\n}" in css           # 段の間隔
    assert ".filter-chips" in css and ".filter-chip-clear" in css
    html = read("templates/search.html")
    assert 'id="filterChips"' in html
    js = read("templates/static/js/pages/page-search.js")
    assert "function renderFilterChips()" in js
    assert "すべて解除" in js
    # 機能チェックも即時反映（他フィルターと統一）
    assert "_featuresTimer" in js


def test_search_card_density():
    css = read("templates/static/css/default/search.css")
    grid = css.split(".video-grid--cards {")[1].split("}")[0]
    assert "repeat(3, minmax(0, 1fr))" in grid
    assert "gap: 16px" in grid
    assert ".video-grid--cards .card-title { font-size: 1rem" in css
    assert ".video-grid--cards .card-meta { font-size: 0.875rem" in css
    # Pro テーマの旧・横1列がグリッドを打ち消していない
    pro = read("templates/static/css/pro/search.css")
    assert "grid-template-columns: 1fr" not in pro
    assert "flex: 0 0 320px" not in pro


def test_home_vip_separation_and_locked():
    html = read("templates/index.html")
    assert 'id="vipLockedBox"' in html
    assert "VIP機能：URLから動画を開く" in html
    assert "VIP限定" in html
    assert "動画を開く" in html
    assert "margin: 24px auto 0" in html     # 検索との間隔
    assert "text-align: left" in html        # 告知左寄せ
    js = read("templates/static/js/pages/page-home.js")
    assert "vipLockedBox" in js and "judged" in js
    css = read("templates/static/css/default/global.css")
    assert ".shortcut-icon-wrap {\n  width: 56px;" in css
    assert "margin-bottom: 12px" in css
    assert "margin-bottom: 6px" in css


def test_dl_empty_state_and_form_card():
    css = read("templates/static/css/default/library.css")
    assert "max-width: 760px" in css
    assert "padding: 56px 24px 64px" in css
    assert "gap: 12px" in css
    html = read("templates/dl.html")
    assert "ここに解析した動画とダウンロード履歴が表示されます" in html
    assert "URLを貼り付けて「解析」を押すと" in html


def test_browse_mode_cards():
    html = read("templates/browse.html")
    assert "browse-modes" in html and html.count("browse-mode-card") >= 2
    assert "向いている用途" in html and "利用条件" in html
    assert "このページを開く" in html and "ブラウザを開く" in html
    assert "空欄でも開けます" not in html
    assert html.count("対応範囲") >= 2
    # 既存のフォームIDは維持（JS配線を壊さない）
    for marker in ['id="webProxyForm"', 'id="webProxyBtn"',
                   'id="browseUrlForm"', 'id="browseUrlBtn"',
                   'id="webProxyState"']:
        assert marker in html, marker


def test_sidebar_and_access_counter():
    base = read("templates/base.html")
    assert "累計アクセス" in base and "TOTAL ACCESS" not in base
    assert 'aria-label="再読み込み"' in base
    assert "nav.scrollTop = 0" in base       # 開くたび先頭へ
    css = read("templates/static/css/default/global.css")
    assert "background: rgba(0, 0, 0, 0.34)" in css
    assert "scrollbar-width: thin" in css
    assert "margin-left: 16px" in css        # ナビとユーティリティの間
    assert "box-shadow: inset 0 -3px 0 var(--accent)" in css
    pro = read("templates/static/css/pro/global.css")
    assert "rgba(0, 0, 0, 0.65)" not in pro  # Proだけ濃かった是正
    assert "rgba(0, 0, 0, 0.34)" in pro


def _lum(hex_color):
    h = hex_color.lstrip("#")
    rgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    rgb = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
           for c in rgb]
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def _contrast(a, b):
    hi, lo = sorted([_lum(a), _lum(b)], reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def test_all_themes_text_contrast_aa():
    # 4テーマ共通: 本文・補助・リンク色が背景で AA 以上
    for theme in ["pro", "midnight", "graphite", "ember"]:
        css = read(f"templates/static/css/{theme}/base.css")
        vars_ = dict(re.findall(
            r"--(bg|text|muted|accent|accent-bright):\s*(#[0-9a-fA-F]{6})", css))
        for fg in ["text", "muted", "accent", "accent-bright"]:
            assert _contrast(vars_[fg], vars_["bg"]) >= 4.5, (theme, fg)
