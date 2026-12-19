"""v2.66 回帰テスト：iPhone風の操作感・モーション（owner要望）。

要望（2026-12-19 22:58 JST）「もっと操作感をiphoneの洗練された
デザインやモーションにして／ownerより」。色・レイアウト・再生経路は
変えず、全テーマ共通の土台CSS（default/base.css）だけで効かせる。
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


css = (ROOT / "templates/static/css/default/base.css").read_text()
about = (ROOT / "templates/about.html").read_text()

# バージョン3か所統一
check("version.json 2.66", json.loads((ROOT / "version.json").read_text())["ver"] == "2.66")
check("core APP_VERSION 2.66", 'APP_VERSION = "2.66"' in (ROOT / "core.py").read_text())
check("pages CURRENT_VERSION 2.66",
      'CURRENT_VERSION = "2.66"' in (ROOT / "routers/pages.py").read_text())
check("About v2.66履歴", "v2.66 — iPhone風の操作感・モーション" in about)
check("About v2.65履歴が残る", "v2.65 — 再生開始の高速化" in about)

# iOS風モーションの要素
check("ばねカーブ定義", "--ease-spring: cubic-bezier(0.34, 1.3, 0.64, 1)" in css)
check("iOS減速カーブ定義", "--ease-ios: cubic-bezier(0.32, 0.72, 0, 1)" in css)
check("角丸拡大", "--radius-card-lg: 20px" in css and "--radius-control: 12px" in css)
check("ボタン押下で沈む", "button:not(:disabled):active" in css and "scale(0.96)" in css)
check("サムネイル押下で沈む", ".video-card:active .thumb-wrap" in css)
check("ヘッダーすりガラス", "html body header" in css and "blur(18px) saturate(1.6)" in css)
check("サイドバーすりガラス+ばね", "blur(24px) saturate(1.6)" in css
      and "transition: transform 0.42s var(--ease-ios)" in css)
check("入力フォーカスの光", "0 0 0 4px rgba(var(--accent-rgb), 0.18)" in css)
check("ダイアログpop", "@keyframes abe-ios-pop" in css)
check("タップハイライト無効", "-webkit-tap-highlight-color: transparent" in css)
check("reduced-motionで停止",
      css.count("prefers-reduced-motion: reduce") >= 2 and "animation: none" in css)
# CSSの括弧バランス（壊れたCSSをpushしない）
check("CSS括弧バランス", css.count("{") == css.count("}"))

# 配布リンク186件維持
links = (ROOT / "routers/links_data.py").read_text()
check("配布リンク186件", len(re.findall(r'"url":', links)) == 186)

print("FAILURES:", failures if failures else "none")
sys.exit(1 if failures else 0)
