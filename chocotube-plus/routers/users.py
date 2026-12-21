"""個人ユーザーとレベル制（v1.78）。

制度の転換：これまでの「共有の VIP 合言葉で全員が同じ権限になる」方式から、
「owner が使う人ごとに個人パスワードを発行し、その人専用のレベルを持たせる」
方式を主軸にする。共有の VIP 合言葉は移行期間として残し、既存の
choco_vip クッキー保持者はクッキーの有効期間（30日）の間、従来通り VIP
として扱う（即日の締め出しはしない）。共有のログインパスワードと
owner 合言葉は従来通りで、ここでは一切変更しない。

レベル体系（表示名は格下感のない名称に統一。「free」という表示は廃止）：
2026-12-11 にユーザーが確定した仕様（v1.46 で暫定値から差し替え）：
- レベル 0「一般」    ：視聴 1日5回まで・画質 144p まで・最低音質・
                        通信制限あり（再生開始に 1.5 秒の遅延）・
                        ダウンロード不可。一般は意図的に強く制限する。
- レベル 1「VIP」     ：視聴 1日50回まで・画質 720p まで・音質は無制限。
                        ダウンロード 1日10回まで。
- レベル 2「SVIP」：視聴・画質・音質 無制限。ダウンロード 1日30回まで。
                        SVIP限定機能（自前Innertubeの経路の単一選択）が
                        使える。
- owner               ：無制限＋サイトのセキュリティ設定（従来通り別格）。
共有 VIP 合言葉で入った人（移行期間中の choco_vip クッキー保持者を含む）は
VIP レベル相当として扱う（視聴 1日50回・画質 720p まで・DL 1日10回）。

上限の正はこのファイルの定数（LEVELS / SHARED_VIP_DL_DAILY_LIMIT）。
実際のカウントと制限は Cloudflare Worker の KV が担うため、Worker 側の
定数（DL_DAILY_LIMIT 等）とは必ず同じ値に揃えること。Worker 側に必要な
エンドポイントの仕様と実装は cloudflare-worker/USERS_API_SPEC.md にある。

個人ユーザーの実データ（名前・レベル・パスワードの SHA-256 ハッシュ・
活動記録）は Worker の KV（ABE_CONFIG）にだけ置く。このサーバーには
パスワードの平文もハッシュも保存しない。個人パスワードの照合とトークンの
発行・検証は Worker が行い、ここはその結果（トークンと公開情報）だけを
受け取る。Worker が個人ユーザー API に未対応（404）の間は、個人ログインは
静かに無効で、従来の共有合言葉フローだけが動く（後方互換）。
"""

import asyncio
import time

import httpx
from fastapi import Request

from routers.vip import WORKER_BASE_URL

USER_COOKIE_NAME = "choco_user"
USER_COOKIE_MAX_AGE = 86400 * 30  # Worker の個人トークン有効期間（30日）と一致させる。

# ── レベル体系と上限（このファイルが唯一の定義場所） ─────────────────────────
# view_daily_limit / dl_daily_limit / max_height の None は「無制限」。
# max_quality は表示用の文字列（max_height と対応）。
# audio_lowest_only: True なら音声は最低ビットレートの 1 本だけに絞る。
# stream_delay_seconds: 通信制限として、ストリーム取得の前に待つ秒数。
# route_select: True なら自前Innertubeの経路の単一選択（SVIP限定機能）
# が使える。False の人は auto（自動フェイルオーバー）固定。
LEVEL_GENERAL = 0
LEVEL_VIP = 1
LEVEL_PREMIUM = 2

LEVELS: dict[int, dict] = {
    LEVEL_GENERAL: {
        "key": "general",
        "name": "一般",
        "view_daily_limit": 5,
        "dl_daily_limit": 0,
        "max_quality": "144p",
        "max_height": 144,
        "audio_lowest_only": True,
        "stream_delay_seconds": 1.5,
        "route_select": False,
    },
    LEVEL_VIP: {
        "key": "vip",
        "name": "VIP",
        "view_daily_limit": 50,
        "dl_daily_limit": 10,
        "max_quality": "720p",
        "max_height": 720,
        "audio_lowest_only": False,
        "stream_delay_seconds": 0,
        "route_select": False,
    },
    LEVEL_PREMIUM: {
        "key": "premium",
        "name": "SVIP",
        "view_daily_limit": None,
        "dl_daily_limit": 30,
        "max_quality": None,
        "max_height": None,
        "audio_lowest_only": False,
        "stream_delay_seconds": 0,
        "route_select": True,
    },
}

# 共有 VIP 合言葉で入った人（移行期間中の choco_vip クッキー保持者）は
# VIP レベル相当として扱う。ダウンロード上限は Worker の DL_DAILY_LIMIT と、
# 視聴上限は Worker の SHARED_VIP_VIEW_DAILY_LIMIT と必ず一致させること。
SHARED_VIP_DL_DAILY_LIMIT = 10
SHARED_VIP_VIEW_DAILY_LIMIT = 50

