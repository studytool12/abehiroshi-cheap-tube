"""v1.80 バグチェック回帰テスト。

Brotli 圧縮の可否判定が Accept-Encoding の部分文字列一致だったため、
"br;q=0"（明示的な拒否）でも br 圧縮して読めない応答を返していた。
トークン単位＋q 値で判定すること。

実行: python3 test/test_bugcheck_v180.py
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

a = main._accepts_brotli

check("plain br", a("br") is True)
check("gzip, deflate, br", a("gzip, deflate, br") is True)
check("br with q", a("gzip, br;q=0.8") is True)
check("br q=1.0", a("br;q=1.0") is True)
check("br rejected q=0", a("gzip, br;q=0") is False)
check("br rejected q=0.0", a("br;q=0.0") is False)
check("br rejected spaced", a("br ; q=0") is False)
check("brotli token is not br", a("brotli") is False)
check("xbr token is not br", a("xbr, gzip") is False)
check("gzip only", a("gzip, deflate") is False)
check("empty", a("") is False)
check("uppercase BR", a("BR") is True)
check("broken q treated as no", a("br;q=abc") is False)

# バージョン3か所一致
import json  # noqa: E402

import core  # noqa: E402
from routers import pages  # noqa: E402

with open(os.path.join(ROOT, "version.json"), encoding="utf-8") as f:
    file_ver = json.load(f)["ver"]
check("version 3 places agree",
      file_ver == core.APP_VERSION == pages.CURRENT_VERSION)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
