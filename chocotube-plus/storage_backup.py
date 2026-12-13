"""KV（ABE_CONFIG）重要データの NAS バックアップ（v1.62、休眠設計）。

STORAGE_DIR と STORAGE_BACKUP_SECRET の両方が設定された環境（将来の
Orange Pi）でのみ定期実行される。どちらか欠ければ何もしないため、
Render 上の従来挙動には一切影響しない。

取得経路は Worker の POST /api/owner/backup/export。認証は共有シークレット
（X-Backup-Secret ヘッダー）か owner トークンのどちらか。バックアップには
合言葉ハッシュ等の機微データが含まれるため、保存先は Web から到達できない
STORAGE_DIR 配下 backups/ に private 権限で書き、値はログに出さない。
"""

import asyncio
import json
import logging
import os
from datetime import datetime, timezone

import httpx

import core
from nas_storage import get_storage
from routers.vip import WORKER_BASE_URL

logger = logging.getLogger(__name__)

# Worker 側でも上限を設けているが、受け取る側でも暴走を止める。
_MAX_BACKUP_BYTES = 32 * 1024 * 1024
_INITIAL_DELAY_SECONDS = 300
_RETRY_DELAY_SECONDS = 3600


def backup_secret_configured() -> bool:
    return bool(os.environ.get("STORAGE_BACKUP_SECRET", "").strip())


async def run_backup(storage=None, owner_token: str | None = None) -> dict:
    """Worker から重要データを1回取得して保存層へ書き出す。

    失敗しても例外を投げず {ok: False, error: ...} を返す（呼び出し側の
    定期ループや owner API を落とさない）。秘密値・取得内容はログに出さない。
    """
    storage = storage if storage is not None else get_storage()
    if not storage.enabled:
        return {"ok": False, "error": "storage_disabled"}

    secret = os.environ.get("STORAGE_BACKUP_SECRET", "").strip()
    headers = {}
    if secret:
        headers["X-Backup-Secret"] = secret
    elif owner_token:
        headers["Authorization"] = f"Bearer {owner_token}"
    else:
        return {"ok": False, "error": "backup_secret_not_configured"}

    try:
        client = await core.get_client()
        resp = await client.post(
            f"{WORKER_BASE_URL}/api/owner/backup/export",
            headers=headers,
            timeout=httpx.Timeout(30.0),
        )
    except Exception:
        logger.warning("KVバックアップ: Worker への接続に失敗")
        return {"ok": False, "error": "worker_unreachable"}

    if resp.status_code != 200:
        logger.warning("KVバックアップ: Worker が %s を返した", resp.status_code)
        return {"ok": False, "error": f"worker_status_{resp.status_code}"}
    if len(resp.content) > _MAX_BACKUP_BYTES:
        logger.warning("KVバックアップ: 応答が大きすぎるため中止")
        return {"ok": False, "error": "backup_too_large"}

    try:
        data = resp.json()
    except Exception:
        return {"ok": False, "error": "worker_invalid_json"}
    entries = data.get("entries") if isinstance(data, dict) else None
    if not isinstance(entries, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in entries.items()
    ):
        return {"ok": False, "error": "worker_invalid_payload"}

    payload = {
        "format": "abehiroshi-kv-backup/v1",
        "exported_at": data.get("exported_at")
        or datetime.now(timezone.utc).isoformat(),
        "count": len(entries),
        "truncated": bool(data.get("truncated")),
        "entries": entries,
    }
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    rel = f"backups/kv-{stamp}.json"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    written = await asyncio.to_thread(storage.write_bytes, rel, body, True)
    if not written:
        logger.warning("KVバックアップ: 保存先へ書き込めなかった")
        return {"ok": False, "error": "storage_write_failed"}

    pruned = await asyncio.to_thread(storage.prune_backups)
    logger.info(
        "KVバックアップ完了: %s（%d件、古い世代 %d件を削除）",
        rel,
        len(entries),
        pruned,
    )
    return {
        "ok": True,
        "file": rel,
        "count": len(entries),
        "truncated": payload["truncated"],
        "pruned": pruned,
    }


async def periodic_backup_loop() -> None:
    """保存有効＋シークレット設定時のみ main の lifespan から起動される。"""
    await asyncio.sleep(_INITIAL_DELAY_SECONDS)
    while True:
        storage = get_storage()
        result = await run_backup(storage)
        if result.get("ok"):
            delay = max(1, storage.config.backup_interval_hours) * 3600
        else:
            delay = _RETRY_DELAY_SECONDS
        await asyncio.sleep(delay)
