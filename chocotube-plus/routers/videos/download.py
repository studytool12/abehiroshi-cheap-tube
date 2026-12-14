import asyncio
import hashlib
import os
import time
from urllib.parse import parse_qs, quote, urlparse

import httpx
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse

import core
from routers.users import (
    LEVELS,
    LEVEL_PREMIUM,
    LEVEL_VIP,
    USER_COOKIE_NAME,
)
from routers.vip import VIP_COOKIE_NAME, WORKER_BASE_URL, _role_of, _tier_of, _worker_verify

router = APIRouter()

# v1.18 VIP 区別化：ダウンロードは VIP 以上だけ。一般は禁止、
# VIP は 1 日 10 回まで、プレミアムは 1 日 30 回まで、owner は無制限
# （v1.46 レベル確定仕様。回数は Cloudflare Worker の KV で数える）。
# 上限の定義は routers.users の LEVELS / SHARED_VIP_DL_DAILY_LIMIT が正で、
# Worker 側の定数と一致させる。サムネイル（ytimg）は画像のため対象外。
_DL_UPGRADE_MESSAGE = (
    "ダウンロードはVIP専用です。設定のVIPタブから合言葉で"
    "アップグレードしてください。"
)
# 上限回数はレベルで違うため、文面に回数は書かない（実際の残り回数は
# /api/dl/status が Worker の値で返す）。
_DL_LIMIT_MESSAGE = (
    "今日のダウンロード回数を使い切りました。"
    "明日またお試しください。"
)
# v1.29 緊急帯域保護モード：free のダウンロードは止まる。
_DL_EMERGENCY_MESSAGE = (
    "緊急帯域保護モード中のため、今はダウンロードできません。"
    "しばらく経ってからもう一度お試しください。"
)


# v1.79 安定化：Worker 呼び出しの一時的なネットワーク失敗で全体を
# 落とさないためのリトライ方針。
# - 状態取得（GET）は冪等なので、接続系・プロトコル系の失敗で1回だけ再試行。
# - consume（POST）は回数を消費する非冪等な操作なので、リクエストが
#   サーバーに届いていないことが確実な ConnectError のときだけ1回再試行する
#   （応答ロスト時に再試行すると二重消費になるため、それ以外は再試行しない）。
_DL_WORKER_TIMEOUT = httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0)
_DL_GET_RETRYABLE = (httpx.ConnectError, httpx.RemoteProtocolError, httpx.PoolTimeout, httpx.ReadTimeout)


async def _worker_dl_consume(token: str, target_url: str = "") -> tuple[bool, dict]:
    """Worker の /api/dl/consume を呼ぶ。戻り値：(通信成功, JSON)。
    v2.15: target_url を渡すと、Worker が対象URLに束縛した領収書を
    発行する。プロキシで上流が失敗したときに1回だけ返金される。"""
    payload: dict = {"token": token}
    if target_url:
        payload["targetHash"] = hashlib.sha256(target_url.encode()).hexdigest()
    client = await core.get_client()
    for attempt in range(2):
        try:
            resp = await client.post(
                f"{WORKER_BASE_URL}/api/dl/consume",
                json=payload,
                timeout=_DL_WORKER_TIMEOUT,
            )
            try:
                data = resp.json()
            except Exception:
                return False, {}
            if not isinstance(data, dict):
                return False, {}
            return resp.status_code == 200, data
        except httpx.ConnectError:
            if attempt == 0:
                await asyncio.sleep(0.3)
                continue
            return False, {}
        except Exception:
            return False, {}
    return False, {}


async def _worker_dl_status(token: str) -> dict | None:
    """Worker の /api/dl/status を呼ぶ。失敗時は None（残り回数不明）。

    以前は失敗時に Free（残り0回）として返していたため、VIP・
    プレミアムの画面に「あと0回」と誤表示されていた。"""
    client = await core.get_client()
    for attempt in range(2):
        try:
            resp = await client.get(
                f"{WORKER_BASE_URL}/api/dl/status",
                params={"token": token},
                timeout=_DL_WORKER_TIMEOUT,
            )
            if resp.status_code == 200:
                data = resp.json()
                return data if isinstance(data, dict) else None
            break
        except _DL_GET_RETRYABLE:
            if attempt == 0:
                await asyncio.sleep(0.3)
                continue
        except Exception:
            break
    return None


