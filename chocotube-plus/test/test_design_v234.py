"""v2.34 デザイン批評反映の回帰テスト（静的検証のみ・ネットワーク不要）。"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


def test_version_three_places_agree():
    ver = json.loads(read("version.json"))["ver"]
    assert tuple(int(x) for x in ver.split(".")) >= (2, 34)
    assert f'APP_VERSION = "{ver}"' in read("core.py")
    assert f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py")
    assert f"v{ver}" in read("templates/about.html")


def test_search_grid():
    css = read("templates/static/css/default/search.css")
    assert ".video-grid--cards" in css
    assert "grid-template-columns: repeat(3, minmax(0, 1fr))" in css
    assert "max-width: 1440px" in css
    # iPad縦2列・狭い画面1列
    assert "@media (max-width: 1023px)" in css
    assert "@media (max-width: 640px)" in css
    # カード密度設定を尊重（compact 4列 / large 2列）
    assert 'html[data-density="compact"] .video-grid--cards' in css
    assert 'html[data-density="large"] .video-grid--cards' in css
    for tpl in ["templates/search.html", "templates/trending.html",
                "templates/hashtag.html", "templates/subscriptions.html"]:
        assert "video-grid--cards" in read(tpl), tpl
    # ライブラリの行リストは従来通り（グリッド化しない）
    assert "video-grid--cards" not in read("templates/library.html")


def test_filter_two_rows_and_source_switch():
    html = read("templates/search.html")
    assert "filter-row--main" in html and "filter-row--sub" in html
    assert 'id="filterCollapseBtn"' in html
    # 1段目: 並び順・投稿日・長さ・種別 / 2段目: 地域・機能・プリセット
    main = html.split("filter-row--main")[1].split("filter-row--sub")[0]
    sub = html.split("filter-row--sub")[1]
    for marker in ["sortSelect", "dateSelect", "durationSelect", "typeSelect"]:
        assert marker in main, marker
    for marker in ["regionSelect", "featuresToggle", "presetAnime"]:
        assert marker in sub, marker
    # 種別2つはソース別で片方だけ表示（v2.36でfail-safe化。
    # self/worker時に両方出るバグがあったため旧ルールは廃止）
    css = read("templates/static/css/default/search.css")
    assert '.filter-bar:not([data-search-source="youtubei"]) .filter-group[data-source="youtubei"]' in css
    assert '[data-search-source="youtubei"] .filter-group[data-source="invidious"]' in css
    assert "min-height: 44px" in css  # フィルター操作部


def test_home_cards_six_no_all_features():
    html = read("templates/index.html")
    for href in ["/library", "/dl", "/tool", "/chat", "/settings", "/browse"]:
        assert f'href="{href}"' in html
    assert "すべての機能" not in html  # v2.00で削除済み・復活させない
    css = read("templates/static/css/default/global.css")
    assert "min-height: 152px" in css
    assert "grid-template-columns: repeat(3, 1fr)" in css
    assert "max-width: 720px" in css  # ホーム検索


def test_sidebar_groups_and_header_labels():
    base = read("templates/base.html")
    for label in ["動画を見る", "ライブラリ", "ブラウザ・チャット", "その他", "設定・情報"]:
        assert f'class="sidebar-group-label">{label}<' in base, label
    assert base.count("header-shortcut-label") == 5
    css = read("templates/static/css/default/global.css")
    assert "width: min(340px, 85vw)" in css
    assert "box-shadow: inset 3px 0 0 var(--accent)" in css  # 現在地の左線
    # オーバーレイは v2.36 でさらに弱めて .34
    assert "background: rgba(0, 0, 0, 0.34)" in css


def _lum(hex_color):
    h = hex_color.lstrip("#")
    rgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    rgb = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def _contrast(a, b):
    hi, lo = sorted([_lum(a), _lum(b)], reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def test_graphite_palette_contrast_aa():
    css = read("templates/static/css/graphite/base.css")
    vars_ = dict(re.findall(r"--(bg|surface|surface2|text|muted|accent|border):\s*(#[0-9a-fA-F]{6})", css))
    assert vars_["bg"] == "#101216" and vars_["surface"] == "#1b1f27"
    assert vars_["surface2"] == "#242a34" and vars_["border"] == "#343b46"
    for fg in ["text", "muted", "accent"]:
        for bg in ["bg", "surface", "surface2"]:
            assert _contrast(vars_[fg], vars_[bg]) >= 4.5, (fg, bg)


def test_card_title_no_underline():
    css = read("templates/static/css/default/global.css")
    title = css.split(".card-title {")[1].split("}")[0]
    assert "text-decoration: none" in title
    assert "font-size: 1.0625rem" in title
