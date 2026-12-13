"""v1.62 NAS保存機能（休眠設計）の統合テスト。

検証すること:
- STORAGE_DIR 未設定時は従来挙動（状態 enabled:false、アップロード503、
  配信404、サムネイルは Worker へ307リダイレクト）
- 背景アップロード: 形式検証・サイズ上限・保存→配信（長期キャッシュ・
  ETag 304）・1人1枚の置き換え・一般ユーザー用識別Cookie発行
- サムネイル: 既定は配信リダイレクトのまま NAS へ温めるだけ、
  STORAGE_THUMB_SERVE=1 のときだけ NAS から配信、b64 は NAS キャッシュ再利用
- KVバックアップ: 生成・世代管理・無効時/認証なし時の安全な失敗
- owner 手動バックアップAPIの権限

実行: python3 test/test_storage_api.py （fastapi / httpx が必要）
"""

import asyncio
import contextlib
import json
import os
import sys
import tempfile
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi import FastAPI
from fastapi.testclient import TestClient

import core
import routers.storage_api as storage_api
import routers.users as users
import storage_backup
from routers.proxy import thumb as thumb_router

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 200
JPEG = b"\xff\xd8\xff\xe0" + b"\x11" * 200

_STORAGE_ENV_KEYS = (
    "STORAGE_DIR",
    "STORAGE_CACHE_MAX_BYTES",
    "STORAGE_CACHE_MAX_FILES",
    "STORAGE_UPLOAD_MAX_BYTES",
    "STORAGE_UPLOAD_USER_MAX_BYTES",
    "STORAGE_UPLOAD_TOTAL_MAX_BYTES",
    "STORAGE_BACKUP_GENERATIONS",
    "STORAGE_BACKUP_INTERVAL_HOURS",
    "STORAGE_THUMB_SERVE",
    "STORAGE_THUMB_WARM",
    "STORAGE_BACKUP_SECRET",
)


@contextlib.contextmanager
def storage_env(**values):
    saved = {k: os.environ.get(k) for k in _STORAGE_ENV_KEYS}
    for key in _STORAGE_ENV_KEYS:
        os.environ.pop(key, None)
    for key, value in values.items():
        os.environ[key] = str(value)
    try:
        yield
    finally:
        for key in _STORAGE_ENV_KEYS:
            os.environ.pop(key, None)
            if saved[key] is not None:
                os.environ[key] = saved[key]


class FakeResponse:
    def __init__(self, status_code=200, content=b"", headers=None, payload=None):
        self.status_code = status_code
        self.content = content
        self.headers = headers or {}
        self._payload = payload

    @property
    def is_success(self):
        return 200 <= self.status_code < 300

    def json(self):
        return self._payload


class FakeUpstream:
    """サムネイル取得と Worker バックアップ取得のフェイク。"""

    def __init__(self):
        self.get_count = 0
        self.get_fails = False
        self.backup_payload = {
            "ok": True,
            "exported_at": "2026-12-13T00:00:00Z",
            "count": 2,
            "truncated": False,
            "entries": {"site_config": "{}", "users:u1": "{}"},
        }
        self.last_backup_headers = None

    async def get(self, url, timeout=None):
        self.get_count += 1
        if self.get_fails:
            return FakeResponse(502)
        return FakeResponse(
            200, content=JPEG, headers={"content-type": "image/jpeg"}
        )

    async def post(self, url, headers=None, timeout=None):
        self.last_backup_headers = headers or {}
        body = json.dumps(self.backup_payload).encode()
        return FakeResponse(200, content=body, payload=self.backup_payload)


def make_client(upstream: FakeUpstream) -> TestClient:
    async def fake_get_client():
        return upstream

    core.get_client = fake_get_client  # type: ignore[assignment]
    thumb_router.get_client = fake_get_client  # type: ignore[assignment]

    async def no_user(request):
        return None

    async def no_role(request):
        return None

    users.current_user = no_user  # type: ignore[assignment]
    storage_api._role_of = no_role  # type: ignore[assignment]

    app = FastAPI()
    app.include_router(storage_api.router)
    app.include_router(thumb_router.router)
    return TestClient(app, raise_server_exceptions=False)


