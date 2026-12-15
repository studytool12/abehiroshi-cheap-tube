"""補助API取得をWebプロキシ別サービスへ分散する（v2.32）。

SponsorBlock / Return YouTube Dislike / DeArrow / 検索サジェストの
上流取得＋キャッシュを、別Renderアカウントの proxy-service 側
（/internal/aux/...、共有シークレット必須）へ移す。本体側は短い
タイムアウトで先に当て、失敗・遅延・未設定時は従来のローカル取得へ
自動フォールバックする（fail-open。再生・検索を止めない）。

WEB_PROXY_SERVICE_URL / WEB_PROXY_TOKEN_SECRET 未設定時は None を
返し、従来挙動と完全に同一になる。
"""

from __future__ import annotations

import os
from urllib.parse import urlsplit

import httpx

import core

# 本体→別サービスの待ち上限。別サービス側のキャッシュヒットは一瞬で
# 返り、上流取得が要る場合も数秒以内。ここで長く待つとフォールバック
# 開始が遅れて体感が悪化するため、短く切る。
_AUX_TIMEOUT = httpx.Timeout(connect=1.5, read=3.0, write=1.5, pool=1.5)
_SUGGEST_TIMEOUT = httpx.Timeout(connect=1.0, read=1.8, write=1.0, pool=1.0)


def _service_url() -> str | None:
    raw = (os.environ.get("WEB_PROXY_SERVICE_URL") or "").strip().rstrip("/")
    if not raw:
        return None
    try:
        parts = urlsplit(raw)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.username or parts.password or parts.query or parts.fragment:
        return None
    return raw


def _secret() -> str:
    return (os.environ.get("WEB_PROXY_TOKEN_SECRET") or "").strip()


def configured() -> bool:
    return _service_url() is not None and bool(_secret())


async def fetch_aux(path: str, params: dict | None = None,
                    suggest: bool = False) -> dict | None:
    """別サービスの内部補助APIを叩く。成功時のみ dict、他は None。

    path は許可リスト側（proxy-service/aux_api.py）の固定パスだけを
    渡すこと。任意URLはここでも受け付けない。
    """
    base = _service_url()
    secret = _secret()
    if base is None or not secret or not path.startswith("/internal/aux/"):
        return None
    try:
        client = await core.get_client()
        resp = await client.get(
            f"{base}{path}",
            params=params or {},
            headers={"X-Internal-Secret": secret},
            timeout=_SUGGEST_TIMEOUT if suggest else _AUX_TIMEOUT,
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        return data if isinstance(data, dict) else None
    except Exception:
        return None
