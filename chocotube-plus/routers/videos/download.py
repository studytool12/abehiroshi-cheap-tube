import asyncio
import hashlib
import html
import os
import time
from urllib.parse import parse_qs, quote, urlparse

import httpx
from fastapi import APIRouter, Query, Request
from fastapi.responses import HTMLResponse, RedirectResponse, StreamingResponse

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


def _dl_error_page(message: str, status_code: int) -> HTMLResponse:
    """/download のエラー表示。

    /download はブラウザ遷移で開くため、JSONで返すと日本語が
    文字化けしたり download.json として保存されたりする
    （2026-12-20 owner報告：DavidCyril取得元のダウンロードが
    文字化けページ／download.json になる）。charset付きHTMLで
    理由が読める形にする。"""
    body = f"""<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ダウンロードできません</title>
<style>
body{{font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans",sans-serif;
margin:0;padding:48px 20px;background:#f2f2f7;color:#1c1c1e}}
.card{{max-width:480px;margin:0 auto;background:#fff;border-radius:20px;
padding:28px 24px;box-shadow:0 8px 32px rgba(0,0,0,.08)}}
h1{{font-size:20px;margin:0 0 12px}}
p{{font-size:15px;line-height:1.7;margin:0 0 20px;color:#3a3a3c}}
a{{display:inline-block;background:#007aff;color:#fff;text-decoration:none;
border-radius:12px;padding:12px 20px;font-size:15px;font-weight:600}}
@media(prefers-color-scheme:dark){{body{{background:#000;color:#fff}}
.card{{background:#1c1c1e}}p{{color:#d1d1d6}}}}
</style></head><body><div class="card">
<h1>ダウンロードできません</h1>
<p>{html.escape(message)}</p>
<a href="javascript:history.back()">戻る</a>
</div></body></html>"""
    return HTMLResponse(body, status_code=status_code,
                        headers={"Cache-Control": "private, no-store"})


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

# This proxy exists so browsers save files with a proper name instead of
# playing them. Only allow the media hosts the app actually produces URLs
# for, so the endpoint cannot be abused as an open proxy.
_ALLOWED_HOST_SUFFIXES = (".googlevideo.com", ".ytimg.com")
# v2.69: ダウンロード用バリエーション（音声+動画セットの画質違い・
# MP3）はCobaltのtunnel URL、Cobalt全滅時はPrinceのプロキシURLで
# 返る。これらも /download を通してVIP回数を数えたうえで302する
# （本体は取得元→ブラウザ直行で、Render帯域は通らない）。
# 悪用防止のためホストは完全一致＋パス接頭辞まで絞る。
_ALLOWED_EXACT_HOSTS = {
    "rue-cobalt.xenon.zone": ("/tunnel",),
    "api.cobalt.liubquanti.click": ("/tunnel",),
    "cobaltapi.cjs.nz": ("/tunnel",),
    # TypeType（2026-12-20追加）: ダウンローダージョブの成果物だけ中継可。
    "typetype.1356.horse": ("/api/downloader/jobs/",),
    "wt-piped.strangled.net": ("/api/downloader/jobs/",),
    "api.princetechn.com": ("/dl/",),
}
# v2.70: Piped取得元のプロキシURL（/videoplayback）も中継対象にする。
_ALLOWED_HOST_SUFFIX_PATHS = (
    (".ducks.party", ("/videoplayback",)),
    (".private.coffee", ("/videoplayback",)),
)


def _host_allowed(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host:
        return False
    prefixes = _ALLOWED_EXACT_HOSTS.get(host)
    if prefixes is not None:
        return any(parsed.path.startswith(p) for p in prefixes)
    for suffix, paths in _ALLOWED_HOST_SUFFIX_PATHS:
        if host.endswith(suffix):
            return any(parsed.path.startswith(p) for p in paths)
    return any(host == suffix[1:] or host.endswith(suffix) for suffix in _ALLOWED_HOST_SUFFIXES)


# 二重消費防止：同じ人が同じファイル（URL＋ファイル名）を短時間に
# 再要求しても、回数は1回だけ数える。対象は二重クリック、ブラウザや
# ダウンロードマネージャの再試行・レジューム（Range 付き再要求。
# via=pc でも /download 自体に再要求が来る）、上流失敗後の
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
                            want_receipt: bool = False) -> tuple[HTMLResponse | None, str | None]:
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
                return _dl_error_page(
                    "認証サーバーに接続できませんでした。しばらく経ってからもう一度お試しください。",
                    502), None
            if not data.get("allowed"):
                return _dl_error_page(_DL_LIMIT_MESSAGE, 403), None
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



