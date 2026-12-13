"""v1.70 デザイン批評反映の回帰テスト（静的検証のみ・ネットワーク不要）。"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


def test_version_three_places_agree():
    ver = json.loads(read("version.json"))["ver"]
    assert tuple(int(x) for x in ver.split(".")) >= (1, 70)
    assert f'APP_VERSION = "{ver}"' in read("core.py")
    assert f'CURRENT_VERSION = "{ver}"' in read("routers/pages.py")
    assert f"v{ver}" in read("templates/about.html")


def test_home_primary_cards_and_all_features():
    html = read("templates/index.html")
    # 主要6枚は常時表示、概要・配布リンクは「すべての機能」側（DOMには残る）
    assert html.count("shortcut-secondary") >= 2
    assert 'id="allFeaturesBtn"' in html and 'aria-expanded="false"' in html
    for href in ["/library", "/dl", "/tool", "/chat", "/settings", "/about", "/links"]:
        assert f'href="{href}"' in html
    assert 'id="blankOpenBtn"' in html
    # 説明文の省略記号切りをやめ、短い文言にした
    assert "各種YouTube&Game" not in html
    assert "text-overflow: ellipsis" not in html.split(".all-features-btn")[0].split("カード説明")[-1]
    assert "-webkit-line-clamp: 2" in html


def test_touch_targets_and_hero():
    css = read("templates/static/css/default/global.css")
    assert "min-height: 56px" in css          # ホーム検索欄
    assert "min-width: 96px" in css           # 検索ボタン
    assert css.count("width: 44px") >= 3      # ハンバーガー/ヘッダー/閉じる等
    assert "max-width: 1120px" in css         # ホーム最大幅
    assert "max-width: 680px" in css          # 検索最大幅
    assert "padding: 24px 1rem 32px" in css   # ヒーロー余白
    assert "gap: 16px" in css                 # カード間隔
    assert ".shortcut-card:active" in css
    assert "env(safe-area-inset-bottom)" in css
    assert "font-size: 0.875rem" in css       # カード説明14px


def test_vip_and_announcement():
    html = read("templates/index.html")
    assert 'class="vip-badge">VIP<' in html
    assert 'id="vipUrlBox" hidden' in html    # 非VIPには出さない既存仕様を維持
    assert "max-width: 960px" in html         # お知らせ
    assert 'id="announcementClose"' in html
    assert "width: 44px" in html and "height: 44px" in html


def test_access_counter_is_chip():
    css = read("templates/static/css/default/global.css")
    base = read("templates/base.html")
    assert "min-height: 52px" in css
    assert "boxW = 58" not in base            # 旧・巨大数字に戻らない
    assert "viewport-fit=cover" in base


def test_proxy_browser_chrome():
    page = read("proxy-service/static/page.html")
    assert "min-height:48px" in page          # タブ列
    assert "min-height:56px" in page          # アドレスバー列
    assert "min-height:44px" in page          # ブックマーク列・ボタン
    assert "min-width:120px" in page and "max-width:220px" in page
    assert "inset 0 -3px 0 var(--accent)" in page
    assert "#loadBar { height:2px" in page
    assert "env(safe-area-inset-bottom)" in page
    assert "viewport-fit=cover" in page


def _lum(hex_color):
    h = hex_color.lstrip("#")
    rgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    rgb = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def _contrast(a, b):
    hi, lo = sorted([_lum(a), _lum(b)], reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def test_theme_contrast_aa():
    # 提案色へ変えなくても現行4テーマがAA（通常文字4.5:1）を満たすことを固定する
    for theme in ["pro", "midnight", "graphite", "ember"]:
        css = read(f"templates/static/css/{theme}/base.css")
        vars_ = dict(re.findall(r"--(bg|text|muted|accent):\s*(#[0-9a-fA-F]{6})", css))
        assert _contrast(vars_["text"], vars_["bg"]) >= 4.5, theme
        assert _contrast(vars_["muted"], vars_["bg"]) >= 4.5, theme
        assert _contrast(vars_["accent"], vars_["bg"]) >= 4.5, theme


def test_links_data_186():
    src = read("routers/links_data.py")
    assert src.count('"url"') == 186 or len(re.findall(r"https?://", src)) >= 186
