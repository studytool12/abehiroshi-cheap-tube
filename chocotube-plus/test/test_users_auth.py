"""v1.78 個人ユーザー・レベル制の単体テスト（Worker モック）。

Cloudflare Worker を、USERS_API_SPEC.md の契約通りに実装したフェイクで
置き換え、FastAPI 側の認証まわりを検証する。実ネットワークには出ない。

検証すること:
- 共有 VIP / owner 合言葉が従来通り使える（後方互換）
- 既存の choco_vip クッキー保持者がそのまま VIP でいられる（移行の安全策）
- 個人パスワードでログインでき、レベルに応じて role / プラン名が決まる
- owner が個人を作成・レベル変更・停止・個別ログアウト・再発行できる
- 個別ログアウトでその人だけが落ち、他の人は落ちない
- 停止した人はログインできず、既存トークンも無効になる
- Worker が個人 API 未対応（404）の間は従来動作に倒れる（準備中表示含む）

実行: python3 test/test_users_auth.py （fastapi / httpx が必要）
"""

import hashlib
import os
import secrets
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi import FastAPI
from fastapi.testclient import TestClient

import core
import routers.users as users
import routers.vip as vip
from routers import owner as owner_router
from routers.videos import download as download_router

SHARED_VIP_PASS = "shared-vip-pass"
SHARED_OWNER_PASS = "shared-owner-pass"
DL_LIMIT_BY_LEVEL = {0: 0, 1: 10, 2: 30}
SHARED_VIP_DL_LIMIT = 10


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class FakeResponse:
    def __init__(self, status_code: int, payload: dict):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class FakeWorker:
    """USERS_API_SPEC.md の契約を実装したインメモリ Worker。"""

    def __init__(self, users_api_enabled: bool = True):
        self.users_api_enabled = users_api_enabled
        self.vip_tokens: dict[str, str] = {}  # token -> role
        self.users: dict[str, dict] = {}  # id -> record (hash 保管)
        self.user_tokens: dict[str, str] = {}  # token -> user id
        self.dl_counts: dict[str, int] = {}
        self._pw_counter = 0

    # ── 共通ヘルパー ──
    def _gen_password(self) -> str:
        self._pw_counter += 1
        return f"pw-{self._pw_counter:04d}-abcd"

    def _public(self, rec: dict) -> dict:
        return {
            "id": rec["id"],
            "name": rec["name"],
            "level": rec["level"],
            "disabled": rec["disabled"],
            "createdAt": rec["createdAt"],
            "lastLoginAt": rec["lastLoginAt"],
            "loginCount": rec["loginCount"],
            "viewToday": 0,
            "dlToday": self.dl_counts.get(rec["id"], 0),
        }

    def _resolve_user(self, token: str):
        uid = self.user_tokens.get(token or "")
        if not uid:
            return None
        rec = self.users.get(uid)
        if not rec or rec["disabled"]:
            return None
        return rec

    def _is_owner(self, token: str) -> bool:
        return self.vip_tokens.get(token or "") == "owner"

    # ── HTTP 風インターフェース ──
    async def get(self, url: str, params: dict | None = None, timeout=None, **kw):
        params = params or {}
        if url.endswith("/api/site-settings"):
            return FakeResponse(200, {})
        if url.endswith("/api/vip/verify"):
            role = self.vip_tokens.get(params.get("token", ""))
            if role:
                return FakeResponse(200, {"ok": True, "role": role})
            return FakeResponse(403, {"ok": False, "error": "invalid_token"})
        if url.endswith("/api/users/verify"):
            if not self.users_api_enabled:
                return FakeResponse(404, {"ok": False, "error": "not_found"})
            rec = self._resolve_user(params.get("token", ""))
            if not rec:
                return FakeResponse(403, {"ok": False, "error": "invalid_token"})
            return FakeResponse(200, {"ok": True, "user": {"id": rec["id"], "name": rec["name"], "level": rec["level"]}})
        if url.endswith("/api/owner/users"):
            if not self.users_api_enabled:
                return FakeResponse(404, {"ok": False, "error": "not_found"})
            if not self._is_owner(params.get("token", "")):
                return FakeResponse(403, {"ok": False, "error": "not_owner"})
            return FakeResponse(200, {"ok": True, "users": [self._public(r) for r in self.users.values()]})
        if url.endswith("/api/dl/status"):
            token = params.get("token", "")
            role = self.vip_tokens.get(token)
            if role == "owner":
                return FakeResponse(200, {"ok": True, "role": "owner", "unlimited": True, "used": 0, "remaining": None, "limit": None})
            if role == "vip":
                return FakeResponse(200, {"ok": True, "role": "vip", "used": 0, "remaining": SHARED_VIP_DL_LIMIT, "limit": SHARED_VIP_DL_LIMIT})
            rec = self._resolve_user(token)
            if rec:
                limit = DL_LIMIT_BY_LEVEL[rec["level"]]
                used = self.dl_counts.get(rec["id"], 0)
                return FakeResponse(200, {"ok": True, "role": "vip" if rec["level"] == 1 else "premium", "level": rec["level"], "used": used, "remaining": max(0, limit - used), "limit": limit})
            return FakeResponse(200, {"ok": True, "role": "free", "used": 0, "remaining": 0, "limit": 0})
        raise AssertionError(f"unexpected GET {url}")

    async def post(self, url: str, json: dict | None = None, timeout=None, **kw):
        body = json or {}
        if url.endswith("/api/vip/upgrade"):
            pw = body.get("passphrase", "")
            if pw == SHARED_VIP_PASS:
                token = secrets.token_hex(16)
                self.vip_tokens[token] = "vip"
                return FakeResponse(200, {"ok": True, "token": token, "role": "vip", "expiresAt": 9999999999})
            if pw == SHARED_OWNER_PASS:
                token = secrets.token_hex(16)
                self.vip_tokens[token] = "owner"
                return FakeResponse(200, {"ok": True, "token": token, "role": "owner", "expiresAt": 9999999999})
            return FakeResponse(403, {"ok": False, "error": "invalid_passphrase"})
        if url.endswith("/api/users/login"):
            if not self.users_api_enabled:
                return FakeResponse(404, {"ok": False, "error": "not_found"})
            digest = _sha(body.get("passphrase", ""))
            for rec in self.users.values():
                if rec["hash"] == digest and not rec["disabled"]:
                    token = secrets.token_hex(16)
                    self.user_tokens[token] = rec["id"]
                    rec["lastLoginAt"] = "2026-12-11T00:00:00+09:00"
                    rec["loginCount"] += 1
                    return FakeResponse(200, {"ok": True, "token": token, "expiresAt": 9999999999, "user": {"id": rec["id"], "name": rec["name"], "level": rec["level"]}})
            return FakeResponse(403, {"ok": False, "error": "invalid_passphrase"})
        if url.endswith("/api/owner/users"):
            if not self.users_api_enabled:
                return FakeResponse(404, {"ok": False, "error": "not_found"})
            if not self._is_owner(body.get("token", "")):
                return FakeResponse(403, {"ok": False, "error": "not_owner"})
            password = self._gen_password()
            rec = {
                "id": "u" + secrets.token_hex(8),
                "name": body["name"],
                "hash": _sha(password),
                "level": body["level"],
                "disabled": False,
                "createdAt": "2026-12-11T00:00:00+09:00",
                "lastLoginAt": None,
                "loginCount": 0,
            }
            self.users[rec["id"]] = rec
            return FakeResponse(200, {"ok": True, "user": self._public(rec), "password": password})
        if url.endswith("/api/owner/users/update"):
            if not self.users_api_enabled:
                return FakeResponse(404, {"ok": False, "error": "not_found"})
            if not self._is_owner(body.get("token", "")):
                return FakeResponse(403, {"ok": False, "error": "not_owner"})
            rec = self.users.get(body.get("id", ""))
            if not rec:
                return FakeResponse(404, {"ok": False, "error": "user_not_found"})
            if "level" in body:
                rec["level"] = body["level"]
            if "disabled" in body:
                rec["disabled"] = body["disabled"]
                if rec["disabled"]:
                    self.user_tokens = {t: u for t, u in self.user_tokens.items() if u != rec["id"]}
            return FakeResponse(200, {"ok": True, "user": self._public(rec)})
        if url.endswith("/api/owner/users/revoke"):
            if not self.users_api_enabled:
                return FakeResponse(404, {"ok": False, "error": "not_found"})
            if not self._is_owner(body.get("token", "")):
                return FakeResponse(403, {"ok": False, "error": "not_owner"})
            rec = self.users.get(body.get("id", ""))
            if not rec:
                return FakeResponse(404, {"ok": False, "error": "user_not_found"})
            before = len(self.user_tokens)
            self.user_tokens = {t: u for t, u in self.user_tokens.items() if u != rec["id"]}
            return FakeResponse(200, {"ok": True, "revoked": before - len(self.user_tokens)})
        if url.endswith("/api/owner/users/reset-password"):
            if not self.users_api_enabled:
                return FakeResponse(404, {"ok": False, "error": "not_found"})
            if not self._is_owner(body.get("token", "")):
                return FakeResponse(403, {"ok": False, "error": "not_owner"})
            rec = self.users.get(body.get("id", ""))
            if not rec:
                return FakeResponse(404, {"ok": False, "error": "user_not_found"})
            password = self._gen_password()
            rec["hash"] = _sha(password)
            self.user_tokens = {t: u for t, u in self.user_tokens.items() if u != rec["id"]}
            return FakeResponse(200, {"ok": True, "password": password})
        raise AssertionError(f"unexpected POST {url}")