# ── 同一ドメイン中継（v2.70、v2.74で既定オフ） ─────────────────────
# owner要望「遷移先のリンクがブロックされるのでそこの修正」で入れたが、
# 本番が Render 玄関プロキシ → 自宅Orange Pi 構成になったため、中継すると
# 本体が Pi → Render → ブラウザと流れ、Render 無料枠（月5GB）を直接食う。
# 実測（2026-12-23）では当月の送信量の約97%（約14.2GB/78件）がこの中継で、
# 緊急帯域保護・節約モードも中継には効いていなかった（owner報告
# 「帯域保護がまったくない」）。v2.74からは既定で取得元へ302直接誘導し
# （本体は取得元→ブラウザ直行、Render/Pi帯域ゼロ）、中継は環境変数
# DL_RELAY=1 を明示したときだけ、かつ緊急モード・節約モードでない
# ときだけ行う。玄関プロキシ側にも大型応答の302化ガードがあるため、
# Pi 側が古い版でも Render 帯域は守られる。
# 回数は中継時は上流が実際に開けてから、直接誘導時は誘導前に消費する
# （同じファイルの再要求は10分間二重消費しない）。
_DL_RELAY_TIMEOUT = httpx.Timeout(connect=10.0, read=60.0, write=10.0, pool=10.0)
_DL_RELAY_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def _content_disposition(filename: str) -> str:
    """attachment ヘッダー。iPhone Safari 等で filename* だけだと
    保存名が崩れる場合があるため、ASCII の filename も併記する。"""
    ascii_name = "".join(
        c if 32 <= ord(c) < 127 and c not in '"\\' else "_"
        for c in filename) or "download"
    return (f'attachment; filename="{ascii_name}"; '
            f"filename*=UTF-8''{quote(filename, safe='')}")


async def _dl_worker_fallback(request: Request, role: str | None,
                              url: str, filename: str):
    """同一ドメイン中継が上流に拒否されたときの逃がし先。

    DavidCyril等のgooglevideo URLは、本番Renderの出口IPから開くと
    上流に拒否され502になっていた（2026-12-20実測：本番ログで
    redirector.googlevideo.com への中継が連続502、VMやWorkerからは
    同じURLが200/206で開ける）。再生はブラウザ直接なので問題なく、
    ダウンロード中継だけ死んでいた。

    従来はブラウザを Workerプロキシ（workers.dev）へ302誘導していた
    が、学校フィルタ（i-Filter）は workers.dev をブロックするため
    端末では開けなかった（2026-12-20夜 owner報告「まだ無理」）。
    ブラウザが直接触るのは onrender.com だけにし、Workerプロキシは
    このサーバーから裏側で取得して同一ドメインで流す。
    上流がWorkerでも失敗したら回数は返金される（領収書）。
    googlevideo以外は逃がし先が無いため理由の分かるエラー頁を返す。
    """
    host = (urlparse(url).hostname or "").lower()
    if host == "googlevideo.com" or host.endswith(".googlevideo.com"):
        consume_error, receipt = await _consume_download(
            request, role, url, filename, want_receipt=True)
        if consume_error is not None:
            return consume_error
        target = (f"{WORKER_BASE_URL}/api/dl/proxy"
                  f"?u={quote(url, safe='')}&f={quote(filename, safe='')}")
        if receipt:
            target += f"&r={quote(receipt, safe='')}"
        headers = {"User-Agent": _DL_RELAY_UA}
        range_header = request.headers.get("range")
        if range_header:
            headers["Range"] = range_header
        client = httpx.AsyncClient(timeout=_DL_RELAY_TIMEOUT,
                                   follow_redirects=True)
        try:
            upstream_req = client.build_request("GET", target,
                                                headers=headers)
            upstream = await client.send(upstream_req, stream=True)
        except Exception:
            await client.aclose()
            return _dl_error_page(
                "ダウンロード元に接続できませんでした。ダウンロード"
                "ページから解析し直してください。", 502)
        media_type = (upstream.headers.get("content-type")
                      or "application/octet-stream").split(";")[0].strip().lower()
        empty_body = (upstream.headers.get("content-length") or "").strip() == "0"
        if upstream.status_code not in (200, 206) or empty_body or media_type in (
                "text/html", "application/json", "text/plain"):
            await upstream.aclose()
            await client.aclose()
            return _dl_error_page(
                "ダウンロード元に接続できませんでした。ストリームの"
                "有効期限が切れている可能性があるため、ダウンロード"
                "ページから解析し直してください。取得元を変えると"
                "取れる場合もあります。", 502)

        async def _body():
            try:
                async for chunk in upstream.aiter_bytes(1024 * 1024):
                    yield chunk
            finally:
                await upstream.aclose()
                await client.aclose()

        resp_headers = {
            "Content-Disposition": _content_disposition(filename),
            "Cache-Control": "private, no-store",
        }
        if upstream.status_code == 206:
            resp_headers["Accept-Ranges"] = "bytes"
        for name in ("content-length", "content-range"):
            value = upstream.headers.get(name)
            if value:
                resp_headers[name] = value
        return StreamingResponse(_body(),
                                 status_code=upstream.status_code,
                                 headers=resp_headers,
                                 media_type=media_type)
    return _dl_error_page(
        "ダウンロード元に接続できませんでした。ストリームの有効期限が"
        "切れている可能性があるため、ダウンロードページから解析し直して"
        "ください。取得元を変えると取れる場合もあります。", 502)


