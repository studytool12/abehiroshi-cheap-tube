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
今まで通り Render を通らない。中継が運ぶのは小さな JSON（差分取得）と、v2.54 からは圧縮済みの
チャット写真（1枚最大約420KB、ブラウザキャッシュ前提）だけ。
動画のバイト列のような大きなものは通さない。

bootstrap の役割は「ログイン済みであること」と「ロール」を、
ブラウザが Worker へ直接渡せる形に変換することだけ：
- VIP / owner：既存の合言葉トークン（HttpOnly Cookie の中身）を
  本人のブラウザに返し、ブラウザが Worker へ提示する。
  Worker は既存の vip_tokens 照合で role を確定する。
  個人ユーザー（レベル1以上）は個人トークンを渡し、Worker の
  個人トークン照合で VIP バッジになる（渡さないと proof だけに
  なって FREE 扱いに落ちてしまう）。
- proof2：ランダムな短寿命トークン（"chat2." + token_urlsafe(32)、
  有効期限1時間）。ここが発行し、sha256(proof2) → {有効期限, 世代}
  だけをプロセス内メモリに保持する（生トークンは保存しない）。
  Worker は proof2 のハッシュを /api/chat/introspect へ照会して
  有効性を確認し、世代が KV の session_generation と一致するかも
  毎回見る。owner の一括強制ログアウトで世代が上がると無効になる。
  再起動で発行済みトークンは失効するが、フロントが 401 で
  bootstrap を取り直すので自己回復する。
- proof（旧）：sha256("chatproof:choco_session_ok:<世代>")。世代が
  小さい整数で推測可能なため proof2 へ移行中。第1段階では移行互換
  として併記発行し、Worker も両形式を受理する。第2段階（本番確認後、
  遅くとも 2026-12-21 週1チェックまで）で旧 proof の発行・受理を
  削除する。
