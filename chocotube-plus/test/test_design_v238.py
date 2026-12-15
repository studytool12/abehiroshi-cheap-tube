"""v2.38 デザイン批評第4弾（画面横断のデザイン言語統一）の回帰テスト。

実行: python3 test/test_design_v238.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
FAIL = []


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


def check(name, cond):
    print(("ok  " if cond else "FAIL"), name)
    if not cond:
        FAIL.append(name)


contact = read("templates/contact.html")
chat = read("templates/chat.html")
about = read("templates/about.html")
index = read("templates/index.html")
links = read("templates/links.html")
base = read("templates/base.html")
global_css = read("templates/static/css/default/global.css")
library_css = read("templates/static/css/default/library.css")

# 1. 問い合わせ: 外部フォーム分離・遅延読み込み・送信先不変
check("contact external details", 'class="contact-external"' in contact)
check("contact iframe lazy data-src", 'data-src="https://docs.google.com/forms/' in contact
      and '<iframe\n      src=' not in contact)
check("contact destination unchanged",
      contact.count("1FAIpQLSdjozOQ4mH-QdhKxro6O8VgRB1EgxSDu_oqcBqDgfOQ5P2bBg") == 3)
check("contact send label", "要望を送信" in contact)
check("contact radius unified", "border-radius: 0;" not in contact)

# 2. チャット: surfaceヘッダー・幅・右寄せ・成人向け警告・保存注記
check("chat topbar surface", "background: var(--surface);" in chat
      and "linear-gradient(135deg, var(--accent-grad-a), var(--accent-grad-b));\n      border-bottom" not in chat)
# 本文・入力欄に加え、後から追加されたチャット検索も同じ1000px軸に乗る
check("chat width 1000", chat.count("max-width: 1000px") >= 2)
check("chat own right", ".msg.own {" in chat and "align-self: flex-end" in chat)
check("chat adult warn", "hasAdultLink" in chat and "成人向けサイトへのリンク" in chat
      and 'href="/contact"' in chat)
check("chat keep note", "最新200件まで保存" in chat)
check("chat bubble width", "max-width: 72%" in chat)

# 3. 概要・更新履歴
check("about jp headings", "このサイトについて" in about and "動画が再生される仕組み" in about
      and "取得できない場合" in about and "プライバシー" in about)
check("about no inner scroll", "max-height: 360px" not in about)
check("about changelog details", "changelog-entry" in about and "details.open = true" in about)
check("about version badge", "about-version-badge" in about and "version-block" not in about)
check("about stale facts removed", "Bot認証（Companion）」が標準" not in about
      and "YouTube Data API を優先" not in about)
check("about v2.38 entry", "v2.38 — 画面のまとまりとブランドの統一" in about)

# 5. ホーム・VIP・カード
check("home hero title", "自分のペースで動画を楽しむ" in index
      and "プライバシー重視の動画プレーヤー" in index)
check("home brand kept small", "abehiroshi-cheap" in index or "site_name" in index)
check("vip solid border", "1px dashed" not in index)
check("card primary accent", "sc-primary" in index and ".shortcut-card.sc-primary" in global_css)
check("card icon no border", ".shortcut-icon-wrap {" in global_css)
check("sidebar footer label", "設定・アカウント" in base)
check("sidebar overlay kept .34", "rgba(0, 0, 0, 0.34)" in global_css)

# 6/7. リンク集・ダウンロード・トレンド
check("links filter", 'id="distFilter"' in links and "applyFilter" in links)
check("links radius", "border-radius: 0;" not in links)
check("links added hidden narrow", ".dist-added { display: none; }" in links)
check("dl card unified", "max-width: 920px" in library_css
      and "body.page-dl .dl-history {" in library_css)
check("live badge small", "border-radius: 4px;" in global_css
      and "padding: 4px 6px;" in global_css)

# バージョン3か所
import json as _json
_ver = _json.loads(read("version.json"))["ver"]
check("version sync", f'APP_VERSION = "{_ver}"' in read("core.py")
      and f'CURRENT_VERSION = "{_ver}"' in read("routers/pages.py"))

print()
if FAIL:
    print(f"{len(FAIL)} FAILURES")
    sys.exit(1)
print("all ok")
