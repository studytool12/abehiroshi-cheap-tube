"""v1.74 ホーム画面アイコン変更＋禁止マーク復元のテスト。

実行: python3 test/test_icons_v174.py
"""

import json
import os
import struct
import sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)

PASSED = []
FAILED = []


def check(name, cond):
    (PASSED if cond else FAILED).append(name)
    print(("PASS " if cond else "FAIL ") + name)


def png_size(path):
    with open(path, "rb") as f:
        head = f.read(24)
    assert head[:8] == b"\x89PNG\r\n\x1a\n"
    return struct.unpack(">II", head[16:24])


static = os.path.join(ROOT, "templates", "static")
for name, size in [("icon-180.png", 180), ("icon-192.png", 192), ("icon-512.png", 512)]:
    p = os.path.join(static, name)
    check(f"{name} が {size}x{size} で存在する",
          os.path.exists(p) and png_size(p) == (size, size)
          and os.path.getsize(p) < 200_000)

ico = open(os.path.join(static, "favicon.ico"), "rb").read()
check("favicon.ico がICO形式で複数サイズ入り",
      ico[:4] == b"\x00\x00\x01\x00" and struct.unpack("<H", ico[4:6])[0] >= 3)

manifest = json.load(open(os.path.join(static, "manifest.json")))
srcs = {i["sizes"]: i["src"] for i in manifest["icons"]}
check("manifest に192/512/180アイコンがありバージョン付き",
      set(srcs) == {"192x192", "512x512", "180x180"}
      and all("?v=" in s for s in srcs.values()))

for tpl in ["base.html", "login.html"]:
    html = open(os.path.join(ROOT, "templates", tpl)).read()
    check(f"{tpl} のアイコン参照にバージョンクエリが付く",
          "/static/icon-180.png?v={{ static_ver }}" in html
          and "/static/favicon.ico?v={{ static_ver }}" in html
          and "/static/manifest.json?v={{ static_ver }}" in html)

core_src = open(os.path.join(ROOT, "core.py")).read()
check("static_ver のハッシュにアイコン類が含まれる",
      'glob("*.png")' in core_src and 'glob("*.ico")' in core_src)

main_src = open(os.path.join(ROOT, "main.py")).read()
check("ブロック画面は禁止マークSVGで、プリン画像は残っていない",
      'aria-label="アクセス禁止"' in main_src
      and "プリン" not in main_src
      and "Degital Λrts" in main_src
      and "<h1>このWebサイトへのアクセスが禁止されています。</h1>" in main_src)

print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
sys.exit(1 if FAILED else 0)
