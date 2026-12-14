"""v1.84 回帰テスト。要望によるレベル表示名「プレミアム」→「SVIP」改名。

内部キー（premium / level 2 / tier）は不変で、表示名だけを変える。
改名前の sessionStorage キャッシュ（plan='プレミアム'）でも
SVIP限定機能の判定が落ちないよう JS 側に互換を残した。

実行: python3 test/test_bugcheck_v184.py
"""
import json
import os
import sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)
os.chdir(ROOT)

passed = failed = 0


def check(name, cond):
    global passed, failed
    if cond:
        passed += 1
        print(f"PASS {name}")
    else:
        failed += 1
        print(f"FAIL {name}")


import core  # noqa: E402
from routers import pages, users  # noqa: E402

# バージョン3か所一致
with open("version.json", encoding="utf-8") as f:
    file_ver = json.load(f)["ver"]
check("version sync", file_ver == core.APP_VERSION == pages.CURRENT_VERSION)

# 表示名は SVIP、内部キー・仕様は不変
check("level2 name SVIP", users.level_name(2) == "SVIP")
check("level2 key premium unchanged", users.LEVELS[2]["key"] == "premium")
check("tier premium unchanged", users.tier_for_level(2) == "premium")
check("plan_name personal SVIP", users.plan_name("vip", {"level": 2}) == "SVIP")
check("plan_name shared VIP", users.plan_name("vip", {"level": 0}) == "VIP")
check("plan_name general", users.plan_name(None, None) == "一般")
check("plan_name owner", users.plan_name("owner", None) == "owner")
spec = users.spec_for_tier("premium")
check("SVIP spec unchanged",
      spec["dl_daily_limit"] == 30 and spec["view_daily_limit"] is None
      and spec["max_height"] is None and spec["route_select"] is True)

# 表示ファイルに旧名が残っていない（Aboutの改名告知とJS互換判定を除く）
for path in ["templates/browse.html", "templates/settings.html",
             "templates/watch.html", "proxy-service/static/page.html"]:
    with open(path, encoding="utf-8") as f:
        check(f"no old name in {path}", "プレミアム" not in f.read())

# JS: SVIP判定＋改名前キャッシュ互換
with open("templates/static/js/core/utils.js", encoding="utf-8") as f:
    utils = f.read()
check("utils SVIP + legacy compat",
      "plan === 'SVIP'" in utils and "plan === 'プレミアム'" in utils)
with open("templates/static/js/watch/watch-pbset.js", encoding="utf-8") as f:
    pbset = f.read()
check("pbset SVIP + legacy compat",
      "'SVIP'" in pbset and "'プレミアム'" in pbset)
with open("templates/static/js/pages/page-settings.js", encoding="utf-8") as f:
    settings_js = f.read()
check("settings level names SVIP", "2: 'SVIP'" in settings_js)

# About に改名告知がある
with open("templates/about.html", encoding="utf-8") as f:
    about = f.read()
check("about changelog v1.84 SVIP", "v1.84" in about and "SVIP" in about)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