async def _dl_refetch_fallback(request: Request, role: str | None,
                               video_id: str, filename: str,
                               failed_url: str):
    """中継が失敗したら、別取得元で取り直して届ける。

    2026-12-20実測: Cobalt tunnelが200でも中身0バイト／502で返る
    動画があり、自動取得のダウンロードが保存できなかった。vidが
    分かればDavidCyril（安定・360p）→TypeType（720p）→Prince→
    Freemake→Acethinkerの順に取り直し、最初に開けたものを中継する。
    回数は成功した中継で1回だけ消費される。"""
    import re as _re
    if not video_id or not _re.fullmatch(r"[A-Za-z0-9_-]{6,20}", video_id):
        return None
    if filename.lower().endswith((".mp3", ".m4a", ".opus", ".jpg", ".png")):
        return None
    try:
        from routers.videos.watch import _fetch_dl_source
    except Exception:
        return None
    # 取得元への問い合わせは並行に投げる。直列だと失敗が重なった
    # ときにブラウザ側がタイムアウトして保存が始まらない。
    # 中継の試行順は従来の優先順位のまま。
    # DavidCyrilはgooglevideo URLのためRender中継が拒否されやすく、
    # 最終的にはWorker裏側取得に落ちる。先に中継が通りやすい
    # TypeType（720p）・Prince・Freemakeを試す。
    sources = ("typetype", "prince", "freemake", "davidcyril",
               "acethinker")

    async def _fetch(source):
        try:
            return await asyncio.wait_for(
                _fetch_dl_source(video_id, source), timeout=20)
        except Exception:
            return None

    fetched = await asyncio.gather(*(_fetch(s) for s in sources))
    for out in fetched:
        if not out:
            continue
        for fmt in (out.get("formatStreams") or []):
            url = (fmt or {}).get("url") or ""
            if url and url != failed_url and _host_allowed(url):
                # final=False: 失敗したらエラー頁やWorker誘導で
                # 打ち切らず、次の取得元の取り直しへ進む。
                relayed = await _relay_download(
                    request, role, url, filename, final=False)
                if relayed is not None:
                    return relayed
    return None


