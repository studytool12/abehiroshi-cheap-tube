"""独自チャットの入口（/api/chat/bootstrap）。

チャット本体（メッセージの読み書き・保存）は Cloudflare Worker
（/api/chat）が担い、メッセージは Worker の KV に保存される。
このサーバー（Render）はチャットのトラフィックを中継しないので、
帯域はページ表示とこの bootstrap の応答だけしか使わない。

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
"""

import hashlib

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from routers.users import USER_COOKIE_NAME, current_user
from routers.vip import OWNER_COOKIE_NAME, VIP_COOKIE_NAME, _role_of

router = APIRouter()

AUTH_COOKIE_NAME = "choco_auth"
_NO_STORE = {"Cache-Control": "no-store"}


@router.get("/api/chat/bootstrap")
async def chat_bootstrap(request: Request):
    # AuthMiddleware を通っている時点でログイン済み（未ログインは
    # /login へ飛ばされる）。ここではロールと Worker 用の資格だけ返す。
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
    session = request.cookies.get(AUTH_COOKIE_NAME, "")
    if session:
        proof = hashlib.sha256(f"chatproof:{session}".encode("utf-8")).hexdigest()
    return JSONResponse(
        {"ok": True, "role": role, "token": token, "proof": proof},
        headers=_NO_STORE,
    )
