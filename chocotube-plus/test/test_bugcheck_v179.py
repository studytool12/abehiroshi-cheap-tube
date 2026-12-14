"""v1.79 バグチェック回帰テスト。

帯域集計の経路別内訳（by_path）がランダムURLで無制限に増えないこと。
未認証・ブロック中の応答も数えるため、走査でキーが残り続けると
メモリとKV保存ペイロードが膨らみ、64文字超キーは再読込時に捨てられて
集計がずれる。上限超過・長キーは "_other" に集約されること。

実行: python3 test/test_bugcheck_v179.py
"""

import os
import sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)
os.chdir(ROOT)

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


import main  # noqa: E402

g = main._bandwidth_group

check("root", g("/", {}) == "/")
check("two segments", g("/watch/abc/def", {}) == "watch/abc")
check("api group", g("/api/yt/search", {}) == "api/yt")
check("api bare", g("/api/", {}) == "api")
check("long key to other", g("/" + "a" * 100 + "/x", {}) == "_other")
check("64 char key kept", g("/" + "a" * 64, {}) == "a" * 64)
check("65 char key to other", g("/" + "a" * 65, {}) == "_other")

# 上限: 新規キーは上限で止まり、既存キーは上限後もそのまま使える
by_path = {}
for i in range(500):
    key = g(f"/scan{i}/x", by_path)
    by_path.setdefault(key, {"bytes": 0, "requests": 0})
check("group count capped", len(by_path) <= main._BANDWIDTH_GROUP_MAX + 1)
check("overflow aggregated", "_other" in by_path)
check("existing group kept after cap", g("/scan0/x", by_path) == "scan0/x")
check("new group after cap is other", g("/brand-new/x", by_path) == "_other")

# バージョン3か所一致
import json  # noqa: E402

import core  # noqa: E402
from routers import pages  # noqa: E402

with open(os.path.join(ROOT, "version.json"), encoding="utf-8") as f:
    ver = json.load(f)["ver"]
check("version sync", ver == core.APP_VERSION == pages.CURRENT_VERSION == "1.79")

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
