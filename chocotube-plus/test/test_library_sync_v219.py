"""v2.19 ライブラリ同期（Render 中継）のテスト。"""
import asyncio
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

import core
from routers import library_sync
from routers.pages import CURRENT_VERSION

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print("PASS", name)
    else:
        failed += 1
        print("FAIL", name, detail)


class FakeRequest:
    def __init__(self, cookies=None, body=None):
        self.cookies = cookies or {}
        self._body = body

    async def json(self):
        if self._body is None:
            raise ValueError("no body")
        return self._body


calls = []


async def fake_worker_post(path, payload):
    calls.append((path, payload))
    return 200, {"ok": True, "exists": False, "updatedAt": 0, "data": None}


library_sync._worker_post = fake_worker_post

# トークン無しは 403 で Worker を呼ばない
calls.clear()
res = asyncio.run(library_sync.library_pull(FakeRequest()))
check("pull no token 403", res.status_code == 403 and not calls)
res = asyncio.run(library_sync.library_push(
    FakeRequest(body={"data": {}, "updatedAt": 1})))
check("push no token 403", res.status_code == 403 and not calls)

# 個人トークンは userToken、owner は token として渡す
calls.clear()
res = asyncio.run(library_sync.library_pull(
    FakeRequest(cookies={"choco_user": "u-tok", "choco_owner": "o-tok"})))
check("pull forwards both tokens", res.status_code == 200
      and calls[0][1] == {"userToken": "u-tok", "token": "o-tok"})
check("pull no-store", res.headers.get("cache-control") == "no-store")

# push の検証
calls.clear()
res = asyncio.run(library_sync.library_push(FakeRequest(
    cookies={"choco_user": "u-tok"},
    body={"data": {"favorites": []}, "updatedAt": 123, "baseUpdatedAt": 100})))
check("push ok forwards", res.status_code == 200
      and calls[0][1]["data"] == {"favorites": []}
      and calls[0][1]["baseUpdatedAt"] == 100)
for name, body in [
    ("push array data 400", {"data": [], "updatedAt": 1}),
    ("push missing updatedAt 400", {"data": {}}),
    ("push bool updatedAt 400", {"data": {}, "updatedAt": True}),
    ("push zero updatedAt 400", {"data": {}, "updatedAt": 0}),
    ("push non-dict body 400", [1, 2]),
]:
    res = asyncio.run(library_sync.library_push(
        FakeRequest(cookies={"choco_user": "u-tok"}, body=body)))
    check(name, res.status_code == 400)
res = asyncio.run(library_sync.library_push(FakeRequest(
    cookies={"choco_user": "u-tok"},
    body={"data": {"blob": "x" * (600 * 1024)}, "updatedAt": 1})))
check("push too large 413", res.status_code == 413)

# 配線・バージョン
root = pathlib.Path(__file__).resolve().parent.parent
main_src = (root / "main.py").read_text(encoding="utf-8")
check("router registered", "library_sync.router" in main_src)
lib_js = (root / "templates/static/js/core/library.js").read_text(encoding="utf-8")
check("frontend sync wired", "syncLibraryNow" in lib_js
      and "/api/library/pull" in lib_js and "_libTombstone" in lib_js)
worker_src = (root / "cloudflare-worker/src/index.js").read_text(encoding="utf-8")
check("worker endpoints", "/api/library/pull" in worker_src
      and "/api/library/push" in worker_src and "library:owner" in worker_src)
about = (root / "templates/about.html").read_text(encoding="utf-8")
check("about changelog", f"v{core.APP_VERSION}" in about)
file_ver = json.loads((root / "version.json").read_text(encoding="utf-8"))["ver"]
check("version sync", file_ver == core.APP_VERSION == CURRENT_VERSION)
links = (root / "routers/links_data.py").read_text(encoding="utf-8")
check("links_data present", len(links) > 1000)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