# ティア名（制限適用の単位）。owner はSVIP相当の無制限＋管理機能。
TIER_GENERAL = "general"
TIER_VIP = "vip"
TIER_PREMIUM = "premium"
TIER_OWNER = "owner"


def tier_for_level(level) -> str:
    """レベルをティア名に写す。不正な値は「一般」。"""
    info = LEVELS.get(level) if valid_level(level) else None
    return info["key"] if info else TIER_GENERAL


def spec_for_tier(tier: str | None) -> dict:
    """ティア名から LEVELS の仕様を引く。owner はSVIPの仕様（無制限）
    を使う。旧来の role 表記（None / "free"）は一般として扱う。"""
    if tier == TIER_OWNER:
        return LEVELS[LEVEL_PREMIUM]
    for info in LEVELS.values():
        if info["key"] == tier:
            return info
    return LEVELS[LEVEL_GENERAL]


def valid_level(value) -> bool:
    """レベル値として正しいか（0 / 1 / 2 の整数）。"""
    return isinstance(value, int) and not isinstance(value, bool) and value in LEVELS


def level_name(level) -> str:
    """レベルの表示名。不正な値は「一般」に倒す。"""
    info = LEVELS.get(level) if valid_level(level) else None
    return info["name"] if info else LEVELS[LEVEL_GENERAL]["name"]


def role_for_level(level) -> str | None:
    """レベルを既存の role 判定へ写す。VIP 相当以上は "vip"、一般は None。
    既存コード（再生の画質制限・ダウンロード可否・視聴カウント）は
    role しか見ていないため、この写像だけで従来通りに振る舞う。"""
    return "vip" if valid_level(level) and level >= LEVEL_VIP else None


def plan_name(role: str | None, user: dict | None) -> str:
    """画面表示用のプラン名。owner / SVIP / VIP / 一般。
    判定順は _role_of / _tier_of と揃える（共有VIPが個人より先）。
    以前は共有VIP＋個人一般のクッキーが両方あると role=vip なのに
    plan=一般と食い違っていた。"""
    if role == "owner":
        return "owner"
    if role == "vip":
        # 個人SVIPは role でも "vip" になるため、個人レベルが
        # SVIPならSVIPと表示する。個人が一般なのに
        # role=vip なのは共有VIPで入っている場合で、VIP と表示する。
        if user is not None and valid_level(user.get("level")) and user["level"] >= LEVEL_PREMIUM:
            return level_name(user["level"])
        return "VIP"
    if user is not None:
        return level_name(user.get("level"))
    return "一般"


# ── Worker との通信 ─────────────────────────────────────────────────────────

_WORKER_TIMEOUT = httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0)


async def _worker_post(path: str, payload: dict) -> tuple[int, dict]:
    """Worker へ POST する。戻り値：(HTTP status, JSON)。
    Worker に届かない場合は (502, ...) を返す。404 は「そのエンドポイントが
    まだ無い＝個人ユーザー機能は準備中」を意味する。"""
    import core

    client = await core.get_client()
    try:
        resp = await client.post(
            f"{WORKER_BASE_URL}{path}", json=payload, timeout=_WORKER_TIMEOUT
        )
        try:
            data = resp.json()
        except Exception:
            data = {"ok": False, "error": "invalid_response"}
        return resp.status_code, data if isinstance(data, dict) else {"ok": False}
    except Exception:
        return 502, {"ok": False, "error": "worker_unreachable"}


async def _worker_get(path: str, params: dict) -> tuple[int, dict]:
    """Worker へ GET する。戻り値：(HTTP status, JSON)。"""
    import core

    client = await core.get_client()
    try:
        resp = await client.get(
            f"{WORKER_BASE_URL}{path}", params=params, timeout=_WORKER_TIMEOUT
        )
        try:
            data = resp.json()
        except Exception:
            data = {"ok": False, "error": "invalid_response"}
        return resp.status_code, data if isinstance(data, dict) else {"ok": False}
    except Exception:
        return 502, {"ok": False, "error": "worker_unreachable"}


async def worker_user_login(passphrase: str, ip: str | None = None,
                            ua: str | None = None,
                            country: str | None = None) -> tuple[int, dict]:
    """個人パスワードで Worker にログインする。
    成功：(200, {ok, token, expiresAt, user: {id, name, level}})。
    パスワード違い・停止中：(403, ...)。Worker 未対応：(404, ...)。
    呼び出し側（routers.vip の upgrade）は 200 のときだけ個人ログインとして
    扱い、それ以外は従来の合言葉エラーと同じ応答に倒す。
    v1.51: 接続IPを一緒に渡し、Worker がその人の最終接続IPとして記録する
    （このサーバー経由だと Worker からは実クライアントIPが見えないため）。"""
    payload: dict = {"passphrase": passphrase}
    if ip:
        payload["ip"] = ip
    if ua:
        payload["ua"] = ua[:300]
    if country:
        payload["country"] = country[:8]
    return await _worker_post("/api/users/login", payload)


