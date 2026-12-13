"""v1.76追記 個人パスワード任意指定の本体側テスト。

Worker はモックに置き換え、FastAPI 側（routers/owner.py）の検証と中継を
確認する。Worker 側の衝突チェック等は test_custom_password_worker.mjs。

検証すること:
- 任意指定パスワードが Worker へそのまま中継される（前後空白は除去）
- 空欄・未指定では password を送らない（Worker が自動生成する）
- 4文字未満・65文字以上・型不正は日本語エラーで Worker へ送らない
- 環境変数のログインパスワードとの衝突は 409 で弾く
- Worker の衝突・短すぎるエラーが日本語メッセージに変換される
- 再発行でも同じ扱いになる
- 非 owner は 403

実行: python3 test/test_custom_password.py （fastapi / httpx が必要）
"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

os.environ["LOGIN_PASSWORD"] = "env-login-word"

from fastapi import FastAPI
from fastapi.testclient import TestClient

from routers import owner as owner_router

sent = []
worker_reply = (200, {"ok": True, "user": {"id": "u1", "name": "たろう", "level": 1},
                      "password": "returned-pw"})


async def fake_worker_post(path, payload):
    sent.append((path, dict(payload)))
    return worker_reply


async def fake_is_owner(request):
    return request.cookies.get("choco_owner") == "owner-cookie"


owner_router._worker_post = fake_worker_post
owner_router.is_owner = fake_is_owner

app = FastAPI()
app.include_router(owner_router.router)
client = TestClient(app)
client.cookies.set("choco_owner", "owner-cookie")


def main() -> int:
    global worker_reply
    failures = []

    def check(name, cond, detail=""):
        print(("PASS " if cond else "FAIL ") + name + (f" :: {detail}" if detail and not cond else ""))
        if not cond:
            failures.append(name)

    # 任意指定が中継される（前後空白は除去）
    sent.clear()
    r = client.post("/api/owner/users",
                    json={"name": "たろう", "level": 1, "password": "  oboeyasui-1  "})
    check("任意指定で作成できる", r.status_code == 200 and r.json().get("ok"), str(r.status_code))
    check("前後空白を除いてWorkerへ中継", sent and sent[-1][1].get("password") == "oboeyasui-1",
          str(sent))

    # 空欄・未指定は password を送らない（自動生成）
    for label, body in [("未指定", {"name": "a", "level": 1}),
                        ("空欄", {"name": "a", "level": 1, "password": ""}),
                        ("空白のみ", {"name": "a", "level": 1, "password": "   "})]:
        sent.clear()
        r = client.post("/api/owner/users", json=body)
        check(f"{label}は自動生成に任せる", r.status_code == 200
              and sent and "password" not in sent[-1][1], str(sent))

    # 短すぎる・長すぎる・型不正は日本語エラーで送らない
    for label, password in [("3文字", "abc"), ("65文字", "a" * 65), ("数値", 12345)]:
        sent.clear()
        r = client.post("/api/owner/users",
                        json={"name": "a", "level": 1, "password": password})
        check(f"{label}は400で拒否", r.status_code == 400 and not sent
              and "パスワード" in r.json().get("message", ""), str(r.json()))

    # 環境変数のログインパスワードとの衝突
    sent.clear()
    r = client.post("/api/owner/users",
                    json={"name": "a", "level": 1, "password": "env-login-word"})
    check("ログインパスワードとの衝突は409", r.status_code == 409 and not sent, str(r.json()))

    # Worker の衝突エラーが日本語になる
    worker_reply = (409, {"ok": False, "error": "password_conflict"})
    r = client.post("/api/owner/users",
                    json={"name": "a", "level": 1, "password": "whatever-1"})
    check("Worker衝突は日本語409", r.status_code == 409
          and "既に使われている" in r.json().get("message", ""), str(r.json()))
    worker_reply = (400, {"ok": False, "error": "password_too_short"})
    r = client.post("/api/owner/users",
                    json={"name": "a", "level": 1, "password": "whatever-1"})
    check("Worker短すぎるは日本語400", r.status_code == 400
          and "4文字以上" in r.json().get("message", ""), str(r.json()))
    worker_reply = (200, {"ok": True, "password": "returned-pw"})

    # 再発行でも任意指定・空欄自動生成
    sent.clear()
    r = client.post("/api/owner/users/reset-password",
                    json={"id": "u1", "password": "atarashii-2"})
    check("再発行で任意指定を中継", r.status_code == 200
          and sent[-1][0].endswith("reset-password")
          and sent[-1][1].get("password") == "atarashii-2", str(sent))
    sent.clear()
    r = client.post("/api/owner/users/reset-password", json={"id": "u1", "password": ""})
    check("再発行の空欄は自動生成に任せる", r.status_code == 200
          and "password" not in sent[-1][1], str(sent))
    sent.clear()
    r = client.post("/api/owner/users/reset-password", json={"id": "u1", "password": "ab"})
    check("再発行の短すぎる指定は400", r.status_code == 400 and not sent, str(r.json()))

    # 削除の中継
    worker_reply = (200, {"ok": True, "deleted": True, "revoked": 2})
    sent.clear()
    r = client.post("/api/owner/users/delete", json={"id": "u1"})
    check("削除をWorkerへ中継", r.status_code == 200 and r.json().get("deleted") is True
          and sent[-1][0].endswith("users/delete") and sent[-1][1].get("id") == "u1",
          str(sent))
    worker_reply = (404, {"ok": False, "error": "user_not_found"})
    r = client.post("/api/owner/users/delete", json={"id": "u1"})
    check("存在しないユーザーの削除は404日本語", r.status_code == 404
          and "見つかりません" in r.json().get("message", ""), str(r.json()))
    sent.clear()
    r = client.post("/api/owner/users/delete", json={"id": "../bad"})
    check("不正なIDの削除は400で送らない", r.status_code == 400 and not sent, str(r.json()))

    # 非 owner は 403
    anon = TestClient(app)
    r = anon.post("/api/owner/users",
                  json={"name": "a", "level": 1, "password": "whatever-1"})
    check("非ownerは403", r.status_code == 403, str(r.status_code))
    sent.clear()
    r = anon.post("/api/owner/users/delete", json={"id": "u1"})
    check("非ownerの削除は403で送らない", r.status_code == 403 and not sent, str(r.status_code))

    print(f"\n{len(failures)} failures")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