async def _dl_token_of(request: Request) -> str:
    """ダウンロード回数のカウントに使うトークン。
    共有 VIP クッキーか、個人ユーザー（v1.78）のクッキーのどちらか。
    Worker はどちらのトークンでも、その人のレベルに応じた上限で数える。

    判定順は _role_of / _tier_of と揃える（有効な共有 VIP が先）。
    ただし期限切れ等の無効な共有 VIP クッキーが残っていると、
    個人ユーザーで VIP・プレミアムなのに無効トークンで数えに行き、
    consume が 403 になってダウンロードできなくなっていた。
    無効な共有クッキーは飛ばして個人トークンを使う
    （_worker_verify は5分キャッシュ済みなので追加の往復はほぼ無い）。"""
    vip_token = request.cookies.get(VIP_COOKIE_NAME)
    user_token = request.cookies.get(USER_COOKIE_NAME)
    if vip_token and (not user_token or await _worker_verify(vip_token) in ("vip", "owner")):
        return vip_token
    return user_token or vip_token or ""


@router.get("/api/dl/status")
async def api_dl_status(request: Request):
    """今日のダウンロード権限と残り回数を返す（画面表示用）。
    一般は limit 0、owner は unlimited。

    role は互換のため従来通り "free" / "vip" / "owner"
    （プレミアムも "vip"。視聴画面のモーダル等がこの値で判定する）。
    レベルの区別が要る画面向けに tier（"general" / "vip" /
    "premium" / "owner"）も併せて返す。以前はプレミアムでも
    role しか無く、ダウンロード画面のプレミアム表示が働かなかった。
    Worker に届かないときは remaining を None（不明）にする。
    「あと0回」と誤表示しないため。"""
    tier = await _tier_of(request)
    emergency = await core.is_emergency()
    if tier == "owner":
        return {"ok": True, "role": "owner", "tier": "owner", "unlimited": True, "used": 0, "remaining": None, "limit": None, "emergency": emergency}
    if tier in ("vip", "premium"):
        fallback_limit = LEVELS[LEVEL_PREMIUM if tier == "premium" else LEVEL_VIP]["dl_daily_limit"]
        data = await _worker_dl_status(await _dl_token_of(request))
        if not data or data.get("role") == "free":
            # Worker 不達、またはトークンが解決できなかった。
            # 残りは不明として返す（上限はレベル仕様の値）。
            return {
                "ok": True,
                "role": "vip",
                "tier": tier,
                "used": None,
                "remaining": None,
                "limit": fallback_limit,
                "emergency": emergency,
            }
        return {
            "ok": True,
            "role": "vip",
            "tier": tier,
            "used": data.get("used", 0),
            "remaining": data.get("remaining"),
            "limit": data.get("limit", fallback_limit),
            "emergency": emergency,
        }
    return {"ok": True, "role": "free", "tier": "general", "used": 0, "remaining": 0, "limit": 0, "emergency": emergency}


async def _worker_view_consume(ip: str, user_token: str | None = None, vip_token: str | None = None) -> dict | None:
    """Worker の /api/view/consume を呼ぶ。失敗時は None（通す）。
    v1.79: consume は非冪等なので、未到達が確実な ConnectError のときだけ再試行。
    v1.78: 個人ユーザーのときは userToken も送る。Worker が対応していれば
    その人単位で数え、未対応なら従来通り IP 単位で数える
    （余分なフィールドは Worker 側で無視される）。
    v1.46: 共有 VIP のときは vipToken も送る。Worker はレベル別の上限で
    数える（一般 5回／VIP 50回／プレミアム・owner は無制限で数えない）。"""
    payload: dict = {"ip": ip}
    if user_token:
        payload["userToken"] = user_token
    if vip_token:
        payload["vipToken"] = vip_token
    client = await core.get_client()
    for attempt in range(2):
        try:
            resp = await client.post(
                f"{WORKER_BASE_URL}/api/view/consume",
                json=payload,
                timeout=_DL_WORKER_TIMEOUT,
            )
            if resp.status_code == 200:
                data = resp.json()
                return data if isinstance(data, dict) else None
            return None
        except httpx.ConnectError:
            if attempt == 0:
                await asyncio.sleep(0.3)
                continue
            return None
        except Exception:
            return None
    return None