# ── 個人トークンの検証（プロセス内キャッシュ） ─────────────────────────────
# token -> (user dict | None, cached_at)。vip.py の _verify_cache と同じ方式で
# 5 分だけキャッシュし、リクエストのたびに Worker へ問い合わせない。
_VERIFY_CACHE_TTL = 300
_user_verify_cache: dict[str, tuple[dict | None, float]] = {}


def _clean_user(raw) -> dict | None:
    """Worker から来た個人ユーザー情報を {id, name, level} に整える。
    形が不正・停止中（disabled）のものは None（無効なログイン扱い）。"""
    if not isinstance(raw, dict):
        return None
    user_id = raw.get("id")
    name = raw.get("name")
    level = raw.get("level")
    if not isinstance(user_id, str) or not user_id:
        return None
    if raw.get("disabled"):
        return None
    return {
        "id": user_id,
        "name": name if isinstance(name, str) and name else "ユーザー",
        "level": level if valid_level(level) else LEVEL_GENERAL,
    }


async def verify_user_token(token: str, ip: str | None = None,
                            ua: str | None = None,
                            country: str | None = None) -> dict | None:
    """個人トークンを検証し、{id, name, level} を返す。無効なら None。
    Worker 未対応（404）のときも None（個人ログイン自体が存在しない扱い）。
    v1.51: キャッシュ切れで Worker に聞き直すときだけ接続IPも渡し、
    Worker 側で最終接続IPを更新させる（キャッシュ中は問い合わせ自体が
    ないため、KV 書き込みは最大でも検証間隔ごと・変化時のみに抑えられる）。"""
    if not token:
        return None
    now = time.time()
    cached = _user_verify_cache.get(token)
    if cached and now - cached[1] < _VERIFY_CACHE_TTL:
        return cached[0]
    params: dict = {"token": token}
    if ip:
        params["ip"] = ip
    if ua:
        params["ua"] = ua[:300]
    if country:
        params["country"] = country[:8]
    status, result = await _worker_get("/api/users/verify", params)
    # Worker の一時障害（502・5xx）を「無効」として5分キャッシュしない
    # （vip.py の _worker_verify と同じ方針）。確定した結果だけ覚える。
    if status not in (200, 401, 403, 404):
        return cached[0] if cached else None
    user = _clean_user(result.get("user")) if status == 200 and result.get("ok") else None
    if len(_user_verify_cache) > 1000:
        for stale in [k for k, v in _user_verify_cache.items() if now - v[1] >= _VERIFY_CACHE_TTL]:
            del _user_verify_cache[stale]
        if len(_user_verify_cache) > 1000:
            _user_verify_cache.clear()
    _user_verify_cache[token] = (user, now)
    return user


def prime_user_cache(token: str, user: dict | None) -> None:
    """ログイン直後に呼ぶ。検証結果を先に覚えて、直後の再問い合わせを避ける。"""
    cleaned = _clean_user(user)
    if token and cleaned is not None:
        _user_verify_cache[token] = (cleaned, time.time())


def clear_user_verify_cache() -> None:
    """owner が個人のログアウト・停止・パスワード再発行を行った直後に呼ぶ。
    キャッシュが残っていると最大 5 分間は古い判定が通り続けてしまうため、
    管理操作のあとは丸ごと消して次回から Worker に聞き直させる。"""
    _user_verify_cache.clear()


async def current_user(request: Request) -> dict | None:
    """このブラウザの個人ユーザーを返す。個人ログインしていなければ None。
    共有合言葉で入った人（移行期間中の VIP / owner）は個人ユーザーではない
    ため None になる（権限判定は従来の _role_of が担う）。"""
    token = request.cookies.get(USER_COOKIE_NAME)
    if not token:
        return None
    import core

    return await verify_user_token(
        token, ip=core.client_ip_from(request),
        ua=request.headers.get("user-agent") or "",
        country=request.headers.get("cf-ipcountry") or "")


_touch_tasks: set = set()


def touch_current_user(request: Request) -> None:
    """個人ログイン中なら、最終接続IP・最終アクセスの記録を裏で更新する。

    v2.70: 共有VIP/ownerクッキーも持っている人は _role_of / _tier_of が
    共有側で確定して current_user を呼ばないため、IPも最終アクセスも
    記録されなかった。判定結果は変えず、検証キャッシュが古いときだけ
    非同期に Worker へ問い合わせる（応答は待たせない）。"""
    token = request.cookies.get(USER_COOKIE_NAME)
    if not token:
        return
    cached = _user_verify_cache.get(token)
    if cached and time.time() - cached[1] < _VERIFY_CACHE_TTL:
        return
    import core

    ip = core.client_ip_from(request)
    ua = request.headers.get("user-agent") or ""
    country = request.headers.get("cf-ipcountry") or ""

    async def _run():
        try:
            await verify_user_token(token, ip=ip, ua=ua, country=country)
        except Exception:
            pass

    try:
        task = asyncio.get_running_loop().create_task(_run())
    except RuntimeError:
        return
    _touch_tasks.add(task)
    task.add_done_callback(_touch_tasks.discard)
