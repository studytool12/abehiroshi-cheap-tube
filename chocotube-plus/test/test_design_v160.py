"""v1.60 デザイン統一（外部批評対応）の回帰テスト。

検証すること:
- 土台CSS（default/）に固定ティールが残っていない
  （壁紙時のコントラスト確保用の固定色と、ソース別バッジの色分けは例外）
- 角丸トークンが定義され、主要コンポーネントがトークン経由になっている
- ヘッダーのショートカットが整理され、ホームで検索バーが二重にならない
- ライブラリの新着フィード重複が解消され、登録チャンネルページへ集約されている
- publishedText の日本語化（formatPublishedText）が効く
- チャット画面がテーマ追随のダーク配色になっている
- 設定タブが途中改行しない（nowrap）

実行: python3 test/test_design_v160.py
"""

import os
import re
import subprocess
import sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
passed = 0
failed = 0


def check(name, cond):
    global passed, failed
    if cond:
        passed += 1
        print(f"PASS {name}")
    else:
        failed += 1
        print(f"FAIL {name}")


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


TEAL = re.compile(
    r"#0d9488|#0ea5a4|#14b8a6|#2dd4bf|#5eead4|#0f766e|#134e4a"
    r"|13,\s*148,\s*136|14,\s*165,\s*164|20,\s*184,\s*166|45,\s*212,\s*191",
    re.IGNORECASE,
)

# --- 固定ティールの残存チェック（例外行を除く） ---
# 例外: 壁紙時（has-wallpaper）の固定色、shorts のソース別バッジ、
# var() のフォールバック値、コメント行
allowed_markers = ("has-wallpaper", "--wp-", "shorts-source-", "var(--", "/*", "*")
offenders = []
css_dir = os.path.join(ROOT, "templates/static/css/default")
for name in sorted(os.listdir(css_dir)):
    if not name.endswith(".css"):
        continue
    lines = read(f"templates/static/css/default/{name}").splitlines()
    for lineno, line in enumerate(lines, 1):
        if not TEAL.search(line):
            continue
        # 変数定義（:root のテーマ既定値）は土台として正当
        if re.match(r"\s*--[a-z0-9-]+:", line):
            continue
        if any(m in line for m in allowed_markers):
            continue
        # 壁紙時ルール（セレクタが数行前にある）の固定色は例外
        context = "\n".join(lines[max(0, lineno - 5):lineno])
        if "has-wallpaper" in context:
            continue
        offenders.append(f"{name}:{lineno}: {line.strip()}")
check("土台CSSに固定ティールが残っていない", not offenders)
for o in offenders:
    print("   ", o)

# base.css の :root 自体は pro 相当のダーク変数（テーマが上書きする土台）
base_css = read("templates/static/css/default/base.css")
check("土台CSSの背景がダーク", "--bg: #0b1514;" in base_css)
check("角丸トークンが定義されている",
      all(t in base_css for t in
          ("--radius-pill:", "--radius-card-lg:", "--radius-card:",
           "--radius-control:", "--radius-small:")))
check("--on-accent が定義されている", "--on-accent:" in base_css)

for theme in ("pro", "midnight", "graphite", "ember"):
    css = read(f"templates/static/css/{theme}/base.css")
    check(f"{theme} テーマに --on-accent がある", "--on-accent:" in css)

# --- ヘッダー整理・検索バー二重解消 ---
base_html = read("templates/base.html")
shortcuts = re.findall(r'class="header-shortcut(?:\{|")', base_html)
check("ヘッダーのショートカットは5個以下", 0 < len(shortcuts) <= 5)
check("サイドバーには全導線が残っている",
      all(f'href="{p}" class="sidebar-nav-link' in base_html
          for p in ("/trending", "/library", "/subscriptions", "/chat",
                    "/dl", "/links", "/settings")))
global_css = read("templates/static/css/default/global.css")
check("ホームではヘッダー検索バーを出さない",
      "body.page-home .search-wrapper { display: none; }" in global_css)

# --- ライブラリ重複解消 ---
library_html = read("templates/library.html")
library_js = read("templates/static/js/pages/page-library.js")
check("ライブラリに新着フィードの重複描画がない",
      "subsFreshGrid" not in library_html and "renderSubsFresh" not in library_js)
check("ライブラリから登録チャンネルページへの導線がある",
      'href="/subscriptions"' in library_html)

# --- publishedText 日本語化 ---
utils_js = read("templates/static/js/core/utils.js")
check("formatPublishedText が定義されている", "function formatPublishedText" in utils_js)
node = subprocess.run(
    ["node", "-e", """
const fs = require('fs');
const src = fs.readFileSync(process.argv[1], 'utf8');
const m = src.match(/function formatPublishedText[\\s\\S]*?\\n}\\n/);
eval(m[0]);
const cases = {
  '0 seconds ago': 'ライブ配信中',
  '5 minutes ago': '5分前',
  '2 days ago': '2日前',
  'Streamed 3 days ago': '3日前に配信',
  '3日前': '3日前',
};
for (const [input, expected] of Object.entries(cases)) {
  const got = formatPublishedText(input);
  if (got !== expected) { console.error(input, '->', got, 'expected', expected); process.exit(1); }
}
console.log('ok');
""", os.path.join(ROOT, "templates/static/js/core/utils.js")],
    capture_output=True, text=True, timeout=30)
check("formatPublishedText の変換が正しい", node.returncode == 0)
if node.returncode != 0:
    print("   ", node.stderr.strip()[:300])

# --- チャット画面のダークテーマ追随 ---
chat_html = read("templates/chat.html")
check("チャットがテーマ（ui-theme）を読む", "ui-theme" in chat_html)
check("チャットの背景が白固定でない", "--bg: #f2f7f6" not in chat_html)

# --- 設定タブの途中改行防止 ---
settings_css = read("templates/static/css/default/settings.css")
tab_rule = re.search(r"\.settings-tab\s*\{([^}]*)\}", settings_css)
check("設定タブが nowrap", bool(tab_rule) and "white-space: nowrap" in tab_rule.group(1))

# --- 表記統一 ---
index_html = read("templates/index.html")
check("Youtube 表記揺れがない", "Youtube" not in index_html)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
