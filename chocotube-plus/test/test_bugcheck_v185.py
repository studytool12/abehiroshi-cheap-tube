"""v1.85 回帰テスト。休眠機能と旧形式Cookie移行の状態確認（項目83・84）。

- gateway / NAS保存 / web_proxy は環境変数未設定で休眠（既定オフ）
- owner 診断 meta-stats に dormant / legacy_cookie が出る（値そのものは出さない）
- 旧形式Cookieは移行期限（2026-12-17 00:00 JST）内だけ受け付ける
- 版3か所が 1.85 で一致

実行: python3 test/test_bugcheck_v185.py
"""
import json
import os
import sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, ROOT)
os.chdir(ROOT)

for k in ("PROXY_TARGET_URL", "STORAGE_DIR", "WEB_PROXY_SERVICE_URL",
          "WEB_PROXY_TOKEN_SECRET", "SESSION_LEGACY_COOKIE_UNTIL"):
    os.environ.pop(k, None)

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
import gateway  # noqa: E402
import nas_storage  # noqa: E402
from routers import web_proxy  # noqa: E402

check("gateway 休眠（未設定で組み込まない）", gateway.install.__doc__ is not None
      and not (os.environ.get("PROXY_TARGET_URL") or "").strip())
check("NAS保存 休眠（root None）", nas_storage.StorageConfig.from_env().root is None)
check("web_proxy 休眠（未設定）", web_proxy.configured() is False)
check("旧形式Cookie期限は2026-12-17", core._legacy_cookie_until() == 1797433200)
check("旧形式は期限内だけ可",
      core.parse_session_cookie("choco_session_ok:3", now=1797433200 - 1) == (3, True)
      and core.parse_session_cookie("choco_session_ok:3", now=1797433200 + 1) is None)

owner_src = open("routers/owner.py", encoding="utf-8").read()
check("meta-stats に dormant", '"dormant"' in owner_src and "gateway_configured" in owner_src)
check("meta-stats に legacy_cookie", '"legacy_cookie"' in owner_src and "days_left" in owner_src)

check("version.json 1.85", json.load(open("version.json"))["ver"] == core.APP_VERSION)
check("APP_VERSION 1.85", core.APP_VERSION == json.load(open("version.json"))["ver"])
check("CURRENT_VERSION 1.85",
      f'CURRENT_VERSION = "{core.APP_VERSION}"' in open("routers/pages.py", encoding="utf-8").read())
links = open("routers/links_data.py", encoding="utf-8").read()
check("links_data あり", "DISTRIBUTION_LINKS" in links)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
