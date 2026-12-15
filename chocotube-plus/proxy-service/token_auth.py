"""Webプロキシ別サービスの認証トークン（本体サイトと共通仕様）。

本体（abehiroshi-cheap）と別サービスはドメインが違うため Cookie を
共有できない。本体が短寿命の署名付きトークンを発行し、別サービスが
検証する。共有シークレットは両側の環境変数 PROXY_TOKEN_SECRET に
同じ値を設定する（値そのものはコード・ログに残さない）。

トークン形式: base64url(json) + "." + base64url(HMAC-SHA256)
payload: {"v":1, "kind":"entry"|"session", "level":1|2|"owner",
          "iat":unix秒, "exp":unix秒}
- entry   : 本体→別サービスの受け渡し用（既定5分）。/auth で検証し、
            session クッキーに交換する。URLに載るため短寿命にする。
- session : 別サービスのクッキー用（既定60分）。閲覧ページ・静的
            ファイル・/wisp/ の全てで検証する。

本体側 routers/web_proxy.py に同一仕様の実装がある。形式を変える
ときは両方を揃えること（テスト test/test_web_proxy.py が相互検証する）。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time

ENTRY_TTL_SECONDS = 300
SESSION_TTL_SECONDS = 3600
# keepalive延命を繰り返しても、入り直し無しで使えるのは最大12時間まで。
# プレミアム剥奪・ownerトグルオフが無期限に効かなくなるのを防ぐ。
SESSION_MAX_SECONDS = 12 * 3600


def _b64encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def issue_token(secret: str, kind: str, level, ttl_seconds: int,
                now: float | None = None, orig_iat: int | None = None) -> str:
    if not secret:
        raise ValueError("secret is required")
    issued = int(now if now is not None else time.time())
    payload = {
        "v": 1,
        "kind": kind,
        "level": level,
        "iat": issued,
        "exp": issued + int(ttl_seconds),
    }
    if orig_iat is not None:
        # セッションの「最初に入った時刻」。延命しても引き継ぎ、
        # SESSION_MAX_SECONDS を超えたら入り直しを要求する。
        payload["orig"] = int(orig_iat)
    body = _b64encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(secret.encode("utf-8"), body.encode("ascii"),
                   hashlib.sha256).digest()
    return f"{body}.{_b64encode(sig)}"


def verify_token(secret: str, token: str, kind: str,
                 now: float | None = None) -> dict | None:
    """検証できれば payload を返す。失敗・期限切れ・種別違いは None。"""
    if not secret or not token or len(token) > 4096 or token.count(".") != 1:
        return None
    body, sig_text = token.split(".", 1)
    try:
        provided = _b64decode(sig_text)
        payload = json.loads(_b64decode(body).decode("utf-8"))
    except Exception:
        return None
    expected = hmac.new(secret.encode("utf-8"), body.encode("ascii"),
                        hashlib.sha256).digest()
    if not hmac.compare_digest(provided, expected):
        return None
    if not isinstance(payload, dict) or payload.get("v") != 1:
        return None
    if payload.get("kind") != kind:
        return None
    exp = payload.get("exp")
    if not isinstance(exp, (int, float)) or isinstance(exp, bool):
        return None
    current = now if now is not None else time.time()
    if current >= exp:
        return None
    # iat/orig が数値でないと延命処理で例外になり500になるため、
    # ここで形を保証する。未来の iat（時計ずれ300秒まで許容）も弾く。
    for key in ("iat", "orig"):
        value = payload.get(key)
        if value is not None and (
                not isinstance(value, (int, float))
                or isinstance(value, bool)):
            return None
    iat = payload.get("iat")
    if isinstance(iat, (int, float)) and iat > current + 300:
        return None
    level = payload.get("level")
    if level != "owner" and not (
        isinstance(level, int) and not isinstance(level, bool) and level >= 1
    ):
        return None
    return payload
