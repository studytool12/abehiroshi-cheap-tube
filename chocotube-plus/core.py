import asyncio
import hashlib
import html as _html
import hmac
import ipaddress
import secrets
import os
import pathlib
import re
import time

import httpx
from fastapi.templating import Jinja2Templates

# ── Proxy env sanitize ────────────────────────────────────────────────────────
# httpx は AsyncClient 生成時に環境変数のプロキシ設定（NO_PROXY 等）をパースする。
# NO_PROXY に [::1] のような角括弧付き IPv6 リテラルや :: を含む裸の IPv6 が
# 含まれていると httpx 0.28 が InvalidURL で落ち、アプリ自体が起動できなくなる
# （Docker / サンドボックス系の環境で実際に発生する）。
# 起動時に該当エントリだけを取り除き、環境依存の起動失敗を防ぐ。
def _sanitize_proxy_env() -> None:
    for key in ("NO_PROXY", "no_proxy"):
        raw = os.environ.get(key)
        if not raw:
            continue
        kept = [
            e.strip() for e in raw.split(",")
            if e.strip() and "[" not in e and "]" not in e and "::" not in e
        ]
        os.environ[key] = ",".join(kept)


_sanitize_proxy_env()

# ── Constants ─────────────────────────────────────────────────────────────────

APP_NAME = "choco-tube-plus"

# 表示専用のブランド名・バージョン（abehiroshi-cheap として独立）。
# APP_NAME は難読化バックエンド（RapidAPI / Zernio / Sia）のキー復号に
# 使われているため値を変更すると取得が壊れる。表示名は必ずこちらを使う。
APP_VERSION = "2.70"


def _site_name_from_env() -> str:
    """環境変数 SITE_NAME で表示名だけを差し替える（移転先サービス用）。

    未設定・不正値（長すぎる、HTML/JS に混ざる記号を含む）なら従来名。
    旧サイトは未設定のため表示は完全に従来通り。
    """
    raw = (os.environ.get("SITE_NAME") or "").strip()
    if not raw or len(raw) > 40:
        return "abehiroshi-cheap"
    if any(c in raw for c in '<>&"\'/\\') or any(ord(c) < 0x20 for c in raw):
        return "abehiroshi-cheap"
    return raw


def _site_version_from_env() -> str:
    """環境変数 SITE_VERSION で表示バージョンだけを差し替える。

    コード内の版数（APP_VERSION 等）は従来通りで、これは表示上の上書き。
    未設定・形式不正なら APP_VERSION。
    """
    raw = (os.environ.get("SITE_VERSION") or "").strip()
    if re.fullmatch(r"\d{1,3}\.\d{1,3}", raw):
        return raw
    return APP_VERSION


DISPLAY_NAME = _site_name_from_env()
DISPLAY_VERSION = _site_version_from_env()


def render_static_html(path) -> str:
    """FileResponse で配っていた静的HTMLの __SITE_NAME__ を表示名に置換する。"""
    text = pathlib.Path(path).read_text(encoding="utf-8")
    return text.replace("__SITE_NAME__", _html.escape(DISPLAY_NAME))

# v1.40 帯域監視：このプロセス起動から Render 経由で送った量。
# Render の無料枠は月 5GB。サーバーを再起動すると 0 から数え直す
# （正確な月合計は Render の管理画面で確認する）。
# 動画の本体は 302 で供給元へ直接飛ばすため、ここに数えない
# （数えるのはこのサーバーが実際に送った分だけ）。
import datetime as _datetime
import calendar as _calendar

BANDWIDTH_STARTED_AT = time.time()
BANDWIDTH_STARTED_ISO = _datetime.datetime.now(_datetime.timezone.utc).isoformat()
BANDWIDTH = {"bytes": 0, "requests": 0, "by_path": {}}
BANDWIDTH_FREE_LIMIT_BYTES = 5 * 1024 * 1024 * 1024  # Render 無料枠（月 5GB）

INVIDIOUS_REGISTRY_URL = "https://api.invidious.io/instances.json"
# 一覧の取得失敗・空振りに備える動作確認済みフォールバック。
# 取得できた一覧にも合成する。
# 2026-12-14 再確認：検索＋動画情報の両方が JSON で返るのは下の2件のみ。
# 死んでいる予備（ritoge・materialio・yewtu・protokolla・projectsegfau系・
# slipfox・qwik）は、失敗待ちで切り替えを遅くするだけなので外した。
# darkness.services は動画情報のみ可・検索は 400（DBプール枯渇）で未回復のため入れない。
# - yt.chocolatemoo53.com: trending / search / 動画情報すべて応答。動画は
#   adaptiveFormats（映像・音声分離）のみ返すため、前端は HQ モードで再生する。
# - invidious.ducks.party: search / 動画情報とも応答（2026-12-14 確認）。
# 2026-12-16 再実測（公開43件）: chocolatemoo 8/8 で回復、ducks は
# 動画1/8（キャッシュ済みのみ）・検索は応答。Piped系も動画1/8止まり。
FALLBACK_INSTANCES = [
    "https://yt.chocolatemoo53.com",
    "https://invidious.ducks.party",
]
# v2.17 検索／動画の経路分離。片方だけ通るインスタンスを、通る経路
# にだけ末尾の予備として足し、通らない経路からは（公式レジストリ
# 経由で混ざっていても）外す。従来は混ぜると動画情報／検索の試行
# 予算を失敗待ちで食うため、どちらも使えなかった。
# 2026-12-15 実測: materialio は検索200（2.4秒）・動画500。
# darkness.services は動画200（1.6秒）・検索は無応答（20秒超）。
# y.com.sb は 12/15 09:00 見回りで検索・trending・popular・suggestions
# すべて200（動画は500 Companion起動中）のため検索専用に追加。
# 01:00 回では接続切断だったので不安定な可能性あり（末尾予備のみ）。
SEARCH_ONLY_INSTANCES = ["https://invidious.materialio.us",
                         "https://y.com.sb"]
# v2.57: darkness.services は検索400未回復・動画もキャッシュ済みのみ
# （2026-12-16実測）のため対象外。動画専用予備は現在なし。
VIDEO_ONLY_INSTANCES = []
_DISCOVERY_CATEGORIES = {"search", "search_suggestions", "popular",
                         "hashtag", "channel_search"}


def _is_discovery_category(category: str) -> bool:
    return category in _DISCOVERY_CATEGORIES or category.startswith("trending")


def _instances_for_category(instances: list, category: str) -> list:
    """カテゴリに合うインスタンスだけに絞り、専用予備を末尾に足す。"""
    discovery = _is_discovery_category(category)
    # 専用予備は入力のどこにあっても一旦外し、必ず末尾に回す
    # （レジストリ順で先頭に来ると、動作確認済みより先に踏むため）。
    out = []
    for base in instances:
        if base in SEARCH_ONLY_INSTANCES or base in VIDEO_ONLY_INSTANCES:
            continue
        if base not in out:
            out.append(base)
    extras = SEARCH_ONLY_INSTANCES if discovery else (
        VIDEO_ONLY_INSTANCES if category == "video" else [])
    for base in extras:
        if base not in out:
            out.append(base)
    return out
INNERTUBE_BASE = "https://choco-youtube-js.onrender.com"
CACHE_TTL = 5 * 60

# 外部サービスへの定期 ping は行わない（本家依存の解除＋帯域削減）。
# _periodic_keepalive は自サービス（/whats）だけを叩く。
KEEPALIVE_TARGETS = []

# ── Cloudflare Turnstile（ログイン画面の bot 対策）──────────────────────────
# ログインフォームに Turnstile ウィジェットを置き、送信時に siteverify で
# 検証してからログイン処理へ進む。サイトキーは公開前提の値なのでコード側の
# 設定に切り出す（ウィジェット発行後にここへ入れる。環境変数
# TURNSTILE_SITE_KEY でも上書き可）。シークレットは絶対にコードに書かず、
# 環境変数 TURNSTILE_SECRET からだけ読む。
# シークレット（またはサイトキー）未設定の環境では Turnstile を無効化し、
# 従来通りログインできるフォールバックにする（デプロイ順やローカル確認で
# ログインが詰まらないようにするため）。
TURNSTILE_SITE_KEY = os.environ.get("TURNSTILE_SITE_KEY", "")
TURNSTILE_SECRET = os.environ.get("TURNSTILE_SECRET", "")
TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


def turnstile_enabled() -> bool:
    """Turnstile 検証が有効か（サイトキーとシークレットの両方が必要）。"""
    return bool(TURNSTILE_SITE_KEY and TURNSTILE_SECRET)


