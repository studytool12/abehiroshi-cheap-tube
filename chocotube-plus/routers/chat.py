"""独自チャットの入口（/api/chat/bootstrap）と中継フォールバック。

チャット本体（メッセージの読み書き・保存）は Cloudflare Worker
（/api/chat）が担い、メッセージは Worker の KV に保存される。
通常はブラウザが Worker へ直接通信するので、このサーバー（Render）は
チャットのトラフィックを中継せず、帯域はページ表示と bootstrap の
応答だけしか使わない。

ただし学校のフィルタ等で workers.dev へ直接届かない環境では、
bootstrap（同一オリジン）は成功するのに Worker へのポーリングだけが
失敗し続け、「接続できませんでした。自動で再試行しています…」のまま
止まってしまう。その救済として /api/chat/relay を用意する。フロントは
直接通信が失敗したときだけ中継へ切り替えるので、通常時の帯域は
今まで通り Render を通らない。中継が運ぶのは小さな JSON だけ
（差分取得）で、動画のバイト列のような大きなものは通さない。

bootstrap の役割は「ログイン済みであること」と「ロール」を、
ブラウザが Worker へ直接渡せる形に変換することだけ：
- VIP / owner：既存の合言葉トークン（HttpOnly Cookie の中身）を
  本人のブラウザに返し、ブラウザが Worker へ提示する。
  Worker は既存の vip_tokens 照合で role を確定する。
  個人ユーザー（レベル1以上）は個人トークンを渡し、Worker の
  個人トークン照合で VIP バッジになる（渡さないと proof だけに
  なって FREE 扱いに落ちてしまう）。
- proof：セッション Cookie 値そのものは渡さず、
  sha256("chatproof:" + Cookie値) を返す。Worker は KV の
  セッション世代番号から同じ値を計算して照合する。
  owner の一括強制ログアウトで世代が上がると proof は無効になる。
  トークン保持者にも proof を併せて返す。トークンが期限切れ等で
  無効でも、ログイン済みなら Worker が proof で free として受け
  付けるため、チャットだけ 401 で使えなくなることがない。
新しい認証は作らず、既存の Cookie とロール判定をそのまま使う。
中継も同じ資格をサーバー側で組み立てて Worker へ渡すだけで、
ブラウザから受け取ったトークン類は一切信用しない。
"""

import hashlib
import os
import re

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from routers.users import USER_COOKIE_NAME, current_user
from routers.vip import OWNER_COOKIE_NAME, VIP_COOKIE_NAME, _role_of

router = APIRouter()

AUTH_COOKIE_NAME = "choco_auth"
_NO_STORE = {"Cache-Control": "no-store"}

# 中継先は固定（任意の URL を中継する踏み台にはしない）。
_WORKER_BASE_URL = os.environ.get(
    "VIP_WORKER_URL", "https://abe.abehiroshi-cheap.workers.dev"
).rstrip("/")
# メッセージ id は "<UNIXミリ秒>:<16進>" 形式。それ以外は中継しない。
_AFTER_RE = re.compile(r"^[A-Za-z0-9:_-]{1,64}$")
# 本文500字＋名前20字の JSON としては十分な上限。
_RELAY_BODY_LIMIT = 16384


async def _chat_creds(request: Request) -> tuple[str, str, str]:
    """(role, token, proof) を返す。bootstrap と中継で共通。"""
    role = await _role_of(request) or "free"
    token = ""
    if role == "owner":
        token = request.cookies.get(OWNER_COOKIE_NAME, "")
    elif role == "vip":
        # 個人ユーザー（レベル1以上）なら個人トークンを優先する。
        # 共有 VIP Cookie が期限切れでも個人トークンが有効なら
        # VIP バッジを保てる。個人でなければ共有 VIP トークン。
        user = await current_user(request)
        if user is not None and isinstance(user.get("level"), int) and user["level"] >= 1:
            token = request.cookies.get(USER_COOKIE_NAME, "")
        if not token:
            token = request.cookies.get(VIP_COOKIE_NAME, "")
    proof = ""
    # v1.71: Cookie は署名付きになったが、Worker 側の照合式は従来の
    # "choco_session_ok:<世代>" 前提のため、世代だけ取り出して同じ
    # proof を作る（チャットを壊さないための互換維持）。
    import core

    parsed = core.parse_session_cookie(request.cookies.get(AUTH_COOKIE_NAME, ""))
    if parsed is not None:
        proof = hashlib.sha256(
            f"chatproof:choco_session_ok:{parsed[0]}".encode("utf-8")
        ).hexdigest()
    return role, token, proof