async def _relay_download(request: Request, role: str | None,
                          url: str, filename: str, video_id: str = "",
                          final: bool = True):
    """上流を開き、成功したら回数を消費して同一ドメインから流す。
    final=False のときは失敗時に None を返し、呼び出し側が次の
    取得元を試せるようにする（取り直しループ用）。"""
    headers = {"User-Agent": _DL_RELAY_UA}
    range_header = request.headers.get("range")
    if range_header:
        headers["Range"] = range_header
    client = httpx.AsyncClient(timeout=_DL_RELAY_TIMEOUT,
                               follow_redirects=True)
    try:
        upstream_req = client.build_request("GET", url, headers=headers)
        upstream = await client.send(upstream_req, stream=True)
    except Exception:
        await client.aclose()
        if not final:
            return None
        refetched = await _dl_refetch_fallback(
            request, role, video_id, filename, url)
        if refetched is not None:
            return refetched
        return await _dl_worker_fallback(request, role, url, filename)
    # リダイレクト先が許可ホスト外なら中継しない（オープンプロキシ防止）。
    if not _host_allowed(str(upstream.url)):
        await upstream.aclose()
        await client.aclose()
        if not final:
            return None
        return _dl_error_page(
            "このURLはダウンロードできません。"
            "ダウンロードページから解析し直してください。", 400)
    media_type = (upstream.headers.get("content-type")
                  or "application/octet-stream").split(";")[0].strip().lower()
    empty_body = (upstream.headers.get("content-length") or "").strip() == "0"
    if upstream.status_code not in (200, 206) or empty_body or media_type in (
            "text/html", "application/json", "text/plain"):
        # 上流のエラーページ／JSON／空っぽを動画として保存させない
        # （Cobalt tunnelが200・0バイトで返る動画を2026-12-20に実測）。
        # まず別取得元で取り直し、駄目ならgooglevideoはWorker
        # プロキシへ逃がし、それ以外はエラー頁。
        await upstream.aclose()
        await client.aclose()
        if not final:
            return None
        refetched = await _dl_refetch_fallback(
            request, role, video_id, filename, url)
        if refetched is not None:
            return refetched
        return await _dl_worker_fallback(request, role, url, filename)
    consume_error, _receipt = await _consume_download(request, role, url, filename)
    if consume_error is not None:
        await upstream.aclose()
        await client.aclose()
        return consume_error

    async def _body():
        try:
            async for chunk in upstream.aiter_bytes(1024 * 1024):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    resp_headers = {
        "Content-Disposition": _content_disposition(filename),
        "Cache-Control": "private, no-store",
    }
    if upstream.status_code == 206:
        resp_headers["Accept-Ranges"] = "bytes"
    for name in ("content-length", "content-range"):
        value = upstream.headers.get(name)
        if value:
            resp_headers[name] = value
    return StreamingResponse(_body(), status_code=upstream.status_code,
                             headers=resp_headers, media_type=media_type)


@router.get("/download")
async def download(request: Request, url: str = Query(...), filename: str = Query(default="download"), via: str = Query(default=""), vid: str = Query(default="")):
    # HEAD は回数を消費しない。Starlette は GET ルートに HEAD も
    # 通すため、そのままだとリンクチェッカーやダウンロード
    # マネージャの事前確認だけで1回消費してしまう。
    if request.method == "HEAD":
        return _dl_error_page("HEADではダウンロードできません。", 405)
    if not _host_allowed(url):
        return _dl_error_page(
            "このURLはダウンロードできません。ダウンロードページから解析し直してください。",
            400)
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
                return _dl_error_page(_DL_EMERGENCY_MESSAGE, 403)
            return _dl_error_page(_DL_UPGRADE_MESSAGE, 403)
    if via != "pc":
        # サムネイル（ytimg）は画像でIP紐付けも無いため従来通り302。
        if is_thumbnail:
            return RedirectResponse(url=url, status_code=302)
        # v2.74 帯域保護: 既定は取得元へ302直接誘導（Render/Pi帯域ゼロ）。
        # 同一ドメイン中継は DL_RELAY=1 明示時だけ、緊急・節約モードでは
        # 明示時でも中継しない。
        if os.environ.get("DL_RELAY", "").strip() == "1" \
                and not await core.is_emergency() \
                and await core.get_effective_bandwidth_mode() != "limited":
            return await _relay_download(request, role, url, filename, vid)
        consume_error, _receipt = await _consume_download(request, role, url, filename)
        if consume_error is not None:
            return consume_error
        return RedirectResponse(
            url=url, status_code=302,
            headers={"Cache-Control": "private, no-store"})
    # via=pc（自宅PC中継ダウンロード）: PC公開/dlが生きているときだけ
    # 302でブラウザを直接PCへ誘導する（本体はPC→ブラウザのみで
    # Renderの帯域を食わない）。
    # v2.64: トンネルが落ちているときにRenderが本体を中継ストリーム
    # するフォールバックは廃止した。700MB級のダウンロードで無料枠
    # 5GBの帯域をそのまま食うため。落ちている間はPC経由
    # ダウンロードは使えず、回数も消費しない。
    from routers.videos.watch import _COMP_EXT_SECRET

    if not await _dl_public_alive():
        return _dl_error_page(
            "PC中継に接続できないため、PC経由ダウンロードは使えません。自宅PCを起動して中継（ngrok / Tailscale）を有効にしてから、もう一度お試しください。",
            502)
    consume_error, _receipt = await _consume_download(request, role, url, filename)
    if consume_error is not None:
        return consume_error
    return RedirectResponse(
        url=f"{_DL_PUBLIC_BASE}/dl?u={quote(url, safe='')}"
        f"&f={quote(filename, safe='')}&t={quote(_COMP_EXT_SECRET, safe='')}",
        status_code=302,
    )