トークン保持者にも proof / proof2 を併せて返す。トークンが期限切れ
等で無効でも、ログイン済みなら Worker が proof2 で free として受け
付けるため、チャットだけ 401 で使えなくなることがない。
新しい共有秘密は作らず、既存の Cookie とロール判定をそのまま使う。
中継も同じ資格をサーバー側で組み立てて Worker へ渡すだけで、
ブラウザから受け取ったトークン類は一切信用しない。
"""

import hashlib
import os
import re
import secrets
import time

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
# v2.54: 写真投稿（圧縮済み data URL、base64 部分 約560KB まで）も
# 中継するため上限を引き上げる。本文だけの投稿は従来通り小さい。
# 写真の中継は Render の帯域を使うが、1枚最大約420KB・ブラウザ
# キャッシュ前提で、直接接続できない環境でも写真を使えるようにする。
_RELAY_BODY_LIMIT = 700 * 1024
# 写真の data URL 形式（Worker 側でも同じ検証をする）。
_IMAGE_DATA_URL_RE = re.compile(
    r"^data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$")
_IMAGE_MAX_B64_LENGTH = 560 * 1024

# proof2（ランダム短寿命トークン）の保持。有効期限1時間・上限1万件。
# キーは sha256(proof2) の16進文字列で、生トークンは保存しない。
# 値は (有効期限のUNIX秒, セッション世代)。
_PROOF2_TTL_SECONDS = 3600
_PROOF2_MAX_TOKENS = 10000
_PROOF2_TOKENS: dict[str, tuple[float, int]] = {}
# 中継（relay）専用の proof2 再利用キャッシュ。中継はポーリングの
# たびに呼ばれるため、毎回発行すると introspect 照会が増殖する。
# キーは Cookie の sha256（生 Cookie は保持しない）、値は
# (proof2, 有効期限, 世代)。proof2 はクライアントへ返さず中継内
# だけで使う。bootstrap は従来通り毎回新規発行する。
_RELAY_PROOF2_CACHE: dict[str, tuple[str, float, int]] = {}
_RELAY_PROOF2_REUSE_MARGIN = 600  # 期限の10分前まで再利用
# introspect の入力は {"proof_hash": "<64桁16進>"} だけなので小さい上限でよい。
_INTROSPECT_BODY_LIMIT = 1024
_PROOF_HASH_RE = re.compile(r"^[0-9a-fA-F]{64}$")
# introspect は未認証公開（Worker が叩く）なので IP 単位で制限する。
# videoinfo（100回/60秒）と同じ方式だが、Worker 経由では全ユーザー分が
# Cloudflare の送信元IPに集約されるため、少し緩めの 300回/60秒にする。
# 答えるのは「そのハッシュのトークンが有効か」だけで、トークン自体は
# 256bit ランダムで推測できない。
_INTROSPECT_RATE: dict = {}
_INTROSPECT_RATE_MAX = 300
_INTROSPECT_RATE_WINDOW = 60


def _issue_proof2(generation: int, now: float | None = None) -> str:
    """proof2 を発行し、ハッシュだけを保持する。発行時に期限切れを掃除。"""
    now = time.time() if now is None else now
    for key in [k for k, (exp, _gen) in _PROOF2_TOKENS.items() if exp <= now]:
        del _PROOF2_TOKENS[key]
    # 上限を超える分は古い順（dict の挿入順）に落とす。
    while len(_PROOF2_TOKENS) >= _PROOF2_MAX_TOKENS:
        _PROOF2_TOKENS.pop(next(iter(_PROOF2_TOKENS)), None)
    proof2 = "chat2." + secrets.token_urlsafe(32)
    digest = hashlib.sha256(proof2.encode("utf-8")).hexdigest()
    _PROOF2_TOKENS[digest] = (now + _PROOF2_TTL_SECONDS, generation)
    return proof2


def _introspect_rate_limited(ip: str, now: float | None = None) -> bool:
    now = time.time() if now is None else now
    first_at, count = _INTROSPECT_RATE.get(ip, (now, 0))
    if now - first_at >= _INTROSPECT_RATE_WINDOW:
        first_at, count = now, 0
    count += 1
    if len(_INTROSPECT_RATE) > 10000:
        for k in [k for k, (t, _c) in _INTROSPECT_RATE.items()
                  if now - t >= _INTROSPECT_RATE_WINDOW]:
            _INTROSPECT_RATE.pop(k, None)
    _INTROSPECT_RATE[ip] = (first_at, count)
    return count > _INTROSPECT_RATE_MAX


def _relay_proof2(cookie_value: str, generation: int,
                  now: float | None = None) -> str:
    """中継用 proof2 を再利用する（同じ Cookie・世代なら期限前まで）。"""
    now = time.time() if now is None else now
    key = hashlib.sha256(cookie_value.encode("utf-8")).hexdigest()
    cached = _RELAY_PROOF2_CACHE.get(key)
    if cached is not None:
        proof2, exp, gen = cached
        if gen == generation and exp - _RELAY_PROOF2_REUSE_MARGIN > now:
            return proof2
    for k in [k for k, (_p, exp, _g) in _RELAY_PROOF2_CACHE.items()
              if exp <= now]:
        del _RELAY_PROOF2_CACHE[k]
    while len(_RELAY_PROOF2_CACHE) >= _PROOF2_MAX_TOKENS:
        _RELAY_PROOF2_CACHE.pop(next(iter(_RELAY_PROOF2_CACHE)), None)
    proof2 = _issue_proof2(generation, now)
    _RELAY_PROOF2_CACHE[key] = (proof2, now + _PROOF2_TTL_SECONDS, generation)
    return proof2


async def _chat_creds(request: Request,
                      reuse_proof2: bool = False) -> tuple[str, str, str, str, str]:
    """(role, token, proof, proof2, fixed_name) を返す。bootstrap と中継で共通。

    fixed_name は v2.54 の表示名固定用。owner は "owner"、個人アカウントは
    アカウント名。共有合言葉の VIP と free は個人を特定できないため空で、
    フロントの端末固定に任せる。Worker 側でも同じ固定を強制するので、
    ここは表示（入力欄の固定）のための情報。
    """
    role = await _role_of(request) or "free"
    token = ""
    fixed_name = ""
    if role == "owner":
        token = request.cookies.get(OWNER_COOKIE_NAME, "")
        fixed_name = "owner"
    else:
        # 個人アカウントならレベルによらずアカウント名で固定する。
        user = await current_user(request)
        if user is not None and isinstance(user.get("name"), str) and user["name"].strip():
            fixed_name = user["name"].strip()
        if role == "vip":
            # 個人ユーザー（レベル1以上）なら個人トークンを優先する。
            # 共有 VIP Cookie が期限切れでも個人トークンが有効なら
            # VIP バッジを保てる。個人でなければ共有 VIP トークン。
            if user is not None and isinstance(user.get("level"), int) and user["level"] >= 1:
                token = request.cookies.get(USER_COOKIE_NAME, "")
            if not token:
                token = request.cookies.get(VIP_COOKIE_NAME, "")
        elif user is not None:
            # 一般レベルの個人アカウントも個人トークンを渡す。
            # Worker がアカウント名で表示名を固定できるようにするため
            # （バッジは free のまま）。
            token = request.cookies.get(USER_COOKIE_NAME, "")
    proof = ""
    proof2 = ""
    # v1.71: Cookie は署名付きになったが、旧 proof の照合式は従来の
    # "choco_session_ok:<世代>" 前提のため、世代だけ取り出して同じ
    # proof を作る（第1段階の移行互換。第2段階で削除する）。
    # proof2 は同じ世代に紐づけてランダム発行する。
    import core

    parsed = core.parse_session_cookie(request.cookies.get(AUTH_COOKIE_NAME, ""))
    if parsed is not None:
        proof = hashlib.sha256(
            f"chatproof:choco_session_ok:{parsed[0]}".encode("utf-8")
        ).hexdigest()
        cookie_value = request.cookies.get(AUTH_COOKIE_NAME, "")
        proof2 = (_relay_proof2(cookie_value, parsed[0]) if reuse_proof2
                  else _issue_proof2(parsed[0]))
    return role, token, proof, proof2, fixed_name


@router.get("/api/chat/bootstrap")
async def chat_bootstrap(request: Request):
    # AuthMiddleware を通っている時点でログイン済み（未ログインは
    # /login へ飛ばされる）。ここではロールと Worker 用の資格だけ返す。
    role, token, proof, proof2, fixed_name = await _chat_creds(request)
    return JSONResponse(
        {"ok": True, "role": role, "token": token,
         "proof": proof, "proof2": proof2,
         # v2.54: 表示名固定。空でなければフロントは入力欄を固定する。
         "fixedName": fixed_name},
        headers=_NO_STORE,
    )


@router.post("/api/chat/introspect")
async def chat_introspect(request: Request):
    """Worker からの proof2 照会に答える（未認証公開）。

    入力は {"proof_hash": sha256(proof2) の16進文字列}。ハッシュで
    受けるので、照会経路やログから漏れても proof としては使えない
    （Worker 側で再度ハッシュ化され一致しない）。答えるのは有効か
    どうかと、発行時の世代・有効期限だけ。
    世代の最終判定は Worker が KV の session_generation と照合して
    行う。ここでも現在の世代が分かる場合は不一致を無効にする
    （多層防御）。世代が取得できないときは無効にせず Worker 判定に
    任せる（取得障害でチャットを止めないため）。
    """
    import core

    if _introspect_rate_limited(core.client_ip_from(request)):
        return JSONResponse(
            {"ok": False, "error": "rate_limited"},
            status_code=429,
            headers={**_NO_STORE, "Retry-After": str(_INTROSPECT_RATE_WINDOW)},
        )
    try:
        if int(request.headers.get("content-length") or 0) > _INTROSPECT_BODY_LIMIT:
            return JSONResponse({"ok": False}, headers=_NO_STORE)
    except ValueError:
        pass
    try:
        raw_body = await request.body()
    except Exception:
        raw_body = b""
    if len(raw_body) > _INTROSPECT_BODY_LIMIT:
        return JSONResponse({"ok": False}, headers=_NO_STORE)
    try:
        import json as _json

        data = _json.loads(raw_body) if raw_body else None
    except Exception:
        data = None
    proof_hash = data.get("proof_hash") if isinstance(data, dict) else None
    if not isinstance(proof_hash, str) or not _PROOF_HASH_RE.match(proof_hash):
        return JSONResponse({"ok": False}, headers=_NO_STORE)
    entry = _PROOF2_TOKENS.get(proof_hash.lower())
    now = time.time()
    if entry is None or entry[0] <= now:
        if entry is not None:
            _PROOF2_TOKENS.pop(proof_hash.lower(), None)
        return JSONResponse({"ok": False}, headers=_NO_STORE)
    exp, generation = entry
    try:
        current = await core.get_session_generation()
    except Exception:
        current = None
    if current is not None and current != generation:
        return JSONResponse({"ok": False}, headers=_NO_STORE)
    return JSONResponse(
        {"ok": True, "generation": generation, "exp": int(exp)},
        headers=_NO_STORE,
    )


async def _relay_worker(method: str, params: dict, body: dict | None,
                        path: str = "/api/chat"):
    """Worker の /api/chat（既読は /api/chat/read）を呼ぶ。

    戻り値：(HTTP status, JSON dict)。
    届かない・JSON でないときは例外を投げる（呼び出し側で 502 にする）。
    テストではこの関数を差し替える。
    """
    import httpx

    import core

    client = await core.get_client()
    resp = await client.request(
        method,
        f"{_WORKER_BASE_URL}{path}",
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
    _role, token, proof, proof2, _fixed = await _chat_creds(request, reuse_proof2=True)
    params = {}
    if token:
        params["token"] = token
    # proof パラメータには proof2 を優先して入れる（Worker が形式で
    # 判別する）。proof2 が無いときだけ旧 proof を渡す。
    if proof2 or proof:
        params["proof"] = proof2 or proof
    after = request.query_params.get("after", "")
    if after and _AFTER_RE.match(after):
        params["after"] = after
    # v2.58: 自分が投稿禁止か判定するため表示名も運ぶ（判定は Worker）。
    name = request.query_params.get("name", "")
    if name and len(name) <= 20:
        params["name"] = name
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
    _role, token, proof, proof2, _fixed = await _chat_creds(request, reuse_proof2=True)
    # v2.55: 既読位置の記録も同じ中継口で運ぶ（action: "read"）。
    # 資格は投稿と同じくサーバー側で組み立てる。
    if data.get("action") == "read":
        up_to = data.get("upTo") if isinstance(data.get("upTo"), str) else ""
        if not re.fullmatch(r"[0-9]{1,16}:[A-Za-z0-9_-]{1,32}", up_to):
            return JSONResponse(
                {"ok": False, "error": "invalid_request"},
                status_code=400, headers=_NO_STORE)
        read_body = {
            "name": data.get("name") if isinstance(data.get("name"), str) else "",
            "upTo": up_to,
            "token": token,
            "proof": proof2 or proof,
        }
        try:
            status, result = await _relay_worker(
                "POST", {}, read_body, path="/api/chat/read")
        except Exception:
            return _relay_failed()
        return _relay_response(status, result)
    body = {
        "name": data.get("name") if isinstance(data.get("name"), str) else "",
        "text": data.get("text") if isinstance(data.get("text"), str) else "",
        "token": token,
        # GET 中継と同じく proof 欄に proof2 を優先して入れる。
        "proof": proof2 or proof,
    }
    # v2.58: 返信先 id も運ぶ（引用内容は Worker が実在確認して写す）。
    reply_to_id = data.get("replyToId")
    if isinstance(reply_to_id, str) and re.fullmatch(
            r"[0-9]{1,16}:[A-Za-z0-9_-]{1,32}", reply_to_id):
        body["replyToId"] = reply_to_id
    # v2.54: 写真（圧縮済み data URL）も中継する。形式と大きさは
    # ここでも検証し、不正なら Worker へ送らずに弾く。
    image = data.get("image")
    if image:
        # base64 部分の長さで判定する（Worker 側の上限と揃える）。
        b64_length = len(image.split(",", 1)[1]) if isinstance(image, str) and "," in image else 0
        if (not isinstance(image, str)
                or b64_length > _IMAGE_MAX_B64_LENGTH
                or not _IMAGE_DATA_URL_RE.match(image)):
            return JSONResponse(
                {"ok": False, "error": "invalid_image"},
                status_code=400, headers=_NO_STORE)
        body["image"] = image
    try:
        status, result = await _relay_worker("POST", {}, body)
    except Exception:
        return _relay_failed()
    return _relay_response(status, result)


@router.get("/api/chat/relay-image")
async def chat_relay_image(request: Request):
    """直接通信が届かない環境向けの写真取得中継（v2.54）。

    Worker の /api/chat/image をサーバー側の資格で呼び、写真バイト列を
    そのまま流す。写真は投稿後に変わらないのでブラウザには private の
    長期キャッシュを許し、同じ写真で Render の帯域を繰り返し使わない。
    """
    from fastapi.responses import Response

    image_id = request.query_params.get("id", "")
    if not re.fullmatch(r"[0-9]{1,16}:[A-Za-z0-9_-]{1,32}", image_id):
        return JSONResponse(
            {"ok": False, "error": "not_found"},
            status_code=404, headers=_NO_STORE)
    _role, token, proof, proof2, _fixed = await _chat_creds(
        request, reuse_proof2=True)
    params = {"id": image_id}
    if token:
        params["token"] = token
    if proof2 or proof:
        params["proof"] = proof2 or proof
    try:
        import httpx

        import core

        client = await core.get_client()
        resp = await client.get(
            f"{_WORKER_BASE_URL}/api/chat/image",
            params=params,
            timeout=httpx.Timeout(connect=5.0, read=15.0, write=5.0, pool=5.0),
        )
    except Exception:
        return _relay_failed()
    if resp.status_code != 200:
        # 閉鎖・未ログイン・不存在は Worker の判定をそのまま返す。
        try:
            data = resp.json()
        except Exception:
            data = {"ok": False, "error": "relay_failed"}
        if not isinstance(data, dict):
            data = {"ok": False, "error": "relay_failed"}
        return _relay_response(resp.status_code, data)
    content_type = resp.headers.get("content-type", "")
    if content_type not in ("image/jpeg", "image/png", "image/webp"):
        return _relay_failed()
    return Response(
        content=resp.content,
        media_type=content_type,
        headers={
            "Cache-Control": "private, max-age=604800, immutable",
            "X-Content-Type-Options": "nosniff",
        },
    )