async def _worker_view_status(ip: str, user_token: str | None = None, vip_token: str | None = None) -> dict | None:
    """Worker の /api/view/status を呼ぶ。失敗時は None。
    v1.79: GET は冪等なので一時的な失敗で1回だけ再試行する。
    v1.46: 個人トークン・共有 VIP トークンも渡し、その人の単位の残りを引く。"""
    params: dict = {"ip": ip}
    if user_token:
        params["userToken"] = user_token
    if vip_token:
        params["vipToken"] = vip_token
    client = await core.get_client()
    for attempt in range(2):
        try:
            resp = await client.get(
                f"{WORKER_BASE_URL}/api/view/status",
                params=params,
                timeout=_DL_WORKER_TIMEOUT,
            )
            if resp.status_code == 200:
                data = resp.json()
                return data if isinstance(data, dict) else None
            return None
        except _DL_GET_RETRYABLE:
            if attempt == 0:
                await asyncio.sleep(0.3)
                continue
            return None
        except Exception:
            return None
    return None


@router.get("/api/view/status")
async def api_view_status(request: Request):
    """今日の視聴権限と残り回数を返す（画面表示用）。
    v1.46 レベル確定仕様：一般は 1 日 5 回まで、VIP は 1 日 50 回まで、
    プレミアム／owner は無制限。一般と VIP は Worker で数えた残りを返す。"""
    from routers.users import LEVELS, LEVEL_GENERAL, LEVEL_VIP
    from routers.vip import _tier_of

    tier = await _tier_of(request)
    if tier in ("owner", "premium"):
        return {"ok": True, "role": tier, "unlimited": True, "used": 0, "remaining": None, "limit": None}
    ip = core.client_ip_from(request)
    limit = LEVELS[LEVEL_VIP]["view_daily_limit"] if tier == "vip" else LEVELS[LEVEL_GENERAL]["view_daily_limit"]
    data = await _worker_view_status(
        ip,
        user_token=request.cookies.get(USER_COOKIE_NAME),
        vip_token=request.cookies.get(VIP_COOKIE_NAME),
    )
    if data is None:
        return {"ok": True, "role": tier, "used": 0, "remaining": limit, "limit": limit}
    if data.get("unlimited"):
        return {"ok": True, "role": tier, "unlimited": True, "used": 0, "remaining": None, "limit": None}
    return {"ok": True, "role": tier, "used": data.get("used", 0), "remaining": data.get("remaining", limit), "limit": data.get("limit", limit)}

# Public base URL of the user's PC download proxy (ngrok fixed domain).
# When it is reachable, via=pc downloads are 302-redirected straight to the
# PC so the media bytes never pass through this server (Render free-tier
# bandwidth is only 5 GB/month). COMPANION_DL_PUBLIC_BASE overrides it.
_DL_PUBLIC_BASE = os.environ.get(
    "COMPANION_DL_PUBLIC_BASE", "https://hangup-qualm-census.ngrok-free.dev"
).rstrip("/")

# Liveness probe for the public base: short timeout, result cached in
# memory for a short while so /download does not probe on every request.
_DL_PROBE_TTL = 60.0
_dl_probe_cache: dict = {"time": None, "alive": False}
_dl_probe_lock = asyncio.Lock()


async def _dl_public_alive() -> bool:
    if not _DL_PUBLIC_BASE:
        return False
    # ロックで直列化し、キャッシュ失効直後の並行ダウンロードが
    # 全員プローブ（最大数秒）を撃たないようにする。
    async with _dl_probe_lock:
        now = time.monotonic()
        cached_at = _dl_probe_cache["time"]
        if cached_at is not None and now - cached_at < _DL_PROBE_TTL:
            return bool(_dl_probe_cache["alive"])
        alive = False
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(connect=2.0, read=3.0, write=2.0, pool=2.0)) as probe:
                resp = await probe.get(f"{_DL_PUBLIC_BASE}/dl")
                # ngrok answers with its own error page (Ngrok-Error-Code
                # header, e.g. ERR_NGROK_3200) while the tunnel is down; any
                # other response means the PC endpoint itself answered.
                alive = "ngrok-error-code" not in resp.headers
        except Exception:
            alive = False
        _dl_probe_cache.update(time=time.monotonic(), alive=alive)
        return alive

# Downloads use a dedicated client: the shared client's 5s connect timeout
# is too tight for media hosts, and its 18s read timeout can abort slow
# large-file streams.
_DL_TIMEOUT = httpx.Timeout(connect=20.0, read=60.0, write=20.0, pool=20.0)