async def verify_turnstile(token: str, remote_ip: str | None = None) -> bool:
    """Turnstile トークンを Cloudflare の siteverify で検証する。
    無効化されている環境では常に True（従来動作）。有効な環境では、
    トークン欠落・検証失敗・通信失敗のいずれでも False（fail closed）。"""
    if not turnstile_enabled():
        return True
    if not token:
        return False
    try:
        client = await get_client()
        form = {"secret": TURNSTILE_SECRET, "response": token}
        if remote_ip:
            form["remoteip"] = remote_ip
        resp = await client.post(
            TURNSTILE_VERIFY_URL,
            data=form,
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        if resp.status_code == 200:
            return bool(resp.json().get("success"))
    except Exception:
        pass
    return False

# ── HTTP client ───────────────────────────────────────────────────────────────

_CLIENT_TIMEOUT = httpx.Timeout(connect=5.0, read=18.0, write=5.0, pool=5.0)

# ── セッション世代（owner の一括強制ログアウト用）────────────────────────────
# Worker の KV にある session_generation を読む。ログイン Cookie には
# 世代番号を埋め込み、世代が上がると古い Cookie が無効になる。
# 60 秒だけプロセス内でキャッシュする（リクエストごとの問い合わせを避ける）。
# Worker に届かないときは前回値を返し、前回値もなければ None を返す。
# None のとき呼び出し側は世代検査を素通りさせる（Worker 障害で全員が
# ログインできなくなるのを防ぐ）。
_WORKER_BASE_URL = os.environ.get(
    "VIP_WORKER_URL", "https://abe.abehiroshi-cheap.workers.dev"
).rstrip("/")
_generation_cache: dict = {"value": None, "at": 0.0, "fail_at": 0.0}
_GENERATION_CACHE_TTL = 60.0
# v2.00 安定化: 設定・世代取得のスタンピード対策。期限切れでも前回値が
# あれば即返して裏で1本だけ更新し（SWR＋singleflight）、更新に失敗したら
# しばらく再問い合わせしない（ネガティブキャッシュ）。従来は Worker 不調時に
# 全リクエストが毎回最大15秒待ちの問い合わせをしていた。
_SETTINGS_NEGATIVE_TTL = 10.0
_SETTINGS_FETCH_TIMEOUT = httpx.Timeout(connect=2.0, read=3.0, write=2.0, pool=2.0)
_generation_refresh_task = None


async def _refresh_session_generation(start_at):
    try:
        client = await get_client()
        resp = await client.get(
            f"{_WORKER_BASE_URL}/api/session/generation",
            timeout=_SETTINGS_FETCH_TIMEOUT,
        )
        if resp.status_code == 200:
            gen = int(resp.json().get("generation", 0))
            # 更新中に owner が世代を直接書き換えていたら、古い取得結果で
            # 上書きしない（一括ログアウトを巻き戻さない）。
            if _generation_cache["at"] == start_at:
                _generation_cache.update(
                    {"value": gen, "at": time.time(), "fail_at": 0.0})
            return _generation_cache["value"]
    except Exception:
        pass
    if _generation_cache["at"] == start_at:
        _generation_cache["fail_at"] = time.time()
    return _generation_cache["value"]


def _ensure_generation_refresh():
    global _generation_refresh_task
    if _generation_refresh_task is None or _generation_refresh_task.done():
        # 開始時点の at をここで固定する。タスク実行開始時に読むと、
        # その間に owner が書き換えた値を古い取得結果で上書きし得る。
        _generation_refresh_task = asyncio.ensure_future(
            _refresh_session_generation(_generation_cache["at"]))
    return _generation_refresh_task


async def get_session_generation() -> int | None:
    """Worker の現在のセッション世代番号を返す。取得できなければ前回値／None。"""
    now = time.time()
    if _generation_cache["value"] is not None:
        if now - _generation_cache["at"] < _GENERATION_CACHE_TTL:
            return _generation_cache["value"]
        # 期限切れ: 前回値を即返し、裏で1本だけ更新する。
        if now - _generation_cache.get("fail_at", 0.0) >= _SETTINGS_NEGATIVE_TTL:
            _ensure_generation_refresh()
        return _generation_cache["value"]
    if 0 < now - _generation_cache.get("fail_at", 0.0) < _SETTINGS_NEGATIVE_TTL:
        return None
    # 前回値なし: 同時アクセスは1本の取得に合流する。
    return await asyncio.shield(_ensure_generation_refresh())


# ── ログイン Cookie の署名（v1.71）──────────────────────────────────────
# 従来は "choco_session_ok:<世代>" という固定文字列だけで、形式を知れば
# 誰でもログインを偽装できた。新形式は
# "choco_session_ok:<世代>:<有効期限epoch>:<HMAC-SHA256 hex>" とし、
# 署名が合わないものは受け付けない。世代検査（一括強制ログアウト）は従来通り。
# 署名鍵は既存の秘密情報からドメイン分離して導出する（新しい秘密を
# 配布しなくても本番で有効になる）。専用の SESSION_COOKIE_SECRET を
# 設定すればそれが最優先。どれも無い環境（ローカル等）はプロセス内だけの
# ランダム鍵にし、再起動で全員ログアウトになる代わりに偽装は防ぐ。
SESSION_COOKIE_MAX_AGE = 86400 * 30
# 旧・無署名 Cookie の移行猶予。期限内は受け付けて署名付きへ再発行し、
# 期限を過ぎたら無署名は拒否する（環境変数で epoch を上書き可、0で即無効）。
_LEGACY_COOKIE_UNTIL_DEFAULT = 1797433200  # 2026-12-17 00:00 JST
_ephemeral_signing_key: bytes | None = None


def _session_signing_key() -> bytes:
    global _ephemeral_signing_key
    for name in ("SESSION_COOKIE_SECRET", "WEB_PROXY_TOKEN_SECRET",
                 "TURNSTILE_SECRET", "LOGIN_PASSWORD"):
        value = (os.environ.get(name) or "").strip()
        if value:
            return hashlib.sha256(
                b"abehiroshi-session-cookie-v1\0" + value.encode("utf-8")
            ).digest()
    if _ephemeral_signing_key is None:
        _ephemeral_signing_key = secrets.token_bytes(32)
    return _ephemeral_signing_key


def _legacy_cookie_until() -> int:
    raw = (os.environ.get("SESSION_LEGACY_COOKIE_UNTIL") or "").strip()
    if raw:
        try:
            return int(raw)
        except ValueError:
            pass
    return _LEGACY_COOKIE_UNTIL_DEFAULT


def make_session_cookie(generation: int, now: float | None = None) -> str:
    issued = int(time.time() if now is None else now)
    expires = issued + SESSION_COOKIE_MAX_AGE
    payload = f"choco_session_ok:{int(generation)}:{expires}"
    sig = hmac.new(_session_signing_key(), payload.encode("utf-8"),
                   hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def parse_session_cookie(value, now: float | None = None):
    """(世代, 旧形式かどうか) を返す。不正・期限切れ・署名不一致は None。"""
    if not isinstance(value, str) or not value:
        return None
    current = time.time() if now is None else now
    parts = value.split(":")
    if parts[0] != "choco_session_ok":
        return None
    if len(parts) == 4:
        try:
            generation = int(parts[1])
            expires = int(parts[2])
        except ValueError:
            return None
        if generation < 0 or expires <= current:
            return None
        payload = ":".join(parts[:3])
        expected = hmac.new(_session_signing_key(), payload.encode("utf-8"),
                            hashlib.sha256).hexdigest()
        if not hmac.compare_digest(parts[3], expected):
            return None
        return generation, False
    if len(parts) in (1, 2):
        # 旧・無署名形式は移行期限内だけ受け付ける。
        if current >= _legacy_cookie_until():
            return None
        if len(parts) == 1:
            return 0, True
        try:
            generation = int(parts[1])
        except ValueError:
            return None
        if generation < 0:
            return None
        return generation, True
    return None


# ── ログインパスワードの KV 化状態 ─────────────────────────────────────────
# サイトからパスワードを変えると、ハッシュは Worker の KV に入る。
# ただし KV の読みは最大 ~60 秒遅れることがあるため、変更直後の判定に
# 使えるよう、アプリ側でも「KV パスワードあり」と「直近のハッシュ」を覚える。
# _login_configured は True になったら True のまま（アプリからハッシュを
# 消す機能はないため）。_login_password_hash は変更直後の 5 分だけ有効。
_login_configured: bool | None = None
_login_password_hash: str | None = None
_login_password_hash_at: float = 0.0


def remember_login_password_hash(hash_value: str) -> None:
    """owner がサイトからパスワードを変えた直後に呼ぶ。KV の反映待ちの間、
    このプロセスだけは新しいハッシュで照合できるようにする。"""
    global _login_configured, _login_password_hash, _login_password_hash_at
    _login_configured = True
    _login_password_hash = hash_value
    _login_password_hash_at = time.time()


def get_login_password_hash() -> str | None:
    """変更直後のハッシュ（5 分以内）。古ければ None。"""
    if _login_password_hash and time.time() - _login_password_hash_at < 5 * 60:
        return _login_password_hash
    return None


# ── サイト全体の設定（帯域モード・固定壁紙・お知らせバナー・累計アクセス数）─────────────────
# Worker の /api/site-settings を読む。60 秒だけプロセス内でキャッシュする。
_site_settings_cache: dict = {"value": None, "at": 0.0, "fail_at": 0.0}
_SITE_SETTINGS_CACHE_TTL = 60.0
_site_settings_refresh_task = None


def _clean_announcement(raw) -> dict:
    """Worker から来たお知らせバナー設定を {text, enabled} に整える。"""
    if not isinstance(raw, dict):
        return {"text": "", "enabled": False}
    text = raw.get("text")
    if not isinstance(text, str):
        text = ""
    return {"text": text[:200], "enabled": raw.get("enabled") is True}


# v1.46 経路再設計：Piped を削除し、検索バックエンドは self / worker の2つ。
_SEARCH_BACKENDS = ("self", "worker")
_DEFAULT_SEARCH_PRIORITY = ["self", "worker"]


def _clean_search_priority(raw) -> list:
    """Worker から来た検索APIの優先順位を3つの重複なし配列に整える。"""
    if (
        isinstance(raw, list)
        and len(raw) == len(_SEARCH_BACKENDS)
        and len(set(raw)) == len(_SEARCH_BACKENDS)
        and all(name in _SEARCH_BACKENDS for name in raw)
    ):
        return list(raw)
    return list(_DEFAULT_SEARCH_PRIORITY)


# v1.30 APIごとのTTL設定（仕様 8.2）：動画情報・検索・サムネイルのキャッシュ保持時間。
_DEFAULT_TTL = {"videoinfo_hours": 24, "search_hours": 1, "thumb_max_age": 86400}

# v1.46 自動帯域ガード：このプロセスが送った量のペースから月間使用量を
# 推定し、owner が決めた月間予算を超えそうになったら帯域モードを自動で
# 「節約（limited）」に倒す。既定はオフ（オンにするのは owner の判断）。
# 予算は MB 単位（無料枠 5GB に対して既定 4608MB＝約4.5GB を上限の目安）。
_DEFAULT_BANDWIDTH_GUARD = {"enabled": False, "monthly_budget_mb": 4608}
_BANDWIDTH_GUARD_BUDGET_MIN_MB = 256
_BANDWIDTH_GUARD_BUDGET_MAX_MB = 5120


def _clean_bandwidth_guard(raw) -> dict:
    """Worker から来た自動帯域ガード設定を {enabled, monthly_budget_mb} に整える。"""
    out = dict(_DEFAULT_BANDWIDTH_GUARD)
    if not isinstance(raw, dict):
        return out
    if raw.get("enabled") is True:
        out["enabled"] = True
    mb = raw.get("monthly_budget_mb")
    if (
        isinstance(mb, int)
        and not isinstance(mb, bool)
        and _BANDWIDTH_GUARD_BUDGET_MIN_MB <= mb <= _BANDWIDTH_GUARD_BUDGET_MAX_MB
    ):
        out["monthly_budget_mb"] = mb
    return out


def _clean_ttl(raw) -> dict:
    """Worker から来たキャッシュの保持時間を整える。範囲外は既定に戻す。"""
    out = dict(_DEFAULT_TTL)
    if not isinstance(raw, dict):
        return out
    vh = raw.get("videoinfo_hours")
    if isinstance(vh, int) and not isinstance(vh, bool) and 1 <= vh <= 72:
        out["videoinfo_hours"] = vh
    sh = raw.get("search_hours")
    if isinstance(sh, int) and not isinstance(sh, bool) and 1 <= sh <= 24:
        out["search_hours"] = sh
    ta = raw.get("thumb_max_age")
    if isinstance(ta, int) and not isinstance(ta, bool) and 3600 <= ta <= 604800:
        out["thumb_max_age"] = ta
    return out


# ── アクセス制限（v1.51：IPブロック＋公開／非公開） ─────────────────────────
# 設定の正は Worker KV の site_config（site_public / blocked_ips /
# ip_block_personal_exempt）。ブロック対象IP・範囲の平文は owner 専用
# エンドポイントでだけ返し、公開の /api/site-settings には SHA-256
# ハッシュだけを載せる（アプリ側はクライアントIPを同じ形に正規化して
# ハッシュで照合する）。前方一致は CIDR（例：203.0.113.0/24）として
# 保存し、公開設定にはプレフィックス長とネットワークのハッシュだけを載せる。
# 既定は「公開・ブロックなし・個人アカウント例外なし」で、設定が読めない
# ときもこの既定に倒れる（Worker 障害で全員が締め出されるのを防ぐ既存方針）。


def normalize_ip(raw) -> str | None:
    """IPアドレス文字列を正規化する（IPv6 は圧縮表記）。不正なら None。"""
    if not isinstance(raw, str):
        return None
    text = raw.strip().strip("[]")
    if not text or len(text) > 64:
        return None
    # IPv4 にポートが付いた形（"203.0.113.1:1234"）はポートを落とす。
    if text.count(":") == 1 and "." in text:
        text = text.rsplit(":", 1)[0]
    try:
        return ipaddress.ip_address(text).compressed
    except ValueError:
        return None


def normalize_block_target(raw) -> str | None:
    """IPブロック対象を正規化する。

    単一IPのほか、前方一致として CIDR（203.0.113.0/24、
    2001:db8::/32）と IPv4 の末尾ドット表記（203.0.113. は /24、
    203.0. は /16）を受け付ける。誤って広範囲を止めないよう、
    IPv4 は /16〜/32、IPv6 は /32〜/128 の範囲だけを許可する。
    単一IP相当（/32・/128）は通常のIP表記へ寄せる。
    """
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text or len(text) > 80:
        return None

    # IPv4 の前方一致表記。"203.0.113." / "203.0." だけを許可し、
    # /8 相当の "203." は広すぎるため受け付けない。
    if text.endswith(".") and ":" not in text and "/" not in text:
        parts = text[:-1].split(".")
        if len(parts) not in (2, 3):
            return None
        try:
            octets = [int(part) for part in parts]
        except ValueError:
            return None
        if any(str(octet) != part or not 0 <= octet <= 255
               for octet, part in zip(octets, parts)):
            return None
        prefix_length = len(parts) * 8
        network_ip = ".".join(str(octet) for octet in octets + [0] * (4 - len(octets)))
        return f"{network_ip}/{prefix_length}"

    if "/" in text:
        address_text, separator, prefix_text = text.rpartition("/")
        if not separator or not prefix_text.isdigit():
            return None
        normalized = normalize_ip(address_text)
        if normalized is None:
            return None
        address = ipaddress.ip_address(normalized)
        prefix_length = int(prefix_text)
        min_prefix = 16 if address.version == 4 else 32
        if not min_prefix <= prefix_length <= address.max_prefixlen:
            return None
        if prefix_length == address.max_prefixlen:
            return normalized
        network = ipaddress.ip_network(f"{normalized}/{prefix_length}", strict=False)
        return network.compressed

    return normalize_ip(text)


_TRUSTED_PROXY_NETWORKS = [
    ipaddress.ip_network(cidr) for cidr in (
        "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
        "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
        "::1/128", "fc00::/7", "fe80::/10",
    )
]

# v2.70: Render の前段 Cloudflare のエッジIPレンジ（公開一覧）。
# 接続元がこのレンジのときは Cloudflare 経由とみなし、
# CF-Connecting-IP（Cloudflare が上書きする実クライアントIP）を信用する。
# 以前はプライベートIPの接続元しか前段プロキシと認めなかったため、
# エッジIPがそのまま接続元に見える経路ではエッジIP自体を
# クライアントIPとして記録してしまい、個別パスワード欄の
# 最終接続IPが実IPと違う値になっていた。
_CLOUDFLARE_NETWORKS = [
    ipaddress.ip_network(cidr) for cidr in (
        "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22",
        "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18",
        "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22",
        "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
        "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
        "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32",
        "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29",
        "2c0f:f248::/32",
    )
]


def client_ip_from(request) -> str:
    """クライアントIPを返す（v1.71で信頼境界を修正）。

    Render 前段（Cloudflare）はクライアントが送った X-Forwarded-For を
    消さずに末尾へ追記するため、先頭要素は偽装できる。IPブロックや
    レート制限の回避に使える形にしないため、次の順で判定する。
    1. 接続元がプライベート/ループバック、または Cloudflare の
       エッジIPレンジ（＝前段プロキシ経由）のときだけ
       CF-Connecting-IP（Cloudflare が上書きする値）を使う。
    2. 同じ条件で XFF がある場合は「末尾から2番目」（前段が追記した
       実クライアント。末尾は Cloudflare のエッジIP）を使う。1要素だけ
       ならそれを使う（玄関プロキシが実IPを1つだけ入れる経路）。
    3. それ以外（直接接続）は転送ヘッダーを信用せず接続元を使う。
    """
    peer = (request.client.host if request.client else None) or ""
    peer_ip = normalize_ip(peer)
    peer_is_proxy = False
    if peer_ip:
        # is_private は文書用レンジ等も含むため、前段プロキシとして
        # 信頼する範囲（RFC1918・ループバック・リンクローカル・CGNAT・
        # ULA）だけを明示する。
        addr = ipaddress.ip_address(peer_ip)
        peer_is_proxy = any(
            addr.version == net.version and addr in net
            for net in _TRUSTED_PROXY_NETWORKS + _CLOUDFLARE_NETWORKS
        )
    if peer_is_proxy:
        cf_ip = normalize_ip(request.headers.get("cf-connecting-ip") or "")
        if cf_ip:
            return cf_ip
        forwarded = request.headers.get("x-forwarded-for") or ""
        entries = [normalize_ip(e) for e in forwarded.split(",")]
        entries = [e for e in entries if e]
        if len(entries) >= 2:
            return entries[-2]
        if len(entries) == 1:
            return entries[0]
    return peer_ip or peer or "unknown"


def client_ip_details(request) -> dict:
    """owner診断用：IP判定の材料を全部返す（2026-12-21 owner要望
    「ipアドレス取得とかができてない。さらに詳しい情報も」）。
    どのヘッダーが実際に届いているか分からないと直せないため、
    判定結果と生の材料を並べて見せる。"""
    peer = (request.client.host if request.client else None) or ""
    return {
        "resolved": client_ip_from(request),
        "peer": peer,
        "xForwardedFor": request.headers.get("x-forwarded-for") or "",
        "cfConnectingIp": request.headers.get("cf-connecting-ip") or "",
        "trueClientIp": request.headers.get("true-client-ip") or "",
        "xRealIp": request.headers.get("x-real-ip") or "",
        "cfIpCountry": request.headers.get("cf-ipcountry") or "",
        "userAgent": (request.headers.get("user-agent") or "")[:300],
    }


def blocked_ip_hash(normalized_ip: str) -> str:
    """ブロック照合用ハッシュ（Worker 側は保存済みIPの sha256Hex と一致させる）。"""
    return hashlib.sha256(normalized_ip.encode("utf-8")).hexdigest()


def _clean_blocked_ip_hashes(raw) -> list:
    """Worker から来たブロックIPのハッシュ一覧を整える。"""
    if not isinstance(raw, list):
        return []
    out = []
    for item in raw[:500]:
        if isinstance(item, str) and re.fullmatch(r"[0-9a-f]{64}", item):
            out.append(item)
    return out


def blocked_prefix_hash(canonical_network: str) -> str:
    """前方一致（CIDR）の照合用ハッシュ。Worker 側と文字列を一致させる。"""
    return hashlib.sha256(f"prefix:{canonical_network}".encode("utf-8")).hexdigest()


def _clean_blocked_ip_prefix_hashes(raw) -> list:
    """Worker から来た前方一致ブロックの {prefix_length, hash} 一覧を整える。"""
    if not isinstance(raw, list):
        return []
    out = []
    seen = set()
    for item in raw[:500]:
        if not isinstance(item, dict):
            continue
        prefix_length = item.get("prefix_length")
        hash_value = item.get("hash")
        if (
            isinstance(prefix_length, int)
            and not isinstance(prefix_length, bool)
            and 16 <= prefix_length <= 128
            and isinstance(hash_value, str)
            and re.fullmatch(r"[0-9a-f]{64}", hash_value)
            and (prefix_length, hash_value) not in seen
        ):
            seen.add((prefix_length, hash_value))
            out.append({"prefix_length": prefix_length, "hash": hash_value})
    return out


def is_ip_blocked(normalized_ip: str, settings: dict) -> bool:
    """正規化済みクライアントIPが単一IP／前方一致ブロックに当たるか。"""
    if blocked_ip_hash(normalized_ip) in (settings.get("blocked_ip_hashes") or []):
        return True
    prefix_specs = settings.get("blocked_ip_prefix_hashes") or []
    if not prefix_specs:
        return False
    try:
        address = ipaddress.ip_address(normalized_ip)
    except ValueError:
        return False
    hashes_by_length: dict[int, set] = {}
    for spec in prefix_specs:
        if isinstance(spec, dict):
            hashes_by_length.setdefault(spec.get("prefix_length"), set()).add(spec.get("hash"))
    for prefix_length, hashes in hashes_by_length.items():
        if not isinstance(prefix_length, int):
            continue
        # IPv4 の範囲指定は /16〜/32、IPv6 は /32〜/128。アドレス族が
        # 合わないプレフィックス長は照合しない。
        if address.version == 4 and not 16 <= prefix_length <= 32:
            continue
        if address.version == 6 and not 32 <= prefix_length <= 128:
            continue
        network = ipaddress.ip_network(
            f"{normalized_ip}/{prefix_length}", strict=False
        ).compressed
        if blocked_prefix_hash(network) in hashes:
            return True
    return False


async def _refresh_site_settings(start_at):
    """Worker からサイト設定を取り直す。成功時は新しい値、失敗時は前回値／None。"""
    global _login_configured
    try:
        client = await get_client()
        resp = await client.get(
            f"{_WORKER_BASE_URL}/api/site-settings",
            timeout=_SETTINGS_FETCH_TIMEOUT,
        )
        if resp.status_code == 200:
            data = resp.json()
            value = {
                # ログイン照合（routers.pages）が読む。以前はここに入れて
                # おらず、再起動直後の初回ログインだけ KV パスワードでは
                # なく環境変数へ落ちて失敗していた。
                "login_configured": bool(data.get("login_configured")) or _login_configured is True,
                "bandwidth_mode": data.get("bandwidth_mode") or "normal",
                "wallpaper": data.get("wallpaper"),
                "total_access": data.get("total_access") or 0,
                "thumb_quality": data.get("thumb_quality") or "standard",
                "announcement": _clean_announcement(data.get("announcement")),
                "search_priority": _clean_search_priority(data.get("search_priority")),
                # v1.29 緊急帯域保護モード：on のとき全員が最低画質・free のダウンロード停止・プリフェッチ停止。
                "emergency": data.get("emergency") is True,
                # v1.30 APIごとのTTL設定：動画情報・検索・サムネイルのキャッシュ保持時間。
                "ttl": _clean_ttl(data.get("ttl")),
                # v1.46 自動帯域ガード：月間ペース推定で帯域モードを自動で節約に倒す。
                "bandwidth_guard": _clean_bandwidth_guard(data.get("bandwidth_guard")),
                # v1.51 アクセス制限：非公開は明示的に false のときだけ。
                # ブロック対象はハッシュのみ受け取り、平文は受け取らない。
                "site_public": data.get("site_public") is not False,
                "blocked_ip_hashes": _clean_blocked_ip_hashes(data.get("blocked_ip_hashes")),
                "blocked_ip_prefix_hashes": _clean_blocked_ip_prefix_hashes(
                    data.get("blocked_ip_prefix_hashes")
                ),
                "ip_block_personal_exempt": data.get("ip_block_personal_exempt") is True,
                # v1.63 Webプロキシ別サービスの有効化トグル（既定オフ）。
                "web_proxy_enabled": data.get("web_proxy_enabled") is True,
                # v2.32 動画配信ブロックリスト。null=未設定（既定が有効）、
                # リスト=ownerが設定した有効リスト（空も可）。
                "web_proxy_blocked_domains": (
                    data.get("web_proxy_blocked_domains")
                    if isinstance(data.get("web_proxy_blocked_domains"), list)
                    and len(data["web_proxy_blocked_domains"]) <= 200
                    and all(isinstance(d, str)
                            for d in data["web_proxy_blocked_domains"])
                    else None),
            }
            if value["bandwidth_mode"] not in ("normal", "limited", "relaxed"):
                value["bandwidth_mode"] = "normal"
            if value["thumb_quality"] not in ("high", "standard", "economy"):
                value["thumb_quality"] = "standard"
            # login_configured は True になったら True のままにする。
            # KV の読みが遅れて false が返ってきたときに上書きしないため。
            if data.get("login_configured"):
                _login_configured = True
            # 更新中に owner がキャッシュをリセットしていたら、古い取得
            # 結果で上書きしない（変更直後の設定を巻き戻さない）。
            if _site_settings_cache["at"] == start_at:
                _site_settings_cache.update(
                    {"value": value, "at": time.time(), "fail_at": 0.0})
                return value
            return _site_settings_cache["value"]
    except Exception:
        pass
    if _site_settings_cache["at"] == start_at:
        _site_settings_cache["fail_at"] = time.time()
    return _site_settings_cache["value"]


def _ensure_site_settings_refresh():
    global _site_settings_refresh_task
    if _site_settings_refresh_task is None or _site_settings_refresh_task.done():
        _site_settings_refresh_task = asyncio.ensure_future(
            _refresh_site_settings(_site_settings_cache["at"]))
    return _site_settings_refresh_task


async def get_site_settings() -> dict:
    """Worker のサイト設定を返す。取得できなければ既定値（normal・壁紙なし）。"""
    now = time.time()
    if _site_settings_cache["value"] is not None:
        if now - _site_settings_cache["at"] < _SITE_SETTINGS_CACHE_TTL:
            return _site_settings_cache["value"]
        # v2.00: 期限切れでも前回値を即返し、裏で1本だけ更新する。
        # Worker 不調時に全リクエストが問い合わせ待ちで詰まるのを防ぐ。
        if now - _site_settings_cache.get("fail_at", 0.0) >= _SETTINGS_NEGATIVE_TTL:
            _ensure_site_settings_refresh()
        return _site_settings_cache["value"]
    defaults = {"login_configured": _login_configured is True, "bandwidth_mode": "normal", "wallpaper": None, "total_access": 0, "thumb_quality": "standard", "announcement": {"text": "", "enabled": False}, "search_priority": list(_DEFAULT_SEARCH_PRIORITY), "emergency": False, "ttl": dict(_DEFAULT_TTL), "bandwidth_guard": dict(_DEFAULT_BANDWIDTH_GUARD), "site_public": True, "blocked_ip_hashes": [], "blocked_ip_prefix_hashes": [], "ip_block_personal_exempt": False, "web_proxy_enabled": False, "web_proxy_blocked_domains": None}
    if 0 < now - _site_settings_cache.get("fail_at", 0.0) < _SETTINGS_NEGATIVE_TTL:
        return defaults
    # 前回値なし: 同時アクセスは1本の取得に合流する。
    value = await asyncio.shield(_ensure_site_settings_refresh())
    return value or defaults


async def is_emergency() -> bool:
    """緊急帯域保護モードが on かどうか。取得失敗時は off（通常通り）。"""
    settings = await get_site_settings()
    return settings.get("emergency") is True


async def get_bandwidth_mode() -> str:
    """現在の帯域モード（"normal"|"limited"|"relaxed"）。取得失敗時は "normal"。"""
    settings = await get_site_settings()
    mode = settings.get("bandwidth_mode") or "normal"
    return mode if mode in ("normal", "limited", "relaxed") else "normal"


# ── 自動帯域ガード（v1.46／v1.47で月次累積の永続化） ──────────────────────
# BANDWIDTH カウンタはプロセス内だけの記録で、再起動すると 0 に戻る。
# v1.46 では「起動してからの送信ペース」を月間に換算した推定値だけを
# 使っていたが、v1.47 からは当月の累積を KV に永続化し（下記）、
# 再起動をまたいだ実績ベースの推定も併用する。どちらの推定も
# サンプルが少ないうちは暴れるため、最低 6 時間分たまるまでは使わない。
_BANDWIDTH_PACE_MIN_SAMPLE_SECONDS = 6 * 60 * 60
_SECONDS_PER_MONTH = 30 * 24 * 60 * 60

_JST = _datetime.timezone(_datetime.timedelta(hours=9))


def _bandwidth_month(now: float | None = None) -> str:
    """帯域の集計月（JST の "YYYY-MM"）。Worker 側の jstToday と月を揃える。"""
    if now is None:
        now = time.time()
    return _datetime.datetime.fromtimestamp(now, _JST).strftime("%Y-%m")


def _month_window(now: float | None = None) -> tuple[str, float, float]:
    """当月（JST）の (月, 月初からの経過秒, 月の総秒数) を返す。"""
    if now is None:
        now = time.time()
    dt = _datetime.datetime.fromtimestamp(now, _JST)
    start = dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    days = _calendar.monthrange(dt.year, dt.month)[1]
    return dt.strftime("%Y-%m"), max(0.0, now - start.timestamp()), float(days * 24 * 60 * 60)


# ── 帯域の月次累積の永続化（v1.47） ────────────────────────────────────────
# 当月の累積を Cloudflare KV（Worker の /api/stats/bandwidth、キー
# bandwidth_usage:<YYYY-MM>）へ定期的に記録し、起動時に読み戻す。
# 記録は「KV 記録済み分（base）＋このプロセスの未記録分
# （BANDWIDTH − counted）」の絶対値スナップショットで送り、Worker 側で
# 項目ごとの最大値を残す。書き込みは小さな JSON のみで、頻度は
# 5 分間隔＋256KB 以上たまったとき（5MB 以上なら間隔を待たない）に抑える。
# KV が読めない・書けない環境では従来のプロセス内推定に倒れる
# （例外は外に出さない）。新しい常駐プロセスは作らず、既存の
# keepalive ループとリクエスト処理のついでに読み書きする。
_BANDWIDTH_FLUSH_INTERVAL_SECONDS = 5 * 60
_BANDWIDTH_FLUSH_MIN_BYTES = 256 * 1024
_BANDWIDTH_FLUSH_FORCE_BYTES = 5 * 1024 * 1024
_BANDWIDTH_LOAD_RETRY_SECONDS = 60

_BANDWIDTH_USAGE = {
    "month": None,          # 対象月（JST の "YYYY-MM"）
    "base_bytes": 0,        # KV に記録済みの当月累積
    "base_requests": 0,
    "base_by_path": {},     # KV に記録済みの経路別内訳
    "counted_bytes": 0,     # このプロセスの送信量のうち base に含めた分
    "counted_requests": 0,
    "counted_by_path": {},  # 同上（経路別）
    "loaded": False,        # KV の読み戻しが済んでいるか
    "maintaining": False,   # 読み書きの実行中フラグ（多重実行の防止）
    "last_attempt_at": 0.0,  # 読み戻しの最終試行時刻（失敗時の間引き）
    "last_flush_at": 0.0,   # 記録の最終成功時刻
}


def _clean_bandwidth_usage_record(raw) -> dict:
    """Worker から来た月次累積を {bytes, requests, by_path} に整える。"""
    out = {"bytes": 0, "requests": 0, "by_path": {}}
    if not isinstance(raw, dict):
        return out
    b = raw.get("bytes")
    if isinstance(b, int) and not isinstance(b, bool) and b > 0:
        out["bytes"] = b
    r = raw.get("requests")
    if isinstance(r, int) and not isinstance(r, bool) and r > 0:
        out["requests"] = r
    by_path = raw.get("by_path")
    if isinstance(by_path, dict):
        for group, v in list(by_path.items())[:64]:
            if not isinstance(group, str) or not group or len(group) > 64:
                continue
            if not isinstance(v, dict):
                continue
            gb = v.get("bytes")
            gr = v.get("requests")
            out["by_path"][group] = {
                "bytes": gb if isinstance(gb, int) and not isinstance(gb, bool) and gb > 0 else 0,
                "requests": gr if isinstance(gr, int) and not isinstance(gr, bool) and gr > 0 else 0,
            }
    return out


def _process_bandwidth_snapshot() -> tuple[int, int, dict]:
    """このプロセスのカウンタの現在値（バイト数・リクエスト数・内訳のコピー）。"""
    by_path = {}
    for group, v in (BANDWIDTH.get("by_path") or {}).items():
        if isinstance(v, dict):
            by_path[group] = {"bytes": int(v.get("bytes") or 0), "requests": int(v.get("requests") or 0)}
    return int(BANDWIDTH.get("bytes") or 0), int(BANDWIDTH.get("requests") or 0), by_path


def _combined_bandwidth_total() -> dict:
    """状態が保持する月についての累積（KV 記録済み分＋このプロセスの未記録分）。"""
    st = _BANDWIDTH_USAGE
    proc_bytes, proc_requests, proc_by_path = _process_bandwidth_snapshot()
    by_path = {}
    for group in set(st["base_by_path"]) | set(st["counted_by_path"]) | set(proc_by_path):
        base = st["base_by_path"].get(group) or {}
        counted = st["counted_by_path"].get(group) or {}
        proc = proc_by_path.get(group) or {}
        by_path[group] = {
            "bytes": int(base.get("bytes") or 0) + max(0, int(proc.get("bytes") or 0) - int(counted.get("bytes") or 0)),
            "requests": int(base.get("requests") or 0) + max(0, int(proc.get("requests") or 0) - int(counted.get("requests") or 0)),
        }
    return {
        "month": st["month"],
        "bytes": st["base_bytes"] + max(0, proc_bytes - st["counted_bytes"]),
        "requests": st["base_requests"] + max(0, proc_requests - st["counted_requests"]),
        "by_path": by_path,
        "persisted": bool(st["loaded"]),
    }


def monthly_bandwidth_total(now: float | None = None) -> dict:
    """当月（JST）の累積送信量 {month, bytes, requests, by_path, persisted}。
    永続化の状態が当月分でない間（起動直後・月替わりの直後）は、
    このプロセスが送った分だけを persisted=False で返す。"""
    if now is None:
        now = time.time()
    month = _bandwidth_month(now)
    if _BANDWIDTH_USAGE["month"] == month:
        return _combined_bandwidth_total()
    proc_bytes, proc_requests, proc_by_path = _process_bandwidth_snapshot()
    return {
        "month": month,
        "bytes": proc_bytes,
        "requests": proc_requests,
        "by_path": proc_by_path,
        "persisted": False,
    }


async def _fetch_bandwidth_usage(month: str) -> dict | None:
    """Worker から当月の累積記録を読む。失敗したら None。"""
    try:
        client = await get_client()
        resp = await client.get(
            f"{_WORKER_BASE_URL}/api/stats/bandwidth",
            params={"month": month},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        if resp.status_code == 200:
            data = resp.json()
            if data.get("ok"):
                return _clean_bandwidth_usage_record(data)
    except Exception:
        pass
    return None


async def _post_bandwidth_usage(snapshot: dict) -> dict | None:
    """当月の累積スナップショットを Worker へ記録する。
    成功したら Worker が保持する（最大値マージ後の）記録を返し、失敗は None。"""
    try:
        client = await get_client()
        resp = await client.post(
            f"{_WORKER_BASE_URL}/api/stats/bandwidth",
            json={
                "month": snapshot["month"],
                "bytes": snapshot["bytes"],
                "requests": snapshot["requests"],
                "by_path": snapshot["by_path"],
            },
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        if resp.status_code == 200:
            data = resp.json()
            if data.get("ok"):
                return _clean_bandwidth_usage_record(data)
    except Exception:
        pass
    return None


async def _flush_bandwidth_usage(now: float, force: bool = False) -> None:
    """未記録分がたまっていれば KV へ記録する（頻度は定数で抑制）。"""
    st = _BANDWIDTH_USAGE
    if not st["loaded"] or st["month"] is None:
        return
    snapshot = _combined_bandwidth_total()
    unflushed = snapshot["bytes"] - st["base_bytes"]
    if unflushed <= 0:
        return
    if not force:
        if unflushed < _BANDWIDTH_FLUSH_FORCE_BYTES:
            if now - st["last_flush_at"] < _BANDWIDTH_FLUSH_INTERVAL_SECONDS:
                return
            if unflushed < _BANDWIDTH_FLUSH_MIN_BYTES:
                return
    stored = await _post_bandwidth_usage(snapshot)
    if stored is None:
        return
    # Worker 側の最大値マージで、自プロセスのスナップショットより大きい
    # 値が返ることがある（他プロセスが先に記録した場合）。返ってきた記録を
    # base に採用し、このプロセス分は現在値まで含めたことにする。
    st["base_bytes"] = max(snapshot["bytes"], stored["bytes"])
    st["base_requests"] = max(snapshot["requests"], stored["requests"])
    st["base_by_path"] = stored["by_path"] or snapshot["by_path"]
    proc_bytes, proc_requests, proc_by_path = _process_bandwidth_snapshot()
    st["counted_bytes"] = proc_bytes
    st["counted_requests"] = proc_requests
    st["counted_by_path"] = proc_by_path
    st["last_flush_at"] = now


async def _maintain_bandwidth_usage(now: float | None = None) -> None:
    """月次累積の読み戻し・月替わり処理・記録をまとめて行う。
    既存の keepalive ループとリクエスト処理のついでから呼ばれる。
    失敗しても例外は外に出さない（帯域ガードは従来推定に倒れる）。"""
    if now is None:
        now = time.time()
    st = _BANDWIDTH_USAGE
    if st["maintaining"]:
        return
    st["maintaining"] = True
    try:
        month = _bandwidth_month(now)
        if st["month"] is not None and st["month"] != month:
            # 月替わり：旧月の最終分を記録してから新しい月へ切り替える。
            # counted は現在のプロセス値に合わせ、新しい月では
            # 月替わり以降に送った分だけを数える（二重数えの防止）。
            if st["loaded"]:
                await _flush_bandwidth_usage(now, force=True)
            proc_bytes, proc_requests, proc_by_path = _process_bandwidth_snapshot()
            st.update({
                "month": month,
                "base_bytes": 0, "base_requests": 0, "base_by_path": {},
                "counted_bytes": proc_bytes, "counted_requests": proc_requests,
                "counted_by_path": proc_by_path,
                "loaded": False, "last_flush_at": 0.0,
            })
        elif st["month"] is None:
            st["month"] = month
        if not st["loaded"]:
            if st["last_attempt_at"] and now - st["last_attempt_at"] < _BANDWIDTH_LOAD_RETRY_SECONDS:
                return
            st["last_attempt_at"] = now
            record = await _fetch_bandwidth_usage(month)
            if record is None:
                return
            st["base_bytes"] = record["bytes"]
            st["base_requests"] = record["requests"]
            st["base_by_path"] = record["by_path"]
            st["loaded"] = True
        await _flush_bandwidth_usage(now)
    except Exception:
        pass
    finally:
        st["maintaining"] = False


def maybe_schedule_bandwidth_maintenance(now: float | None = None) -> None:
    """リクエスト処理のついでに呼ぶ軽い入口。読み書きが要るときだけ
    バックグラウンドで _maintain_bandwidth_usage を走らせる。"""
    if now is None:
        now = time.time()
    st = _BANDWIDTH_USAGE
    if st["maintaining"]:
        return
    month = _bandwidth_month(now)
    if st["month"] != month:
        need = True
    elif not st["loaded"]:
        need = not st["last_attempt_at"] or now - st["last_attempt_at"] >= _BANDWIDTH_LOAD_RETRY_SECONDS
    else:
        unflushed = int(BANDWIDTH.get("bytes") or 0) - st["counted_bytes"]
        need = unflushed >= _BANDWIDTH_FLUSH_FORCE_BYTES or (
            unflushed >= _BANDWIDTH_FLUSH_MIN_BYTES
            and now - st["last_flush_at"] >= _BANDWIDTH_FLUSH_INTERVAL_SECONDS
        )
    if not need:
        return
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return
    asyncio.ensure_future(_maintain_bandwidth_usage(now))


def estimate_bandwidth_pace(now: float | None = None) -> dict:
    """起動からの送信ペースと、月間に換算した推定使用量を返す。
    sample_ready が False の間は projected_monthly_bytes は None。

    v1.47: KV に永続化した当月累積が読めている場合は、月内の経過割合から
    の推定も候補に加え、大きい方を採用する（ガードは安全側に倒す）。
    当月累積そのもの（monthly_bytes 等）もあわせて返す。"""
    if now is None:
        now = time.time()
    elapsed = max(0.0, now - BANDWIDTH_STARTED_AT)
    total = int(BANDWIDTH.get("bytes") or 0)
    proc_projected = None
    if elapsed >= _BANDWIDTH_PACE_MIN_SAMPLE_SECONDS and total > 0:
        proc_projected = int(total * (_SECONDS_PER_MONTH / elapsed))
    monthly = monthly_bandwidth_total(now)
    _month, month_elapsed, month_seconds = _month_window(now)
    cum_projected = None
    if (
        monthly["persisted"]
        and monthly["bytes"] > 0
        and month_elapsed >= _BANDWIDTH_PACE_MIN_SAMPLE_SECONDS
    ):
        cum_projected = int(monthly["bytes"] * (month_seconds / month_elapsed))
    candidates = [p for p in (proc_projected, cum_projected) if p is not None]
    projected = max(candidates) if candidates else None
    return {
        "bytes": total,
        "requests": int(BANDWIDTH.get("requests") or 0),
        "elapsed_seconds": int(elapsed),
        "sample_ready": projected is not None,
        "projected_monthly_bytes": projected,
        # v1.47: 当月累積（KV 記録済み＋このプロセスの未記録分）。
        "month": monthly["month"],
        "monthly_bytes": monthly["bytes"],
        "monthly_requests": monthly["requests"],
        "monthly_persisted": monthly["persisted"],
    }


def guard_wants_limited(settings: dict, pace: dict | None = None) -> bool:
    """自動帯域ガードが「節約に倒すべき」と判断するかどうか（同期・純粋関数）。"""
    guard = _clean_bandwidth_guard((settings or {}).get("bandwidth_guard"))
    if not guard["enabled"]:
        return False
    if pace is None:
        pace = estimate_bandwidth_pace()
    budget_bytes = guard["monthly_budget_mb"] * 1024 * 1024
    # v1.47: KV に永続化された当月累積が既に予算を超えていれば、
    # ペース推定を待たずに実績ベースで発動する。
    monthly_bytes = pace.get("monthly_bytes")
    if pace.get("monthly_persisted") and isinstance(monthly_bytes, int) and monthly_bytes > budget_bytes:
        return True
    projected = pace.get("projected_monthly_bytes")
    if projected is None:
        return False
    return projected > budget_bytes


def effective_bandwidth_mode(manual_mode: str, settings: dict, pace: dict | None = None) -> str:
    """手動の帯域モードと自動ガードを合成した実効モード（同期・純粋関数）。
    手動で節約なら常に節約。ガード発動時は通常／緩和のどちらでも節約に倒す。
    ガードが発動していなければ手動モードをそのまま尊重する。"""
    if manual_mode not in ("normal", "limited", "relaxed"):
        manual_mode = "normal"
    if manual_mode == "limited":
        return "limited"
    if guard_wants_limited(settings, pace):
        return "limited"
    return manual_mode


async def get_effective_bandwidth_mode() -> str:
    """実効帯域モード。制限を課す側（中継の可否など）はこちらを見る。"""
    settings = await get_site_settings()
    manual = settings.get("bandwidth_mode") or "normal"
    return effective_bandwidth_mode(manual, settings)


async def record_access() -> None:
    """累計アクセス数を 1 増やす（ログイン成功時に呼ぶ）。失敗しても無視する。"""
    try:
        client = await get_client()
        await client.post(
            f"{_WORKER_BASE_URL}/api/stats/access",
            json={"delta": 1},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
    except Exception:
        pass
# v1.79: max_connections を明示して上限を引き上げる。proxy_parallel は
# 1リクエストで十数インスタンスへ並列接続し、同時アクセスが重なると
# 既定上限（100）に当たって PoolTimeout で一斉に失敗することがあった。
# keepalive はホスト別に効くため、母数の多い Invidious 宛てでも
# 接続の再利用が効くよう 50 本まで保持する。
_CLIENT_LIMITS = httpx.Limits(
    max_connections=200,
    max_keepalive_connections=50,
    keepalive_expiry=30.0,
)

http_client: httpx.AsyncClient = None


async def get_client() -> httpx.AsyncClient:
    global http_client
    if http_client is None or http_client.is_closed:
        http_client = httpx.AsyncClient(
            timeout=_CLIENT_TIMEOUT,
            limits=_CLIENT_LIMITS,
            follow_redirects=True,
        )
    return http_client


# ── Keepalive ─────────────────────────────────────────────────────────────────

_keepalive_self_url: str = ""


async def _periodic_keepalive():
    """Ping self and dependent services every 10 minutes to prevent cold starts."""
    await asyncio.sleep(60)
    while True:
        targets = list(KEEPALIVE_TARGETS)
        if _keepalive_self_url:
            targets.append(f"{_keepalive_self_url}/whats")
        for t in targets:
            try:
                client = await get_client()
                await client.get(t, timeout=10)
            except Exception:
                pass
        # v1.47: 帯域の月次累積を KV へ読み書きする（10分ごとのついで。
        # 失敗しても _maintain_bandwidth_usage の中で握りつぶす）。
        await _maintain_bandwidth_usage()
        await asyncio.sleep(10 * 60)


# ── Templates ─────────────────────────────────────────────────────────────────

templates = Jinja2Templates(directory="templates")


def _get_static_ver() -> str:
    h = hashlib.md5()
    static_root = pathlib.Path("templates/static")
    try:
        # v1.74: アイコン類も含める（ホーム画面アイコン変更時に古い
        # アイコンがキャッシュに残らないようにする）
        for f in (sorted(static_root.rglob("*.js")) + sorted(static_root.rglob("*.css"))
                  + sorted(static_root.glob("*.png")) + sorted(static_root.glob("*.ico"))
                  + sorted(static_root.glob("*.json"))):
            h.update(f.read_bytes())
        return h.hexdigest()[:8]
    except Exception:
        pass
    return str(int(time.time()))


_STATIC_VER = _get_static_ver()
templates.env.globals["static_ver"] = _STATIC_VER
templates.env.globals["site_name"] = DISPLAY_NAME
templates.env.globals["site_version"] = DISPLAY_VERSION

# ── Instance cache ────────────────────────────────────────────────────────────

category_cache: dict = {}

# ── Proxy response cache ───────────────────────────────────────────────────────

_proxy_resp_cache: dict = {}
_proxy_resp_ttl: dict = {
    "video":           180,
    "trending":        300,
    "trending_music":  300,
    "trending_gaming": 300,
    "trending_news":   300,
    "trending_movies": 300,
    "search":          180,
    "search_suggestions": 30,
    "channel":         120,
    "channel_videos":  120,
    "channel_shorts":  120,
    "channel_streams": 120,
    "channel_latest":  120,
    "popular":         300,
    "hashtag":         90,
    "comments":        120,
    "playlist":        180,
}
_PROXY_RESP_DEFAULT_TTL = 60
_PROXY_RESP_MAX_SIZE = 150

# ── In-flight request deduplication ──────────────────────────────────────────

_proxy_inflight: dict = {}


_INVIDIOUS_LIST_KEY = "__invidious_list__"


async def _fetch_registry_instances() -> list:
    """api.invidious.io の公式レジストリからインスタンス一覧を取得する。"""
    try:
        client = await get_client()
        resp = await client.get(INVIDIOUS_REGISTRY_URL, timeout=10)
        resp.raise_for_status()
        data = resp.json()
        out = []
        for item in data if isinstance(data, list) else []:
            if isinstance(item, list) and item and isinstance(item[0], str):
                host = item[0].strip().rstrip("/")
                # v1.92 緊急修理: レジストリには .onion / .i2p / .ygg 等、
                # 通常の HTTPS では到達できないホストが混ざる。直列
                # フェイルオーバーでこれらを踏むと接続待ちだけで
                # 動画情報取得が数十秒級に膨らみ、全体が失敗していた。
                # v2.23: inv-ygg.* のような Yggdrasil 経由ホストも通常の
                # HTTPS では実質到達できず、直列試行の待ち時間になるため外す。
                if (host.endswith((".onion", ".i2p", ".ygg")) or "." not in host
                        or "-ygg." in host or host.startswith("inv-ygg.")):
                    continue
                out.append("https://" + host)
        return out
    except Exception:
        return []


async def _fetch_invidious_list() -> list:
    """インスタンス一覧をキャッシュ付きで取得する。

    かつては本家リポジトリの injidious.json を取得していたが、独立に伴い
    公式レジストリ（api.invidious.io）と内蔵フォールバックのみを使う。
    """
    now = time.time()
    cached = category_cache.get(_INVIDIOUS_LIST_KEY)
    if cached and now - cached["time"] < CACHE_TTL:
        return cached["instances"]
    instances = []
    # 公式レジストリと動作確認済みフォールバックを合成する。
    # インスタンスは入れ替わりが激しいため、複数ソースを束ねて母数を確保し、
    # 一覧の取得失敗・空振りでも探索系（trending/search 等）が全滅しないようにする
    registry = await _fetch_registry_instances()
    # v1.92 緊急修理: 動作確認済みフォールバックを先頭に置く。直列
    # フェイルオーバーでは順序がそのまま待ち時間になるため、未確認の
    # レジストリ候補（403 や無応答が多い）を先に踏まない。
    merged = list(dict.fromkeys([*FALLBACK_INSTANCES, *instances, *registry]))
    if not merged:
        if cached:
            return cached["instances"]
        return []
    category_cache[_INVIDIOUS_LIST_KEY] = {"instances": merged, "time": now}
    return merged


async def get_instances(category: str) -> list:
    return _instances_for_category(await _fetch_invidious_list(), category)


async def get_video_back_instances() -> list:
    return _instances_for_category(await _fetch_invidious_list(), "video")


# ── Proxy helpers ─────────────────────────────────────────────────────────────

_RETRYABLE = (httpx.RemoteProtocolError, httpx.LocalProtocolError, httpx.ConnectError)


async def _try_instance(base: str, invidious_path: str) -> dict:
    client = await get_client()
    for attempt in range(2):
        try:
            # v1.92 緊急修理: 1インスタンスあたりの待ちを上限8秒に切る。
            # 共有クライアント既定（read 18秒）のままだと、無応答の
            # インスタンスを数件踏むだけで動画情報取得が全体失敗した。
            resp = await client.get(
                base + invidious_path,
                timeout=httpx.Timeout(connect=3.0, read=6.0, write=3.0, pool=3.0),
            )
            resp.raise_for_status()
            return {"data": resp.json(), "used_instance": base}
        except _RETRYABLE:
            if attempt == 0:
                # v1.79: 即時リトライだと、相手側の一時的な切断や
                # keepalive の半死接続をそのまま踏み直すことがある。
                # 短い待機を挟んでから張り直す。
                await asyncio.sleep(0.3)
                continue
            raise


# v1.99 安定化: インスタンス健全性記録と自動回避。
# 従来は失敗したインスタンスの記録が無く、直列フェイルオーバーが
# 毎回一覧の先頭から死んだインスタンスを踏み直していた（1件あたり
# 最大8秒級の待ちが検索・動画情報・チャンネルのたびに再発する）。
# 失敗したインスタンスは一定時間だけ後回しにし、成功したら即復帰
# させる。全件が回避中でも試行自体は止めない（回避期限の早い順に
# 並べ替えるだけ）ので、候補が1件しか無い経路も壊れない。
_INSTANCE_HEALTH: dict = {}
_INSTANCE_COOLDOWN_BASE = 60.0
_INSTANCE_COOLDOWN_MAX = 600.0

# v2.13 健全性マトリクス: クールダウン（直近の連続失敗）とは別に、
# インスタンスごとの累計成功/失敗・応答時間EWMA・最終成功/失敗時刻を
# 記録する。healthページでの可視化と、成績の悪いインスタンスの
# 後回し（下記 _order_instances_by_health）に使う。プロセス内のみ。
_INSTANCE_STATS: dict = {}
_INSTANCE_STATS_MAX = 500


def _instance_stat(base: str) -> dict:
    st = _INSTANCE_STATS.get(base)
    if st is None:
        if len(_INSTANCE_STATS) >= _INSTANCE_STATS_MAX:
            # 最も古く触られたものから捨てる（記録が無い扱いに戻るだけ）
            oldest = min(_INSTANCE_STATS, key=lambda k: _INSTANCE_STATS[k].get("last_at", 0))
            _INSTANCE_STATS.pop(oldest, None)
        st = {"ok": 0, "fail": 0, "ewma_ms": None, "last_ok": 0.0, "last_fail": 0.0, "last_at": 0.0, "recent": []}
        _INSTANCE_STATS[base] = st
    return st


def _instance_stat_record(base: str, ok: bool, latency_ms: float | None = None, now: float | None = None) -> None:
    now = time.time() if now is None else now
    st = _instance_stat(base)
    st["ok" if ok else "fail"] += 1
    st.setdefault("recent", []).append(bool(ok))
    del st["recent"][:-10]
    st["last_ok" if ok else "last_fail"] = now
    st["last_at"] = now
    if latency_ms is not None and latency_ms >= 0:
        prev = st.get("ewma_ms")
        st["ewma_ms"] = float(latency_ms) if prev is None else prev * 0.7 + float(latency_ms) * 0.3


def instance_matrix_snapshot(now: float | None = None) -> list:
    """v2.13 健全性マトリクス。試行実績のあるインスタンスを成績順に返す。
    公開レジストリのホスト名のみで、秘密情報は含まない。"""
    from urllib.parse import urlparse
    now = time.time() if now is None else now
    out = []
    for base, st in _INSTANCE_STATS.items():
        total = int(st.get("ok") or 0) + int(st.get("fail") or 0)
        if total <= 0:
            continue
        health = _INSTANCE_HEALTH.get(base) or {}
        cooling = int(health.get("until", 0) - now)
        out.append({
            "host": urlparse(base).hostname or base,
            "ok": int(st.get("ok") or 0), "fail": int(st.get("fail") or 0),
            "rate": round(int(st.get("ok") or 0) / total, 3),
            "avg_ms": int(st["ewma_ms"]) if st.get("ewma_ms") is not None else None,
            "cooling_sec": cooling if cooling > 0 else 0,
            "last_ok_ago_sec": int(now - st["last_ok"]) if st.get("last_ok") else None,
            "last_fail_ago_sec": int(now - st["last_fail"]) if st.get("last_fail") else None,
        })
    out.sort(key=lambda e: (-e["rate"], e["avg_ms"] if e["avg_ms"] is not None else 10**9, e["host"]))
    return out[:50]

# v2.13 健全性マトリクス: クールダウン（直近の連続失敗）とは別に、
# インスタンスごとの累計成功/失敗・応答時間EWMA・最終成功/失敗時刻を
# 記録する。healthページでの可視化と、成績の悪いインスタンスの
# 後回し（下記 _order_instances_by_health）に使う。プロセス内のみ。
_INSTANCE_STATS: dict = {}
_INSTANCE_STATS_MAX = 500


def _instance_stat(base: str) -> dict:
    st = _INSTANCE_STATS.get(base)
    if st is None:
        if len(_INSTANCE_STATS) >= _INSTANCE_STATS_MAX:
            # 最も古く触られたものから捨てる（記録が無い扱いに戻るだけ）
            oldest = min(_INSTANCE_STATS, key=lambda k: _INSTANCE_STATS[k].get("last_at", 0))
            _INSTANCE_STATS.pop(oldest, None)
        st = {"ok": 0, "fail": 0, "ewma_ms": None, "last_ok": 0.0, "last_fail": 0.0, "last_at": 0.0, "recent": []}
        _INSTANCE_STATS[base] = st
    return st


def _instance_stat_record(base: str, ok: bool, latency_ms: float | None = None, now: float | None = None) -> None:
    now = time.time() if now is None else now
    st = _instance_stat(base)
    st["ok" if ok else "fail"] += 1
    st.setdefault("recent", []).append(bool(ok))
    del st["recent"][:-10]
    st["last_ok" if ok else "last_fail"] = now
    st["last_at"] = now
    if latency_ms is not None and latency_ms >= 0:
        prev = st.get("ewma_ms")
        st["ewma_ms"] = float(latency_ms) if prev is None else prev * 0.7 + float(latency_ms) * 0.3


def instance_matrix_snapshot(now: float | None = None) -> list:
    """v2.13 健全性マトリクス。試行実績のあるインスタンスを成績順に返す。
    公開レジストリのホスト名のみで、秘密情報は含まない。"""
    from urllib.parse import urlparse
    now = time.time() if now is None else now
    out = []
    for base, st in _INSTANCE_STATS.items():
        total = int(st.get("ok") or 0) + int(st.get("fail") or 0)
        if total <= 0:
            continue
        health = _INSTANCE_HEALTH.get(base) or {}
        cooling = int(health.get("until", 0) - now)
        out.append({
            "host": urlparse(base).hostname or base,
            "ok": int(st.get("ok") or 0), "fail": int(st.get("fail") or 0),
            "rate": round(int(st.get("ok") or 0) / total, 3),
            "avg_ms": int(st["ewma_ms"]) if st.get("ewma_ms") is not None else None,
            "cooling_sec": cooling if cooling > 0 else 0,
            "last_ok_ago_sec": int(now - st["last_ok"]) if st.get("last_ok") else None,
            "last_fail_ago_sec": int(now - st["last_fail"]) if st.get("last_fail") else None,
        })
    out.sort(key=lambda e: (-e["rate"], e["avg_ms"] if e["avg_ms"] is not None else 10**9, e["host"]))
    return out[:50]


def _instance_record_failure(base: str, now: float | None = None, latency_ms: float | None = None) -> None:
    now = time.time() if now is None else now
    _instance_stat_record(base, False, latency_ms, now)
    entry = _INSTANCE_HEALTH.get(base) or {"fails": 0, "until": 0.0}
    entry["fails"] = int(entry.get("fails") or 0) + 1
    cooldown = min(
        _INSTANCE_COOLDOWN_BASE * (2 ** (entry["fails"] - 1)),
        _INSTANCE_COOLDOWN_MAX,
    )
    entry["until"] = now + cooldown
    _INSTANCE_HEALTH[base] = entry
    if len(_INSTANCE_HEALTH) > 500:
        for k in [k for k, v in _INSTANCE_HEALTH.items() if v.get("until", 0) <= now]:
            _INSTANCE_HEALTH.pop(k, None)


def _instance_record_success(base: str, latency_ms: float | None = None) -> None:
    _INSTANCE_HEALTH.pop(base, None)
    _instance_stat_record(base, True, latency_ms)


def instance_health_snapshot(now: float | None = None) -> list:
    """v2.11 経路ヘルス可視化用。回避中のインスタンスだけを返す。
    公開レジストリのホスト名のみで、秘密情報は含まない。"""
    from urllib.parse import urlparse
    now = time.time() if now is None else now
    out = []
    for base, entry in _INSTANCE_HEALTH.items():
        remain = int(entry.get("until", 0) - now)
        if remain <= 0:
            continue
        out.append({"host": urlparse(base).hostname or base,
                    "fails": int(entry.get("fails") or 0),
                    "cooling_sec": remain})
    out.sort(key=lambda e: (-e["fails"], e["host"]))
    return out[:50]


def _order_instances_by_health(instances: list, now: float | None = None) -> list:
    now = time.time() if now is None else now
    healthy, cooling = [], []
    for base in instances:
        entry = _INSTANCE_HEALTH.get(base)
        if entry and entry.get("until", 0) > now:
            cooling.append(base)
        else:
            healthy.append(base)
    cooling.sort(key=lambda b: _INSTANCE_HEALTH[b].get("until", 0))
    # v2.13: 実績が十分（4回以上）あって成功率50%未満、または平均応答
    # 6秒超のインスタンスは、クールダウン明けでも通常組の後ろへ回す。
    # 実績不足のものは従来順のまま（動作確認済み先頭の意図を壊さない）。
    # 安定ソートなので同条件内では元の優先順を維持する。
    def _demoted(base: str) -> int:
        st = _INSTANCE_STATS.get(base)
        if not st:
            return 0
        recent = st.get("recent") or []
        # 直近10回の成績で判定し、最後が成功なら回復扱いで後回ししない
        # （クールダウン明けのプローブ成功で元の順位に戻る）。
        if len(recent) >= 4 and not recent[-1] and sum(recent) / len(recent) < 0.5:
            return 1
        total = int(st.get("ok") or 0) + int(st.get("fail") or 0)
        if total < 4:
            return 0
        if st.get("ewma_ms") is not None and st["ewma_ms"] > 6000:
            return 1
        return 0
    healthy.sort(key=_demoted)
    return healthy + cooling


def _has_valid_videos(data) -> bool:
    """Return True if response contains at least one non-parse-error video item."""
    items = data if isinstance(data, list) else data.get("videos", [])
    return any(not item.get("errorMessage") and (item.get("videoId") or item.get("title")) for item in items)


def _has_valid_stream(data) -> bool:
    """Return True if response has at least one format stream with a playable URL."""
    if not isinstance(data, dict):
        return False
    streams = data.get("formatStreams") or data.get("adaptiveFormats") or []
    return any(isinstance(s, dict) and s.get("url") for s in streams)


# ── Innertube continuation cache ──────────────────────────────────────────────

_innertube_cont_cache: dict = {}
_INNERTUBE_CONT_TTL = 600
_INNERTUBE_CONT_MAX = 200  # v1.50：上限なしだとメモリを食い潰すため200件で足切り


def _innertube_cont_set(channel_id: str, tab: str, inv_cont: str, innertube_key: str):
    key = (channel_id, tab, inv_cont)
    _innertube_cont_cache[key] = {"key": innertube_key, "time": time.time()}
    now = time.time()
    stale = [k for k, v in _innertube_cont_cache.items() if now - v["time"] > _INNERTUBE_CONT_TTL]
    for k in stale:
        del _innertube_cont_cache[k]
    # 上限を超えたら一番古いものから消す（既存の _VIDEOINFO_CACHE と同じ方式）。
    if len(_innertube_cont_cache) > _INNERTUBE_CONT_MAX:
        oldest = min(_innertube_cont_cache, key=lambda k: _innertube_cont_cache[k]["time"])
        del _innertube_cont_cache[oldest]


def _innertube_cont_get(channel_id: str, tab: str, inv_cont: str) -> str | None:
    key = (channel_id, tab, inv_cont)
    entry = _innertube_cont_cache.get(key)
    if not entry:
        return None
    if time.time() - entry["time"] > _INNERTUBE_CONT_TTL:
        del _innertube_cont_cache[key]
        return None
    return entry["key"]


# ── Innertube video extraction ────────────────────────────────────────────────

def _extract_innertube_videos(data: dict) -> tuple:
    """Parse innertube channel tab response. Returns (videos, raw_cont_token)."""
    result = []
    raw_cont_token = data.get("_rawContToken") or None

    contents = data.get("current_tab", {}).get("content", {}).get("contents", [])
    for item in contents:
        if not isinstance(item, dict):
            continue
        if item.get("type") == "ContinuationItem":
            if not raw_cont_token:
                raw_cont_token = item.get("endpoint", {}).get("payload", {}).get("token")
            continue
        lv = item.get("content", {})
        if not isinstance(lv, dict) or lv.get("content_type") != "VIDEO":
            continue
        video_id = lv.get("content_id")
        if not video_id:
            continue
        title_obj = lv.get("metadata", {}).get("title", {})
        title = title_obj.get("text", "") if isinstance(title_obj, dict) else str(title_obj)
        result.append({"videoId": video_id, "title": title})

    if not result:
        for item in (data.get("videos") or data.get("items") or []):
            if not isinstance(item, dict):
                continue
            video_id = item.get("videoId") or item.get("id")
            if not video_id:
                continue
            title_obj = item.get("title", {})
            title = title_obj.get("text", "") if isinstance(title_obj, dict) else str(title_obj)
            result.append({"videoId": video_id, "title": title})

    return result, raw_cont_token


async def fetch_innertube_videos(channel_id: str, tab: str) -> tuple:
    """Fetch first page of videos from innertube API. Returns (videos, raw_cont_token)."""
    tab_map = {"videos": "videos", "shorts": "shorts", "streams": "live", "latest": "videos"}
    innertube_tab = tab_map.get(tab, "videos")
    try:
        client = await get_client()
        resp = await client.get(
            f"{INNERTUBE_BASE}/channel/{channel_id}/{innertube_tab}",
            timeout=httpx.Timeout(30.0),
        )
        resp.raise_for_status()
        return _extract_innertube_videos(resp.json())
    except Exception:
        return [], None


async def fetch_innertube_continuation(raw_token: str) -> tuple:
    """Fetch next page using raw ContinuationItem token. Returns (videos, raw_cont_token)."""
    try:
        client = await get_client()
        resp = await client.get(
            f"{INNERTUBE_BASE}/channel/continue-raw",
            params={"token": raw_token},
            timeout=httpx.Timeout(30.0),
        )
        resp.raise_for_status()
        return _extract_innertube_videos(resp.json())
    except Exception:
        return [], None


def _innertube_to_invidious(innertube_items: list, channel_id: str = "") -> list:
    """Convert innertube video items to Invidious-compatible format."""
    return [
        {
            "videoId": item["videoId"],
            "title": item["title"],
            "author": "",
            "authorId": channel_id,
            "lengthSeconds": 0,
            "viewCount": 0,
            "publishedText": "",
            "authorThumbnails": [],
        }
        for item in innertube_items
    ]


def _apply_enrichment(data, innertube_items: list, channel_id: str):
    """
    Apply innertube enrichment to Invidious channel tab data (no network calls).
    - Full fallback: if Invidious returned no valid items, replace entirely with innertube data.
    - Partial enrichment: match items by title and fill in missing videoIds.
    """
    if not innertube_items:
        return data

    is_list = isinstance(data, list)
    items = data if is_list else data.get("videos", [])

    valid_items = [v for v in items if not v.get("errorMessage")]
    items_needing_id = [v for v in valid_items if not v.get("videoId") and v.get("title")]

    if not items_needing_id and valid_items:
        return data

    if not valid_items:
        fallback = _innertube_to_invidious(innertube_items, channel_id)
        return fallback if is_list else {"videos": fallback, "continuation": None}

    title_map: dict = {}
    for iv in innertube_items:
        t = iv.get("title", "").strip()
        vid = iv.get("videoId")
        if t and vid:
            title_map[t] = vid
            for length in (80, 60, 40, 20):
                if len(t) >= length:
                    title_map[t[:length]] = vid

    for item in items_needing_id:
        title = item.get("title", "").strip()
        vid = title_map.get(title)
        if not vid:
            for length in (80, 60, 40, 20):
                vid = title_map.get(title[:length])
                if vid:
                    break
        if not vid:
            for k, v in title_map.items():
                min_len = min(len(k), len(title), 25)
                if min_len >= 15 and k[:min_len] == title[:min_len]:
                    vid = v
                    break
        if vid:
            item["videoId"] = vid

    return data


# ── Proxy parallel ────────────────────────────────────────────────────────────

def _proxy_cache_get(key: str) -> dict | None:
    entry = _proxy_resp_cache.get(key)
    if not entry:
        return None
    if time.time() - entry["time"] > entry["ttl"]:
        # 期限切れでも即消さない。全インスタンス失敗時の
        # stale-if-error（古い結果でもエラーよりまし）用に残す。
        # 件数上限は _proxy_cache_set の追い出しで担保する。
        return None
    return entry["data"]


def _proxy_stale_max_age(entry: dict) -> float:
    """stale-if-error で返してよい上限年齢（秒）。

    通常TTLの10倍まで（下限10分・上限1時間）。ストリームURLは
    署名期限が約6時間あるため、video（TTL180秒）でも30分前の
    結果なら再生できる可能性が高い。無制限に古い結果は返さない。"""
    return min(3600.0, max(float(entry.get("ttl") or 0) * 10, 600.0))


def _proxy_cache_get_stale(key: str) -> dict | None:
    entry = _proxy_resp_cache.get(key)
    if not entry:
        return None
    if time.time() - entry["time"] > _proxy_stale_max_age(entry):
        _proxy_resp_cache.pop(key, None)
        return None
    return entry["data"]


# 全体デッドライン（秒）の既定値。フロントの打ち切りより短くし、
# サーバーが成功してもフロントが既に諦めている、という無駄をなくす。
# 検索はフロント12秒、候補は入力中のため短く、動画は再生レースの
# 50秒枠に収める。呼び出し側は budget 引数でさらに絞れる。
_PROXY_BUDGET_BY_CATEGORY = {
    "search": 10.0,
    "search_suggestions": 5.0,
    "video": 45.0,
}
_PROXY_BUDGET_DEFAULT = 25.0


def _is_valid_proxy_data(data) -> bool:
    """Return True only when the response contains usable content (not an error body)."""
    if data is None:
        return False
    if isinstance(data, dict):
        if data.get("error"):
            return False
        if not data:
            return False
    if isinstance(data, list) and len(data) == 0:
        return False
    return True


def _proxy_cache_set(key: str, result: dict, ttl: int) -> None:
    data = result.get("data") if isinstance(result, dict) else result
    if not _is_valid_proxy_data(data):
        return
    if len(_proxy_resp_cache) >= _PROXY_RESP_MAX_SIZE:
        now = time.time()
        # stale-if-error の窓を過ぎたものだけ先に捨てる（期限切れ直後の
        # エントリは全滅時の予備として残す）。
        stale = [k for k, v in _proxy_resp_cache.items()
                 if now - v["time"] > _proxy_stale_max_age(v)]
        for k in stale:
            _proxy_resp_cache.pop(k, None)
        if len(_proxy_resp_cache) >= _PROXY_RESP_MAX_SIZE:
            oldest = min(_proxy_resp_cache, key=lambda k: _proxy_resp_cache[k]["time"])
            _proxy_resp_cache.pop(oldest, None)
    _proxy_resp_cache[key] = {"data": result, "time": time.time(), "ttl": ttl}


async def proxy_parallel(
    category: str,
    invidious_path: str,
    exclude_list: list = None,
    prefer_valid_videos: bool = False,
    prefer_valid_stream: bool = False,
    override_instances: list = None,
    no_cache: bool = False,
    budget: float | None = None,
) -> dict:
    """Invidious インスタンスを優先順に直列フェイルオーバーで試す。

    budget は全体デッドライン（秒）。未指定時はカテゴリ別の既定値
    （検索10秒・候補5秒・動画45秒・他25秒）を使う。予算を使い切ったら
    保持済みフォールバック（prefer_valid_* の有効でない成功応答）→
    stale キャッシュの順で返し、どちらも無ければ例外にする。
    レジストリ取得・inflight 合流待ちも予算に含める。"""
    cache_key = f"{category}:{invidious_path}"
    # v2.13: override（proxy_stream）/exclude 時もキャッシュ・inflight
    # 合流・stale-if-error を有効にする。条件が違う結果を混ぜないよう、
    # キーに override/exclude 一覧の指紋を含める（従来は無条件で
    # キャッシュ対象外だったため、同じ動画の再生要求が毎回全インスタ
    # ンス走査になっていた）。
    if override_instances is not None or exclude_list:
        import hashlib
        fp_src = "\n".join(sorted(override_instances or [])) + "|" + "\n".join(sorted(exclude_list or []))
        cache_key += "|fp:" + hashlib.sha1(fp_src.encode()).hexdigest()[:12]
    ttl = _proxy_resp_ttl.get(category, _PROXY_RESP_DEFAULT_TTL)
    if budget is None:
        budget = _PROXY_BUDGET_BY_CATEGORY.get(category, _PROXY_BUDGET_DEFAULT)
    deadline = time.monotonic() + max(0.1, float(budget))

    def remaining() -> float:
        return deadline - time.monotonic()

    cacheable = not no_cache
    if cacheable:
        cached = _proxy_cache_get(cache_key)
        if cached is not None:
            return cached

        if cache_key in _proxy_inflight:
            fut = _proxy_inflight[cache_key]
            try:
                # 合流待ちも自分の予算まで。所有者は自分の予算で
                # 必ず終わるため、ここで打ち切っても二重取得はしない
                # （stale があればそちらを返す）。
                return await asyncio.wait_for(
                    asyncio.shield(fut), timeout=max(0.1, remaining()))
            except asyncio.TimeoutError:
                stale = _proxy_cache_get_stale(cache_key)
                if stale is not None:
                    return stale
                raise Exception(
                    f'proxy budget exceeded waiting for inflight "{category}"')
            except Exception:
                pass

    loop = asyncio.get_event_loop()
    fut: asyncio.Future = loop.create_future()
    if cacheable:
        _proxy_inflight[cache_key] = fut

    try:
        if override_instances is not None:
            instances = override_instances
        else:
            # レジストリ取得（最大10秒）も予算内で切る。切れたら
            # 動作確認済みフォールバック一覧だけで試行を続ける。
            try:
                instances = await asyncio.wait_for(
                    get_instances(category), timeout=max(0.1, remaining()))
            except Exception:
                instances = _instances_for_category(list(FALLBACK_INSTANCES), category)
        if exclude_list:
            instances = [b for b in instances if not any(ex in b or b in ex for ex in exclude_list)]
        if not instances:
            stale = _proxy_cache_get_stale(cache_key) if cacheable else None
            if stale is not None:
                if not fut.done():
                    fut.set_result(stale)
                return stale
            raise Exception(f'No working instances for category "{category}" after exclusions')

        # v2.23 再生開始の高速化＋安定化: video カテゴリ（再生・動画情報）
        # だけ、直列フェイルオーバーをヘッジ付きに変える。先頭が
        # 1.2秒返らなければ次を開始し、darkness のような後段の
        # 確実なインスタンスまで最悪でも約2.4秒で到達する（従来は
        # 先頭の無応答8秒＋次々と直列で、darkness まで十数秒級）。
        # 最初に「有効な応答」を返したものを採用し、負けは即中断する
        # （JSONのみ・Render帯域への影響は小さい）。中断した負けは
        # 成否不明のため健全性に記録しない。完了した失敗だけ記録する。
        # video 以外（検索等）は従来通り直列（ヘッジ無効）で上流負荷を増やさない。
        errors = []
        winner = None
        fallback = None
        ordered = _order_instances_by_health(instances)
        hedge = 1.2 if category == "video" else None
        pending = {}  # task -> (base, t0)
        budget_exceeded = False
        next_idx = 0
        last_start = None

        def _start_next():
            nonlocal next_idx, last_start
            if next_idx >= len(ordered) or remaining() <= 0:
                return False
            base = ordered[next_idx]
            next_idx += 1
            last_start = time.monotonic()
            cap = remaining() if hedge is None else min(remaining(), 10.0)
            task = asyncio.ensure_future(asyncio.wait_for(
                _try_instance(base, invidious_path), timeout=max(0.1, cap)))
            pending[task] = (base, last_start)
            return True

        try:
            _start_next()
            while pending and winner is None:
                if remaining() <= 0:
                    budget_exceeded = True
                    errors.append("budget_exceeded")
                    break
                wait_timeout = remaining()
                if hedge is not None and next_idx < len(ordered):
                    wait_timeout = min(wait_timeout,
                                       max(0.0, hedge - (time.monotonic() - last_start)))
                done, _ = await asyncio.wait(
                    set(pending), timeout=max(0.0, wait_timeout),
                    return_when=asyncio.FIRST_COMPLETED)
                if not done:
                    # ヘッジ間隔経過（または予算切れ）。次を開始する。
                    if remaining() <= 0:
                        budget_exceeded = True
                        errors.append("budget_exceeded")
                        break
                    if not _start_next():
                        # 開始できる候補が無いのに pending も無い状態は
                        # while 条件で抜けるため、ここは予算切れ扱い。
                        if not pending:
                            break
                    continue
                for task in done:
                    base, _t0 = pending.pop(task)
                    try:
                        result = task.result()
                    except asyncio.TimeoutError:
                        _instance_record_failure(
                            base, latency_ms=(time.monotonic() - _t0) * 1000)
                        errors.append(f"{base}:timeout")
                        continue
                    except asyncio.CancelledError:
                        continue
                    except Exception as exc:
                        _instance_record_failure(
                            base, latency_ms=(time.monotonic() - _t0) * 1000)
                        errors.append(f"{base}:{str(exc) or type(exc).__name__}")
                        continue
                    data = result.get("data") if isinstance(result, dict) else None
                    if isinstance(data, dict) and data.get("error"):
                        _instance_record_failure(
                            base, latency_ms=(time.monotonic() - _t0) * 1000)
                        errors.append(f"{base}:error_body")
                        continue
                    _instance_record_success(
                        base, latency_ms=(time.monotonic() - _t0) * 1000)
                    if prefer_valid_videos:
                        if _has_valid_videos(result["data"]):
                            winner = result
                        elif fallback is None:
                            fallback = result
                    elif prefer_valid_stream:
                        if _has_valid_stream(result["data"]):
                            winner = result
                        elif fallback is None:
                            fallback = result
                    else:
                        winner = result
                    if winner is not None:
                        break
                # 失敗で空きが出たらヘッジを待たず次を即開始する。
                while (winner is None and next_idx < len(ordered)
                       and (hedge is None or len(pending) == 0
                            or time.monotonic() - last_start >= hedge)):
                    if not _start_next():
                        break
                    if hedge is not None:
                        break
        except asyncio.CancelledError:
            for task in pending:
                task.cancel()
            raise
        finally:
            if budget_exceeded:
                # 予算で切った試行は応答が間に合わなかった事実として
                # 健全性に記録し、次回は後回しにする（従来挙動）。
                # 勝者決定で中断した負けはここでは記録しない。
                for _task, (_base, _t0) in list(pending.items()):
                    _instance_record_failure(
                        _base, latency_ms=(time.monotonic() - _t0) * 1000)
            for task in list(pending):
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            pending.clear()

        best = winner or fallback
        if best is None:
            # 全滅・予算切れでも、少し古い結果があればエラーよりまし
            # （stale-if-error）。exclude/override 時はキーの指紋で条件が
            # 分かれているため、同じ条件の stale だけが返る。
            stale = _proxy_cache_get_stale(cache_key) if cacheable else None
            if stale is not None:
                if not fut.done():
                    fut.set_result(stale)
                return stale
            category_cache.pop(category, None)
            raise Exception("All instances failed: " + ", ".join(errors))

        if cacheable:
            _proxy_cache_set(cache_key, best, ttl)

        if not fut.done():
            fut.set_result(best)
        return best

    except BaseException as exc:
        if not fut.done():
            fut.set_exception(exc)
            # 「Future exception was never retrieved」警告を防ぐため、
            # セットした例外を即座に取得済みとしてマークする
            try:
                fut.exception()
            except BaseException:
                pass
        raise
    finally:
        # 自分が登録した future のときだけ消す。キャッシュ対象外の
        # 呼び出し（exclude_list 等）が同じキーの並行取得の登録を
        # 消してしまうと、重複取得防止が効かなくなる。
        if _proxy_inflight.get(cache_key) is fut:
            _proxy_inflight.pop(cache_key, None)


# ── Path mapping ──────────────────────────────────────────────────────────────

def map_path(app_path: str) -> tuple:
    """Map an app API path to (category, invidious_path)."""

    m = re.match(r"^/api/trending/(music|gaming|news|movies)([?].*)?$", app_path, re.IGNORECASE)
    if m:
        type_name = m.group(1).lower()
        qs_part = m.group(2) or ""
        type_map = {"music": "Music", "gaming": "Gaming", "news": "News", "movies": "Movies"}
        if qs_part:
            invidious_path = f"/api/v1/trending{qs_part}&type={type_map[type_name]}"
        else:
            invidious_path = f"/api/v1/trending?type={type_map[type_name]}"
        return f"trending_{type_name}", invidious_path

    m = re.match(r"^/api/stream/([^?]+)(.*)", app_path)
    if m:
        return "video", f"/api/v1/videos/{m.group(1)}{m.group(2)}"

    if app_path.startswith("/api/search/suggestions"):
        return "search_suggestions", "/api/v1/search/suggestions" + app_path[len("/api/search/suggestions"):]

    m = re.match(r"^/api/channels/([^/?]+)/(videos|shorts|streams|latest|playlists|comments|search)(.*)", app_path)
    if m:
        sub = m.group(2)
        return f"channel_{sub}", f"/api/v1/channels/{m.group(1)}/{sub}{m.group(3)}"

    prefix_map = [
        ("/api/trending",    "trending"),
        ("/api/search",      "search"),
        ("/api/channels",    "channel"),
        ("/api/videos",      "video"),
        ("/api/playlists",   "playlist"),
        ("/api/mixes",       "mix"),
        ("/api/hashtag",     "hashtag"),
        ("/api/comments",    "comments"),
        ("/api/transcripts", "transcripts"),
        ("/api/captions",    "captions"),
        ("/api/annotations", "annotations"),
        ("/api/clip",        "clip"),
        ("/api/resolveurl",  "resolveurl"),
        ("/api/popular",     "popular"),
        ("/api/stats",       "stats"),
    ]
    for prefix, category in prefix_map:
        if app_path.startswith(prefix):
            return category, "/api/v1" + app_path[4:]

    return "video", "/api/v1" + app_path[4:]


CHANNEL_VIDEO_CATEGORIES = {"channel_videos", "channel_shorts", "channel_streams", "channel_latest"}
_CH_TAB_RE = re.compile(r"^/api/channels/([^/?]+)/(videos|shorts|streams|latest)")