def make_client(worker: FakeWorker) -> TestClient:
    async def fake_get_client():
        return worker

    core.get_client = fake_get_client  # type: ignore[assignment]
    vip._verify_cache.clear()
    vip._rate_failures.clear()
    users.clear_user_verify_cache()
    app = FastAPI()
    app.include_router(vip.router)
    app.include_router(owner_router.router)
    app.include_router(download_router.router)
    return TestClient(app)


def upgrade(client: TestClient, passphrase: str):
    return client.post("/api/vip/upgrade", json={"passphrase": passphrase})


def main() -> int:
    failures = []

    def check(name: str, cond: bool, detail: str = ""):
        print(("PASS " if cond else "FAIL ") + name + (f" :: {detail}" if detail and not cond else ""))
        if not cond:
            failures.append(name)

    worker = FakeWorker(users_api_enabled=True)

    # ── 1. 共有合言葉の後方互換 ──
    c_vip = make_client(worker)
    r = upgrade(c_vip, SHARED_VIP_PASS)
    check("共有VIP合言葉で昇格できる", r.status_code == 200 and r.json().get("role") == "vip", str(r.status_code))
    st = c_vip.get("/api/vip/status").json()
    check("共有VIPの status は vip / plan VIP / user なし", st["vip"] is True and st["plan"] == "VIP" and st["user"] is None, str(st))

    c_owner = make_client(worker)
    r = upgrade(c_owner, SHARED_OWNER_PASS)
    check("共有owner合言葉で昇格できる", r.status_code == 200 and r.json().get("role") == "owner")
    st = c_owner.get("/api/vip/status").json()
    check("owner の status", st["owner"] is True and st["plan"] == "owner", str(st))

    # ── 2. 移行の安全策：既存 choco_vip クッキー保持者はそのまま有効 ──
    legacy_token = secrets.token_hex(16)
    worker.vip_tokens[legacy_token] = "vip"  # v1.78 以前に発行された想定
    c_legacy = make_client(worker)
    c_legacy.cookies.set("choco_vip", legacy_token)
    st = c_legacy.get("/api/vip/status").json()
    check("既存 choco_vip クッキーはそのまま VIP", st["vip"] is True and st["role"] == "vip", str(st))
    dl = c_legacy.get("/api/dl/status").json()
    check("共有VIPのDL上限は10（VIPレベル相当）", dl.get("limit") == 10, str(dl))

    # ── 3. owner が個人ユーザーを作成 ──
    r = c_owner.post("/api/owner/users", json={"name": "たろう", "level": 1})
    check("owner が VIP レベルの個人を作成", r.status_code == 200 and r.json().get("ok"), str(r.status_code))
    taro_pw = r.json()["password"]
    taro_id = r.json()["user"]["id"]
    check("作成応答にパスワードが一度だけ含まれる", bool(taro_pw))
    check("一覧にハッシュが含まれない", "hash" not in str(r.json()))

    r = c_owner.post("/api/owner/users", json={"name": "はなこ", "level": 0})
    hana_pw = r.json()["password"]
    hana_id = r.json()["user"]["id"]
    r = c_owner.post("/api/owner/users", json={"name": "じろう", "level": 2})
    jiro_pw = r.json()["password"]
    jiro_id = r.json()["user"]["id"]

    r = c_vip.post("/api/owner/users", json={"name": "わるい", "level": 1})
    check("owner 以外は個人を作成できない", r.status_code == 403, str(r.status_code))

    lst = c_owner.get("/api/owner/users").json()
    check("一覧に3人いる", lst["ok"] and len(lst["users"]) == 3, str(lst.get("users")))

    # ── 4. 個人パスワードでログイン ──
    c_taro = make_client(worker)
    r = upgrade(c_taro, taro_pw)
    body = r.json()
    check("個人パスワード（VIP）でログイン", r.status_code == 200 and body.get("personal") is True and body.get("plan") == "VIP", str(body))
    st = c_taro.get("/api/vip/status").json()
    check("個人VIPの status", st["vip"] is True and st["user"]["name"] == "たろう" and st["plan"] == "VIP", str(st))
    dl = c_taro.get("/api/dl/status").json()
    check("個人VIPのDL上限は10", dl.get("limit") == 10, str(dl))

    c_hana = make_client(worker)
    r = upgrade(c_hana, hana_pw)
    body = r.json()
    check("個人パスワード（一般）でログイン", r.status_code == 200 and body.get("role") == "free" and body.get("plan") == "一般", str(body))
    st = c_hana.get("/api/vip/status").json()
    check("個人（一般）の status は vip=false だが user は識別される", st["vip"] is False and st["user"]["name"] == "はなこ" and st["plan"] == "一般", str(st))

    c_jiro = make_client(worker)
    r = upgrade(c_jiro, jiro_pw)
    check("個人パスワード（プレミアム）でログイン", r.status_code == 200 and r.json().get("plan") == "プレミアム", str(r.json()))
    dl = c_jiro.get("/api/dl/status").json()
    check("プレミアムのDL上限は30", dl.get("limit") == 30, str(dl))

    r = upgrade(make_client(worker), "no-such-password")
    check("違うパスワードは従来通りの合言葉エラー", r.status_code == 403 and r.json().get("message") == "合言葉が正しくありません", str(r.json()))

    # ── 5. 個別ログアウト：その人だけ落ちる ──
    r = c_owner.post("/api/owner/users/revoke", json={"id": taro_id})
    check("個別ログアウトが成功", r.status_code == 200 and r.json().get("revoked", 0) >= 1, str(r.json()))
    st = c_taro.get("/api/vip/status").json()
    check("ログアウトされた本人は一般に戻る", st["vip"] is False and st["user"] is None, str(st))
    st = c_jiro.get("/api/vip/status").json()
    check("他の個人ユーザーは落ちない", st["vip"] is True and st["user"]["name"] == "じろう", str(st))
    st = c_vip.get("/api/vip/status").json()
    check("共有VIPも落ちない", st["vip"] is True, str(st))

    # ── 6. 利用停止：既存トークン無効＋再ログイン不可 ──
    r = c_owner.post("/api/owner/users/update", json={"id": jiro_id, "disabled": True})
    check("利用停止が成功", r.status_code == 200, str(r.status_code))
    st = c_jiro.get("/api/vip/status").json()
    check("停止した人の既存トークンは無効", st["vip"] is False and st["user"] is None, str(st))
    r = upgrade(make_client(worker), jiro_pw)
    check("停止した人は再ログインできない", r.status_code == 403, str(r.status_code))

    # ── 7. レベル変更と再開 ──
    r = c_owner.post("/api/owner/users/update", json={"id": jiro_id, "disabled": False, "level": 1})
    check("再開＋レベル変更が成功", r.status_code == 200 and r.json()["user"]["level"] == 1, str(r.json()))
    c_jiro2 = make_client(worker)
    r = upgrade(c_jiro2, jiro_pw)
    check("再開後は再ログインでき、レベルは VIP", r.status_code == 200 and r.json().get("plan") == "VIP", str(r.json()))

    # ── 8. パスワード再発行：旧パスワード無効・新パスワード有効 ──
    r = c_owner.post("/api/owner/users/reset-password", json={"id": hana_id})
    new_hana_pw = r.json().get("password")
    check("再発行で新しいパスワードが返る", bool(new_hana_pw) and new_hana_pw != hana_pw)
    r = upgrade(make_client(worker), hana_pw)
    check("旧パスワードは使えない", r.status_code == 403, str(r.status_code))
    r = upgrade(make_client(worker), new_hana_pw)
    check("新パスワードでログインできる", r.status_code == 200, str(r.status_code))

    # ── 9. Worker 未対応（従来の本番相当）では従来動作に倒れる ──
    legacy_worker = FakeWorker(users_api_enabled=False)
    c_old = make_client(legacy_worker)
    r = upgrade(c_old, SHARED_VIP_PASS)
    check("未対応Workerでも共有VIPは従来通り", r.status_code == 200 and r.json().get("role") == "vip")
    r = upgrade(c_old, "some-personal-password")
    check("未対応Workerでは個人パスワードは合言葉エラーと同じ", r.status_code == 403 and r.json().get("message") == "合言葉が正しくありません", str(r.json()))
    c_old_owner = make_client(legacy_worker)
    upgrade(c_old_owner, SHARED_OWNER_PASS)
    r = c_old_owner.get("/api/owner/users")
    check("未対応Workerではユーザー管理は 503 準備中", r.status_code == 503 and "準備中" in r.json().get("message", ""), str(r.status_code))

    print()
    if failures:
        print(f"{len(failures)} 件失敗: {failures}")
        return 1
    print("全テスト合格")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