# v1.79: 中継用クライアントはリクエストごとに作らず共有する。以前は
# /download のたびに新規クライアントを作っていたため、PC中継
# （Funnel / ngrok）への TLS ハンドシェイクが毎回発生し、接続の
# 張り直しが不安定さと遅さの原因になっていた。共有クライアントでは
# keepalive で接続を再利用する。ストリーム終了時に閉じるのは
# レスポンスだけで、クライアント自体は閉じない。
_dl_relay_client: httpx.AsyncClient | None = None


def _get_dl_relay_client() -> httpx.AsyncClient:
    global _dl_relay_client
    if _dl_relay_client is None or _dl_relay_client.is_closed:
        _dl_relay_client = httpx.AsyncClient(timeout=_DL_TIMEOUT, follow_redirects=True)
    return _dl_relay_client

# This proxy exists so browsers save files with a proper name instead of
# playing them. Only allow the media hosts the app actually produces URLs
# for, so the endpoint cannot be abused as an open proxy.
_ALLOWED_HOST_SUFFIXES = (".googlevideo.com", ".ytimg.com")


def _host_allowed(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host:
        return False
    return any(host == suffix[1:] or host.endswith(suffix) for suffix in _ALLOWED_HOST_SUFFIXES)


# 二重消費防止：同じ人が同じファイル（URL＋ファイル名）を短時間に
# 再要求しても、回数は1回だけ数える。対象は二重クリック、ブラウザや
# ダウンロードマネージャの再試行・レジューム（Range 付き再要求。
# via=pc の中継経路では /download 自体に再要求が来る）、上流失敗後の
# やり直し。プロセス内メモリのみで、再起動で消える（その場合は
# 従来通り数えるだけ）。キーはトークンを含むためハッシュ化して持つ。
_DL_DEDUPE_TTL = 600.0
_DL_DEDUPE_MAX = 1000
_dl_recent_consumes: dict[str, float] = {}
_dl_consume_locks: dict[str, asyncio.Lock] = {}
_dl_consume_lock_refs: dict[str, int] = {}


def _dl_dedupe_identity(url: str, filename: str) -> str:
    """二重消費防止の同一性キー。

    署名URLは再解析のたびに変わるため、URL全体をキーにすると
    上流403後の再解析→再要求で二重消費していた。googlevideo の
    id（コンテンツ識別子）＋itag（形式）＋ファイル名で同一視する。
    id が取れないURLは従来通りURL全体を使う。"""
    try:
        qs = parse_qs(urlparse(url).query)
        content_id = (qs.get("id") or [""])[0]
        itag = (qs.get("itag") or [""])[0]
    except Exception:
        content_id = itag = ""
    if content_id:
        return f"{content_id}\0{itag}\0{filename}"
    return f"{url}\0{filename}"


async def _consume_download(request: Request, role: str | None, url: str, filename: str,
                            want_receipt: bool = False) -> tuple[JSONResponse | None, str | None]:
    """VIP のダウンロード回数を1回消費する。owner は数えない。
    戻り値：(エラー応答 or None, 領収書 or None)。
    v2.15: want_receipt のときだけ領収書を受け取り、Workerプロキシへ
    渡す（上流失敗時に返金される）。二重消費防止に当たった再要求では
    新たに消費していないため領収書は無い。
    同じファイルへの並行要求だけをキー別ロックで直列化し、
    二重クリックでも二重消費しない（別ファイル同士は並行のまま）。"""
    if role != "vip":
        return None, None
    token = await _dl_token_of(request)
    key = hashlib.sha256(
        f"{token}\0{_dl_dedupe_identity(url, filename)}".encode()).hexdigest()
    lock = _dl_consume_locks.setdefault(key, asyncio.Lock())
    _dl_consume_lock_refs[key] = _dl_consume_lock_refs.get(key, 0) + 1
    try:
        async with lock:
            now = time.monotonic()
            seen_at = _dl_recent_consumes.get(key)
            if seen_at is not None and now - seen_at < _DL_DEDUPE_TTL:
                return None, None
            ok, data = await _worker_dl_consume(token, url if want_receipt else "")
            if not ok:
                return JSONResponse(
                    {"error": "download_unavailable", "message": "認証サーバーに接続できませんでした。しばらく経ってからもう一度お試しください。"},
                    status_code=502,
                ), None
            if not data.get("allowed"):
                return JSONResponse(
                    {"error": "download_limit", "message": _DL_LIMIT_MESSAGE},
                    status_code=403,
                ), None
            if len(_dl_recent_consumes) >= _DL_DEDUPE_MAX:
                for stale in [k for k, t in _dl_recent_consumes.items() if now - t >= _DL_DEDUPE_TTL]:
                    del _dl_recent_consumes[stale]
                while len(_dl_recent_consumes) >= _DL_DEDUPE_MAX:
                    # 全消しすると他人の二重消費防止まで消えて再カウント
                    # になるため、一番古いものだけ落とす。
                    oldest = min(_dl_recent_consumes, key=_dl_recent_consumes.get)
                    del _dl_recent_consumes[oldest]
            _dl_recent_consumes[key] = now
            receipt = data.get("receipt")
            return None, receipt if isinstance(receipt, str) and receipt else None
    finally:
        # 参照カウントで掃除する。従来は上限超過時に未使用ロックを
        # 一括削除していたため、削除直前に参照を取得した要求と
        # 新規ロックを作った要求が並行し、二重消費し得た。
        refs = _dl_consume_lock_refs.get(key, 1) - 1
        if refs <= 0:
            _dl_consume_lock_refs.pop(key, None)
            if _dl_consume_locks.get(key) is lock:
                _dl_consume_locks.pop(key, None)
        else:
            _dl_consume_lock_refs[key] = refs


@router.get("/download")
async def download(request: Request, url: str = Query(...), filename: str = Query(default="download"), via: str = Query(default="")):
    # HEAD は回数を消費しない。Starlette は GET ルートに HEAD も
    # 通すため、そのままだとリンクチェッカーやダウンロード
    # マネージャの事前確認だけで1回消費してしまう。
    if request.method == "HEAD":
        return JSONResponse(
            {"error": "method_not_allowed", "message": "HEADではダウンロードできません。"},
            status_code=405,
        )
    if not _host_allowed(url):
        return JSONResponse(
            {"error": "host_not_allowed", "message": "このURLはダウンロードできません。ダウンロードページから解析し直してください。"},
            status_code=400,
        )
    filename = (filename or "").strip()[:200] or "download"
    # v1.18 VIP 区別化：メディアのダウンロードは VIP 以上だけ。
    # サムネイル（ytimg）は画像のため対象外。
    # 回数の消費は、実際に渡せることが分かってから行う
    # （PC中継オフ・上流失敗で回数だけ失わないため）。
    host = (urlparse(url).hostname or "").lower()
    is_thumbnail = host.endswith(".ytimg.com") or host == "ytimg.com"
    role = None
    if not is_thumbnail:
        role = await _role_of(request)
        if role is None:
            # v1.29: 緊急帯域保護モードのときは free のダウンロードは止まる
            # （普段から free は VIP 専用のため止まっているが、理由を分けて伝える）。
            if await core.is_emergency():
                return JSONResponse(
                    {"error": "download_emergency", "message": _DL_EMERGENCY_MESSAGE},
                    status_code=403,
                )
            return JSONResponse(
                {"error": "download_requires_vip", "message": _DL_UPGRADE_MESSAGE},
                status_code=403,
            )
    if via != "pc":
        is_googlevideo = host.endswith(".googlevideo.com") or host == "googlevideo.com"
        consume_error, receipt = await _consume_download(
            request, role, url, filename, want_receipt=is_googlevideo)
        if consume_error is not None:
            return consume_error
        # 帯域削減: 動画バイト列をこのサーバー経由で中継しない。
        # サーバー中継が残るのは via=pc（自宅PC中継）だけ。
        if is_googlevideo:
            # v1.50: googlevideo の URL は解決した出口 IP に紐づく場合が
            # あり、サーバー側（Worker／Vercel／GAS 等）で解決した URL を
            # ブラウザが直接開くと 403（権限がない）になることがある
            # （v1.49 で実測）。回数カウントと権限チェックはこの
            # エンドポイントで済んでいるため、バイト列の取得は
            # Cloudflare Worker のプロキシへ 302 で誘導する。バイト列は
            # Cloudflare を通るので Render の帯域は消費しない。
            # サムネイル（ytimg）は IP 紐付けがないため従来通り直接。
            proxy_url = (
                f"{WORKER_BASE_URL}/api/dl/proxy"
                f"?u={quote(url, safe='')}&f={quote(filename, safe='')}"
            )
            if receipt:
                proxy_url += f"&r={quote(receipt, safe='')}"
            return RedirectResponse(url=proxy_url, status_code=302)
        return RedirectResponse(url=url, status_code=302)
    targets = [url]
    if via == "pc":
        from routers.videos.watch import _COMP_EXT_SECRET, _COMP_EXT_URLS

        if await _dl_public_alive():
            consume_error, _receipt = await _consume_download(request, role, url, filename)
            if consume_error is not None:
                return consume_error
            # Preferred path (bandwidth saving): hand the browser straight
            # to the PC's public /dl endpoint with a 302. The media bytes
            # flow PC -> browser only; this server just returns the small
            # redirect, so no download traffic counts against Render.
            return RedirectResponse(
                url=f"{_DL_PUBLIC_BASE}/dl?u={quote(url, safe='')}"
                f"&f={quote(filename, safe='')}&t={quote(_COMP_EXT_SECRET, safe='')}",
                status_code=302,
            )
        # Fallback (public tunnel down): the previous Render-relayed stream.
        # The browser never talks to the PC directly here: ts.net is
        # blocked by the user's web filter, and googlevideo refuses this
        # server's own datacenter IP (403). So relay through the download
        # proxy on the user's PC, reached server-side over the Funnel /dl
        # mount; the PC fetches the media from the home IP and we stream it
        # through. This fallback DOES consume Render bandwidth, which is
        # why the redirect above is preferred whenever the tunnel is up.
        # Hosts are tried in order (primary PC, then the fallback PC).
        if not _COMP_EXT_URLS:
            # v1.4 (#4): PC中継がオフであることが分かる文言にする
            return JSONResponse(
                {"error": "PC中継がオフです。自宅PCを起動して中継（companion）を開いてから、もう一度お試しください。PCがオフの間はPC経由ダウンロードは使えません。"},
                status_code=502,
            )
        targets = [
            f"{base}/dl?u={quote(url, safe='')}"
            f"&f={quote(filename, safe='')}&t={quote(_COMP_EXT_SECRET, safe='')}"
            for base in _COMP_EXT_URLS
        ]
    client = _get_dl_relay_client()
    try:
        headers = {}
        range_header = request.headers.get("range")
        if range_header:
            headers["Range"] = range_header
        upstream = None
        last_status = None
        for target in targets:
            req = client.build_request("GET", target, headers=headers)
            try:
                candidate = await client.send(req, stream=True)
            except Exception:
                continue  # host unreachable: try the next one
            if candidate.is_success:
                upstream = candidate
                break
            last_status = candidate.status_code
            await candidate.aclose()
        if upstream is None:
            if via == "pc":
                # v1.4 (#4): PC中継のホストに届かなかった = PCオフ・中継停止が原因
                return JSONResponse(
                    {"error": "PC中継に接続できませんでした。自宅PCが起動しているか、中継（ngrok / Tailscale）が有効か確認してから、もう一度お試しください。"},
                    status_code=502,
                )
            return JSONResponse(
                {"error": "download_failed", "message": f"ダウンロード元がエラー（HTTP {last_status}）を返しました。ダウンロードページから解析し直してください。" if last_status else "ダウンロードに失敗しました。ダウンロードページから解析し直してください。"},
                status_code=502,
            )

        # 上流が成功応答を返してから回数を消費する。ここで上限に
        # 当たったら、バイト列は読まずに閉じて理由を返す。
        consume_error, _receipt = await _consume_download(request, role, url, filename)
        if consume_error is not None:
            await upstream.aclose()
            return consume_error

        response_headers = {
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
            "Content-Type": upstream.headers.get("content-type", "application/octet-stream"),
        }
        for name in ("content-length", "content-range", "accept-ranges"):
            value = upstream.headers.get(name)
            if value:
                response_headers[name.title()] = value

        async def stream_body():
            try:
                async for chunk in upstream.aiter_bytes():
                    yield chunk
            finally:
                # 共有クライアントは閉じない（次のダウンロードで再利用）。
                await upstream.aclose()

        return StreamingResponse(stream_body(), status_code=upstream.status_code, headers=response_headers)
    except Exception:
        if via == "pc":
            # v1.4 (#4): 原因がPC中継側であることを明示する
            return JSONResponse(
                {"error": "PC中継経由のダウンロードに失敗しました。自宅PCが起動しているか、中継（ngrok / Tailscale）が有効か確認してから、もう一度お試しください。"},
                status_code=502,
            )
        return JSONResponse(
            {"error": "download_failed", "message": "ダウンロードに失敗しました。ダウンロードページから解析し直してください。"},
            status_code=502,
        )
