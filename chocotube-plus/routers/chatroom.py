"""内蔵チャットルーム（/chat/room）。

- 画面：/chat/room
- API ：/api/chatroom/messages（GET 取得・POST 投稿）、/api/chatroom/export（書き出し）
- メッセージはサーバーのメモリにだけ保存する（routers/chatroom_store.py）。
  サーバーを再起動すると消える。再起動しない限りは残る。
- ログインが必要（AuthMiddleware の対象）。公開パスには入れていない。
- 受信は「ロングポーリング」。新着があれば即座に返し、無ければ最大 20 秒待つ。
"""

import json
import pathlib
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse, Response

from routers.chatroom_store import ChatError, ChatRoomStore

router = APIRouter()
store = ChatRoomStore()

_PAGE_PATH = pathlib.Path(__file__).resolve().parent.parent / "templates" / "chat-room.html"
_LONG_POLL_SECONDS = 20.0
_JST = timezone(timedelta(hours=9))
_NO_STORE = {"Cache-Control": "no-store"}


def _client_key(request: Request) -> str:
    """連投制限のためだけに使う。メッセージには保存しない。"""
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded and forwarded.split(",")[0].strip():
        return forwarded.split(",")[0].strip()
    return (request.client.host if request.client else None) or "unknown"


def _int_param(request: Request, name: str, default: int = 0) -> int:
    try:
        return max(0, int(request.query_params.get(name, default)))
    except (TypeError, ValueError):
        return default


@router.get("/chat/room")
async def chat_room_page():
    return FileResponse(_PAGE_PATH, headers=_NO_STORE)


@router.get("/api/chatroom/messages")
async def chat_room_messages(request: Request):
    after = _int_param(request, "after")
    boot = request.query_params.get("boot", "")
    # クライアントが知っている boot_id と違う＝サーバーが再起動して履歴が消えた。
    # 古い after は無効なので最初から返し、reset を立てて知らせる。
    reset = bool(boot) and boot != store.boot_id
    if reset:
        after = 0
    wait = _int_param(request, "wait")
    timeout = min(wait, _LONG_POLL_SECONDS) if not reset else 0
    messages = await store.wait_since(after, timeout)
    return JSONResponse(
        {"boot": store.boot_id, "reset": reset, "last": store.last_id, "messages": messages},
        headers=_NO_STORE,
    )


@router.post("/api/chatroom/messages")
async def chat_room_post(request: Request):
    # 本文1000字＋名前20字の JSON としては十分な上限。巨大な
    # リクエストでメモリを圧迫されないようにする。
    try:
        if int(request.headers.get("content-length") or 0) > 16384:
            return JSONResponse(
                {"ok": False, "error": "リクエストが大きすぎます"},
                status_code=413, headers=_NO_STORE)
    except ValueError:
        pass
    # Content-Length 無し（chunked 等）でも上限を効かせる。
    try:
        raw_body = await request.body()
    except Exception:
        raw_body = b""
    if len(raw_body) > 16384:
        return JSONResponse(
            {"ok": False, "error": "リクエストが大きすぎます"},
            status_code=413, headers=_NO_STORE)
    try:
        data = json.loads(raw_body) if raw_body else None
    except Exception:
        return JSONResponse({"ok": False, "error": "リクエストが無効です"}, status_code=400)
    if not isinstance(data, dict):
        return JSONResponse({"ok": False, "error": "リクエストが無効です"}, status_code=400)
    try:
        msg = await store.add(data.get("name"), data.get("text"), rate_key=_client_key(request))
    except ChatError as e:
        return JSONResponse({"ok": False, "error": e.message}, status_code=e.status, headers=_NO_STORE)
    return JSONResponse({"ok": True, "boot": store.boot_id, "message": msg}, headers=_NO_STORE)


def _fmt_time(ts_ms: int) -> str:
    return datetime.fromtimestamp(ts_ms / 1000, _JST).strftime("%Y-%m-%d %H:%M:%S")


def _export_text(messages: list[dict], exported_at: datetime) -> str:
    started = datetime.fromtimestamp(store.started_at, _JST).strftime("%Y-%m-%d %H:%M:%S")
    lines = [
        "abehiroshi-cheap チャット書き出し",
        f"書き出し日時: {exported_at.strftime('%Y-%m-%d %H:%M:%S')} (JST)",
        f"サーバー起動: {started} (JST) ※これ以前の内容は残っていません",
        f"件数: {len(messages)}",
        "=" * 40,
        "",
    ]
    for m in messages:
        body = m["text"].split("\n")
        lines.append(f"[{_fmt_time(m['ts'])}] {m['name']}: {body[0]}")
        # 2 行目以降はインデントして、1 通の続きだと分かるようにする。
        lines.extend("    " + part for part in body[1:])
    return "\n".join(lines) + "\n"


@router.get("/api/chatroom/export")
async def chat_room_export(request: Request):
    fmt = request.query_params.get("format", "txt")
    messages = store.snapshot()
    now = datetime.now(_JST)
    stamp = now.strftime("%Y%m%d-%H%M%S")
    if fmt == "json":
        payload = {
            "exportedAt": now.isoformat(),
            "serverStartedAt": datetime.fromtimestamp(store.started_at, _JST).isoformat(),
            "count": len(messages),
            "messages": [{**m, "time": _fmt_time(m["ts"])} for m in messages],
        }
        body = json.dumps(payload, ensure_ascii=False, indent=2)
        media_type, ext = "application/json; charset=utf-8", "json"
    elif fmt == "txt":
        body = _export_text(messages, now)
        media_type, ext = "text/plain; charset=utf-8", "txt"
    else:
        return JSONResponse({"ok": False, "error": "format は txt か json です"}, status_code=400)
    return Response(
        content=body,
        media_type=media_type,
        headers={
            "Content-Disposition": f'attachment; filename="chat-export-{stamp}.{ext}"',
            **_NO_STORE,
        },
    )
