"""v2.67 回帰テスト：iPhone感の大規模アップデート（iOSデザイン言語）。

owner指示（2026-12-20 00:22 JST）「足りないねiPhone感が 大規模アプデしとけ」。
全テーマ共通の iOS レイヤー（default/ios.css + core/ios.js + base.html の
タブバー）で効かせ、機能・再生経路・認証・色テーマは変えない。
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
failures = []


def check(name, cond):
    print(("PASS" if cond else "FAIL"), name)
    if not cond:
        failures.append(name)


ios_css = (ROOT / "templates/static/css/default/ios.css").read_text()
ios_js = (ROOT / "templates/static/js/core/ios.js").read_text()
base = (ROOT / "templates/base.html").read_text()
chat = (ROOT / "templates/chat.html").read_text()
about = (ROOT / "templates/about.html").read_text()

# バージョン3か所統一
check("version.json 2.68", json.loads((ROOT / "version.json").read_text())["ver"] == "2.68")
check("core APP_VERSION 2.68", 'APP_VERSION = "2.68"' in (ROOT / "core.py").read_text())
check("pages CURRENT_VERSION 2.68",
      'CURRENT_VERSION = "2.68"' in (ROOT / "routers/pages.py").read_text())
check("About v2.67履歴", "v2.67 — iPhone感の大規模アップデート" in about)
check("About v2.68履歴", "v2.68 — iPhone感の仕上げ" in about)
check("About v2.67履歴が残る", "v2.67 — iPhone感の大規模アップデート" in about)
check("About v2.66履歴が残る", "v2.66 — iPhone風の操作感・モーション" in about)

# iOSレイヤーの配線：全テーマCSSの後に読み、テーマ切替でも末尾へ戻す
check("ios.css読み込み", 'href="/static/css/default/ios.css?v={{ static_ver }}" data-ios-layer="1"' in base)
check("テーマ切替でios.cssを末尾へ",
      "querySelector('link[data-ios-layer]')" in base
      and "document.head.appendChild(iosLink)" in base)
check("ios.js読み込み", "/static/js/core/ios.js?v={{ static_ver }}" in base)

# タブバー（モバイル下部ナビ）
check("タブバー markup", 'class="ios-tabbar"' in base
      and base.count('class="ios-tab') >= 5)
for href in ('href="/"', 'href="/trending"', 'href="/subscriptions"',
             'href="/chat"', 'href="/library"'):
    check("タブバー遷移先 " + href, href in base)
check("タブバーはモバイルのみ",
      "@media (max-width: 820px)" in ios_css and ".ios-tabbar" in ios_css)

# iOSデザイン言語の要素
check("SF系フォント", "-apple-system" in ios_css and '"SF Pro Text"' in ios_css)
check("タイポグラフィ階層", "--ios-large-title: 2.125rem" in ios_css
      and "--ios-footnote: 0.8125rem" in ios_css)
check("ナビバー境界線はスクロール後", "header.ios-scrolled" in ios_css
      and "ios-scrolled" in ios_js)
check("検索キャンセル", ".ios-search-cancel" in ios_css
      and "ios-searching" in ios_js)
check("セグメンテッドコントロール", ".settings-tabs" in ios_css
      and ".category-tab.active" in ios_css)
check("inset groupedリスト", ".sidebar-nav-link::after" in ios_css
      and ".dist-list" in ios_css)
check("緑のスイッチ", "--ios-green: #30d158" in ios_css
      and "input:checked + .settings-toggle-track" in ios_css)
check("シート（グラバー付き）", "@keyframes ios-sheet-in" in ios_css
      and ".abe-dialog::before" in ios_css)
check("出現アニメーション", "@keyframes ios-rise-in" in ios_css
      and "IntersectionObserver" in ios_js)
check("遷移フェード", ".ios-leaving" in ios_css and "ios-leaving" in ios_js)
check("reduced-motionで停止", "prefers-reduced-motion: reduce" in ios_css
      and "prefers-reduced-motion: reduce" in ios_js)
check("CSS括弧バランス", ios_css.count("{") == ios_css.count("}"))
check("JS括弧バランス", ios_js.count("{") == ios_js.count("}"))

# チャット（独立ページ）もiOS化。ログイン（Googla）は触らない
check("チャット吹き出しiOS化", "chat-msg-in" in chat and "border-radius: 20px" in chat)
login = (ROOT / "templates/login.html").read_text()
check("Googlaカモフラージュ維持", "Googlə" in login and "ios.css" not in login)

# v2.68 残り画面
check("関連カードiOS化", ".related-card" in ios_css and ".related-thumb-wrap" in ios_css)
check("再生設定パネルすりガラス", ".pbset-panel.pbset-visible" in ios_css)
check("ライブラリモーダルシート", ".lib-modal" in ios_css)
check("ショート操作ボタン", ".sf-action-btn" in ios_css)

# 配布リンク186件維持
links = (ROOT / "routers/links_data.py").read_text()
check("配布リンク186件", len(re.findall(r'"url":', links)) == 186)

print("FAILURES:", failures if failures else "none")
sys.exit(1 if failures else 0)
