"""v1.82 バグチェック回帰テスト。

Worker の videoinfo キャッシュ補充が旧・無署名Cookie依存で、
2026-12-17 の移行期限後に 401 になって止まる問題の修正。
/api/videoinfo/{id} を公開メタデータ化（形式URL除去済み）し、
未認証ミスに IP レート制限、Worker 循環回避ヘッダーを入れた。

実行: python3 test/test_bugcheck_v182.py
"""
import asyncio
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


import main  # noqa: E402
import core  # noqa: E402
from routers import pages  # noqa: E402
from routers.videos import watch  # noqa: E402

r = main._PUBLIC_VIDEOINFO_RE
check("videoinfo public", bool(r.match("/api/videoinfo/dQw4w9WgXcQ")))
check("videoinfo short id not public", not r.match("/api/videoinfo/abc"))
check("videoinfo extra path not public", not r.match("/api/videoinfo/dQw4w9WgXcQ/extra"))
check("other api not public", not r.match("/api/download/dQw4w9WgXcQ"))
check("dead const removed main", not hasattr(main, "AUTH_COOKIE_VALUE"))
check("dead const removed pages", not hasattr(pages, "AUTH_COOKIE_VALUE"))

# レート制限: 100回まで可、101回目で制限、ウィンドウ経過でリセット
watch._VIDEOINFO_RATE.clear()
res = [watch._videoinfo_rate_limited("203.0.113.1", now=1000.0) for _ in range(101)]
check("rate 100 ok", not any(res[:100]))
check("rate 101 limited", res[100] is True)
check("rate window reset", watch._videoinfo_rate_limited("203.0.113.1", now=1061.0) is False)
check("rate per ip", watch._videoinfo_rate_limited("203.0.113.2", now=1000.0) is False)

# 公開応答に形式URLが含まれない
pub = watch._public_videoinfo({"title": "t", "formatStreams": [1], "adaptiveFormats": [2]})
check("public strips formats", pub == {"title": "t"})

# 未認証でも videoinfo に到達できる（期限後想定: 無署名Cookie付きでも 401 にならない）
from fastapi.testclient import TestClient  # noqa: E402

watch._VIDEOINFO_CACHE["dQw4w9WgXcQ"] = {
    "data": {"title": "cached", "formatStreams": [{"url": "x"}]},
    "time": __import__("time").time(),
}
async def _public_settings():
    return {"site_public": True, "blocked_ips": []}


core.get_site_settings = _public_settings
client = TestClient(main.app, raise_server_exceptions=False)
resp = client.get("/api/videoinfo/dQw4w9WgXcQ",
                  cookies={"choco_auth": "choco_session_ok:0"})
check("unauth videoinfo 200", resp.status_code == 200)
check("unauth videoinfo no formats", "formatStreams" not in resp.json())
resp2 = client.get("/api/download/dQw4w9WgXcQ",
                   cookies={"choco_auth": "choco_session_ok:0"})
check("protected path still gated", resp2.status_code == 401)

# 非公開中でも videoinfo 補充は通る（メタデータのみ・形式URLなし）
async def _private_settings():
    return {"site_public": False, "blocked_ips": []}


core.get_site_settings = _private_settings
resp3 = client.get("/api/videoinfo/dQw4w9WgXcQ")
check("videoinfo ok while private", resp3.status_code == 200)
resp4 = client.get("/browse")
check("browse blocked while private", resp4.status_code == 403)

# Worker 側: 旧Cookieを送らず循環回避ヘッダーを送る
wjs = open(os.path.join(ROOT, "cloudflare-worker/src/index.js"), encoding="utf-8").read()
seg = wjs[wjs.index("async function handleCacheVideoinfo"):]
seg = seg[:seg.index("function cacheResponse")]
check("worker no legacy cookie", "choco_auth=" not in seg)
check("worker sends X-Abe-Origin", '"X-Abe-Origin": "worker"' in seg)

with open(os.path.join(ROOT, "version.json"), encoding="utf-8") as f:
    file_ver = json.load(f)["ver"]
check("version 3 places agree",
      file_ver == core.APP_VERSION == pages.CURRENT_VERSION)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