def main() -> int:
    failures = []

    def check(name, cond, detail=""):
        print(("PASS " if cond else "FAIL ") + name + (f" :: {detail}" if detail and not cond else ""))
        if not cond:
            failures.append(name)

    upstream = FakeUpstream()
    client = make_client(upstream)
    thumb_url = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"

    # ── 未設定時: 従来挙動 ──────────────────────────────────────
    with storage_env():
        resp = client.get("/api/storage/status")
        check("disabled status", resp.status_code == 200 and resp.json()["enabled"] is False)
        check("disabled upload_enabled false", resp.json()["upload_enabled"] is False)
        resp = client.post(
            "/api/storage/background",
            files={"file": ("bg.png", PNG, "image/png")},
        )
        check("disabled upload 503", resp.status_code == 503, str(resp.status_code))
        resp = client.get("/api/storage/background/abcdefghijklmnop")
        check("disabled serve 404", resp.status_code == 404)
        resp = client.get(
            "/api/thumb", params={"url": thumb_url}, follow_redirects=False
        )
        check(
            "disabled thumb 307 to worker",
            resp.status_code == 307
            and resp.headers["location"].endswith("/api/thumb/dQw4w9WgXcQ"),
            f"{resp.status_code} {resp.headers.get('location')}",
        )
        result = asyncio.run(storage_backup.run_backup())
        check("disabled backup fails safely", result["ok"] is False)

    # ── 有効時: 背景アップロード ────────────────────────────────
    with tempfile.TemporaryDirectory() as tmp:
        with storage_env(STORAGE_DIR=tmp, STORAGE_UPLOAD_MAX_BYTES=1024):
            resp = client.get("/api/storage/status")
            check(
                "enabled status",
                resp.json()["enabled"] is True and resp.json()["upload_enabled"] is True,
                resp.text,
            )
            resp = client.post(
                "/api/storage/background",
                files={"file": ("bg.png", PNG, "image/png")},
            )
            check("upload ok", resp.status_code == 200 and resp.json()["ok"] is True, resp.text)
            bg_url = resp.json()["url"]
            check(
                "guest identity cookie issued",
                "choco_bg_id" in resp.headers.get("set-cookie", ""),
            )
            resp = client.get(bg_url)
            check(
                "serve uploaded",
                resp.status_code == 200
                and resp.content == PNG
                and resp.headers["content-type"].startswith("image/png"),
            )
            check(
                "serve long cache",
                "immutable" in resp.headers.get("cache-control", ""),
            )
            etag = resp.headers.get("etag")
            resp = client.get(bg_url, headers={"If-None-Match": etag})
            check("serve etag 304", resp.status_code == 304)

            resp = client.post(
                "/api/storage/background",
                files={"file": ("evil.svg", b"<svg onload=alert(1)>", "image/svg+xml")},
            )
            check("reject non-image", resp.status_code == 400, str(resp.status_code))
            big = PNG + b"\x00" * 2000
            resp = client.post(
                "/api/storage/background",
                files={"file": ("big.png", big, "image/png")},
            )
            check("reject oversize", resp.status_code == 413, str(resp.status_code))

            # 置き換え: 2枚目を上げると1枚目は消える（同じCookie）
            resp = client.post(
                "/api/storage/background",
                files={"file": ("bg2.jpg", JPEG, "image/jpeg")},
            )
            check("second upload ok", resp.status_code == 200, resp.text)
            resp_old = client.get(bg_url)
            check("replaced old deleted", resp_old.status_code == 404)
            resp_new = client.get(resp.json()["url"])
            check("new served", resp_new.status_code == 200 and resp_new.content == JPEG)

            resp = client.get("/api/storage/background/..%2F..%2Fsecret")
            check("traversal id 404", resp.status_code in (404, 422))

    # ── サムネイル: 既定はリダイレクト＋裏で温める ──────────────
    with tempfile.TemporaryDirectory() as tmp:
        upstream.get_count = 0
        upstream.get_fails = False
        with storage_env(STORAGE_DIR=tmp):
            resp = client.get(
                "/api/thumb", params={"url": thumb_url}, follow_redirects=False
            )
            check("warm mode still 307", resp.status_code == 307)
            cache_dir = os.path.join(tmp, "cache", "thumbs")
            warmed = False
            for _ in range(50):
                if os.path.isdir(cache_dir) and any(
                    name.endswith(".img") for name in os.listdir(cache_dir)
                ):
                    warmed = True
                    break
                time.sleep(0.1)
            check("thumb warmed into NAS cache", warmed)

            # b64: 1回目は取得して保存、2回目はキャッシュ（上流回数不変）
            before = upstream.get_count
            resp = client.get(
                "/api/thumb", params={"url": thumb_url, "fmt": "b64"}
            )
            check(
                "b64 ok",
                resp.status_code == 200
                and resp.json()["src"].startswith("data:image/jpeg;base64,"),
                resp.text[:120],
            )
            mid = upstream.get_count
            resp = client.get(
                "/api/thumb", params={"url": thumb_url, "fmt": "b64"}
            )
            check(
                "b64 second from cache",
                resp.status_code == 200 and upstream.get_count == mid,
                f"before={before} mid={mid} after={upstream.get_count}",
            )

    # ── サムネイル: SERVE 明示有効時のみ NAS から配信 ───────────
    with tempfile.TemporaryDirectory() as tmp:
        upstream.get_fails = False
        with storage_env(STORAGE_DIR=tmp, STORAGE_THUMB_SERVE="1"):
            resp = client.get(
                "/api/thumb", params={"url": thumb_url}, follow_redirects=False
            )
            check(
                "serve mode returns image",
                resp.status_code == 200 and resp.content == JPEG,
                str(resp.status_code),
            )
            upstream.get_fails = True
            resp = client.get(
                "/api/thumb", params={"url": thumb_url}, follow_redirects=False
            )
            check(
                "serve mode second from cache",
                resp.status_code == 200 and resp.content == JPEG,
            )
        upstream.get_fails = False

    # ── KVバックアップ ──────────────────────────────────────────
    with tempfile.TemporaryDirectory() as tmp:
        with storage_env(STORAGE_DIR=tmp, STORAGE_BACKUP_GENERATIONS=2):
            result = asyncio.run(storage_backup.run_backup())
            check(
                "backup without secret fails safely",
                result["ok"] is False
                and result["error"] == "backup_secret_not_configured",
                str(result),
            )
        with storage_env(
            STORAGE_DIR=tmp,
            STORAGE_BACKUP_GENERATIONS=2,
            STORAGE_BACKUP_SECRET="test-secret",
        ):
            # 古い世代を2つ仕込んでから実行 → 直近2世代だけ残る
            backups_dir = os.path.join(tmp, "backups")
            os.makedirs(backups_dir, exist_ok=True)
            old_stamp = time.time() - 10 * 86400
            for name in ("kv-20200101T000000Z.json", "kv-20200102T000000Z.json"):
                path = os.path.join(backups_dir, name)
                with open(path, "w") as fh:
                    fh.write("{}")
                os.utime(path, (old_stamp, old_stamp))
            result = asyncio.run(storage_backup.run_backup())
            check("backup ok", result["ok"] is True and result["count"] == 2, str(result))
            check(
                "backup secret header sent",
                upstream.last_backup_headers.get("X-Backup-Secret") == "test-secret",
            )
            remaining = sorted(os.listdir(backups_dir))
            check(
                "backup generations pruned to 2",
                len(remaining) == 2 and "kv-20200101T000000Z.json" not in remaining,
                str(remaining),
            )
            newest = os.path.join(backups_dir, result["file"].split("/")[-1])
            with open(newest) as fh:
                saved = json.load(fh)
            check(
                "backup content saved",
                saved["entries"]["site_config"] == "{}"
                and saved["format"] == "abehiroshi-kv-backup/v1",
            )
            if os.name == "posix":
                mode = os.stat(newest).st_mode & 0o777
                check("backup file private", mode == 0o600, oct(mode))

    # ── owner 手動バックアップAPI ───────────────────────────────
    with tempfile.TemporaryDirectory() as tmp:
        with storage_env(STORAGE_DIR=tmp, STORAGE_BACKUP_SECRET="test-secret"):
            async def not_owner(request):
                return False

            storage_api.is_owner = not_owner  # type: ignore[assignment]
            resp = client.post("/api/owner/storage/backup")
            check("owner backup forbidden for non-owner", resp.status_code == 403)

            async def yes_owner(request):
                return True

            storage_api.is_owner = yes_owner  # type: ignore[assignment]
            resp = client.post("/api/owner/storage/backup")
            check(
                "owner backup ok",
                resp.status_code == 200 and resp.json()["ok"] is True,
                resp.text,
            )

    print(f"\n{len(failures)} failures")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
