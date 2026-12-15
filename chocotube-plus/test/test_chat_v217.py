"""v2.17: 中継proof2再利用・ポーリングバックオフ・バージョン同期"""
import pathlib, sys
sys.path.insert(0, ".")
passed = failed = 0
def check(name, cond):
    global passed, failed
    if cond: passed += 1; print("PASS", name)
    else: failed += 1; print("FAIL", name)

from routers import chat as chatmod

chatmod._RELAY_PROOF2_CACHE.clear(); chatmod._PROOF2_TOKENS.clear()
a = chatmod._relay_proof2("cookie-A", 3, now=1000.0)
b = chatmod._relay_proof2("cookie-A", 3, now=2000.0)
check("同じCookie・世代では再利用", a == b and a.startswith("chat2."))
c = chatmod._relay_proof2("cookie-B", 3, now=2000.0)
check("Cookieが違えば別トークン", c != a)
d = chatmod._relay_proof2("cookie-A", 4, now=2000.0)
check("世代が変われば再発行", d != a)
e = chatmod._relay_proof2("cookie-A", 4, now=2000.0 + 3600 - 599)
check("期限10分前を切ったら再発行", e != d)
check("生Cookieをキーに保持しない",
      all("cookie-" not in k for k in chatmod._RELAY_PROOF2_CACHE))

html = pathlib.Path("templates/chat.html").read_text()
check("ポーリング指数バックオフ", "Math.pow(2, pollFailures)" in html and "120000" in html)
worker = pathlib.Path("cloudflare-worker/src/index.js").read_text()
check("Worker 1件1キー", "chat:msg:" in worker and "readOrphanChatMessages" in worker)
check("ポーリング経路でlistしない",
      "readOrphanChatMessages" not in worker.split("handleChatList")[1].split("handleChatPost")[0])

import json, core
from routers.pages import CURRENT_VERSION
check("バージョン同期", json.load(open("version.json"))["ver"] == core.APP_VERSION == CURRENT_VERSION)
print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