@router.get("/api/chat/bootstrap")
async def chat_bootstrap(request: Request):
    # AuthMiddleware を通っている時点でログイン済み（未ログインは
    # /login へ飛ばされる）。ここではロールと Worker 用の資格だけ返す。
    role, token, proof = await _chat_creds(request)
    return JSONResponse(
        {"ok": True, "role": role, "token": token, "proof": proof},
        headers=_NO_STORE,
    )


async def _relay_worker(method: str, params: dict, body: dict | None):
    """Worker の /api/chat を呼ぶ。戻り値：(HTTP status, JSON dict)。

    届かない・JSON でないときは例外を投げる（呼び出し側で 502 にする）。
    テストではこの関数を差し替える。
    """
    import httpx

    import core

    client = await core.get_client()
    resp = await client.request(
        method,
        f"{_WORKER_BASE_URL}/api/chat",
        params=params or None,
        json=body,
        timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
    )
    data = resp.json()
    if not isinstance(data, dict):
        raise ValueError("worker returned non-object JSON")
    return resp.status_code, data


def _relay_response(status: int, data: dict) -> JSONResponse:
    return JSONResponse(data, status_code=status, headers=_NO_STORE)


def _relay_failed() -> JSONResponse:
    return JSONResponse(
        {"ok": False, "error": "relay_failed"},
        status_code=502,
        headers=_NO_STORE,
    )


@router.get("/api/chat/relay")
async def chat_relay_list(request: Request):
    """直接通信が届かない環境向けの取得中継（差分だけ運ぶ）。"""
    _role, token, proof = await _chat_creds(request)
    params = {}
    if token:
        params["token"] = token
    if proof:
        params["proof"] = proof
    after = request.query_params.get("after", "")
    if after and _AFTER_RE.match(after):
        params["after"] = after
    try:
        status, data = await _relay_worker("GET", params, None)
    except Exception:
        return _relay_failed()
    return _relay_response(status, data)


@router.post("/api/chat/relay")
async def chat_relay_post(request: Request):
    """直接通信が届かない環境向けの投稿中継。

    名前と本文だけを中継し、資格はサーバー側で組み立てる。
    連投制限は Worker 側の判定をそのまま返す（中継経由では
    Worker から見た送信元がこのサーバーになるため、複数人が
    同時に中継で投稿すると 429 になることがある。その場合は
    フロントが既存の案内を出し、少し待って再送すれば通る）。
    """
    # Content-Length が無い（chunked 等）場合でも上限を効かせるため、
    # 実バイト数でも判定する（ヘッダーだけだと素通りできた）。
    try:
        if int(request.headers.get("content-length") or 0) > _RELAY_BODY_LIMIT:
            return JSONResponse(
                {"ok": False, "error": "invalid_request"},
                status_code=413, headers=_NO_STORE)
    except ValueError:
        pass
    try:
        raw_body = await request.body()
    except Exception:
        raw_body = b""
    if len(raw_body) > _RELAY_BODY_LIMIT:
        return JSONResponse(
            {"ok": False, "error": "invalid_request"},
            status_code=413, headers=_NO_STORE)
    try:
        import json as _json

        data = _json.loads(raw_body) if raw_body else None
    except Exception:
        data = None
    if not isinstance(data, dict):
        return JSONResponse(
            {"ok": False, "error": "invalid_request"},
            status_code=400, headers=_NO_STORE)
    _role, token, proof = await _chat_creds(request)
    body = {
        "name": data.get("name") if isinstance(data.get("name"), str) else "",
        "text": data.get("text") if isinstance(data.get("text"), str) else "",
        "token": token,
        "proof": proof,
    }
    try:
        status, result = await _relay_worker("POST", {}, body)
    except Exception:
        return _relay_failed()
    return _relay_response(status, result)
