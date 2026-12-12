"""内蔵チャットルームの保存先（プロセス内メモリだけ）。

- メッセージはこのプロセスのメモリにだけ置く。ディスクにもデータベースにも
  書かない。サーバーを再起動すると（boot_id も変わって）すべて消える。
  再起動しない限りは残る。
- 保存する件数の上限（古いものから消える）、1通の長さ、名前の長さを決めてある。
- 投稿者の IP は保存しない。連投制限のために一時的に数えるだけ。
- FastAPI には依存しない（単体でテストできるようにするため）。
"""

import asyncio
import re
import secrets
import time
from collections import deque

MAX_MESSAGES = 2000       # 保持する最大件数。超えたら古いものから消える
MAX_TEXT_LENGTH = 1000    # 1通の最大文字数
MAX_NAME_LENGTH = 20      # 名前の最大文字数
DEFAULT_NAME = "名無し"

INITIAL_BATCH = 200       # 初回（after=0）に返す件数
POLL_BATCH = 500          # 2回目以降に1度に返す最大件数
MAX_WAITERS = 200         # 同時に待機できるロングポーリング接続の数

RATE_WINDOW_SECONDS = 10.0
RATE_MAX_POSTS = 5        # 10 秒間に 5 通まで

# 改行とタブ以外の制御文字を取り除く。
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
# 名前には改行も入れない。
_NAME_CHARS = re.compile(r"[\x00-\x1f\x7f]")


class ChatError(Exception):
    """投稿を受け付けられないときの理由（そのまま利用者に見せてよい文）。"""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def clean_name(raw) -> str:
    name = _NAME_CHARS.sub("", raw if isinstance(raw, str) else "").strip()
    name = name[:MAX_NAME_LENGTH].strip()
    return name or DEFAULT_NAME


def clean_text(raw) -> str:
    text = raw if isinstance(raw, str) else ""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = _CONTROL_CHARS.sub("", text).strip()
    return text


class ChatRoomStore:
    def __init__(self, max_messages: int = MAX_MESSAGES):
        # 起動ごとに変わる ID。クライアントは「サーバーが再起動して履歴が消えた」
        # ことをこれで知る。
        self.boot_id = secrets.token_hex(6)
        self.started_at = time.time()
        self._messages: deque = deque(maxlen=max_messages)
        self._next_id = 1
        self._cond = asyncio.Condition()
        self._waiters = 0
        self._posts: dict[str, deque] = {}

    # ── 読み取り ─────────────────────────────────────────────────────────
    @property
    def last_id(self) -> int:
        return self._next_id - 1

    def count(self) -> int:
        return len(self._messages)

    def snapshot(self) -> list[dict]:
        """書き出し用：保持している全メッセージ（古い順）。"""
        return list(self._messages)

    def _since(self, after: int) -> list[dict]:
        if after <= 0:
            return list(self._messages)[-INITIAL_BATCH:]
        # 新しいものは末尾にあるので、後ろから見て止める。
        newer = []
        for msg in reversed(self._messages):
            if msg["id"] <= after:
                break
            newer.append(msg)
        newer.reverse()
        return newer[:POLL_BATCH]

    async def wait_since(self, after: int, timeout: float) -> list[dict]:
        """after より新しいメッセージを返す。無ければ最大 timeout 秒待つ。"""
        deadline = asyncio.get_running_loop().time() + timeout
        async with self._cond:
            while True:
                msgs = self._since(after)
                if msgs or timeout <= 0:
                    return msgs
                remaining = deadline - asyncio.get_running_loop().time()
                if remaining <= 0:
                    return []
                if self._waiters >= MAX_WAITERS:
                    return []
                self._waiters += 1
                try:
                    await asyncio.wait_for(self._cond.wait(), remaining)
                except asyncio.TimeoutError:
                    return []
                finally:
                    self._waiters -= 1
                # 起こされても自分の after より新しい分が無いことがある
                # （after が先行している等）。そのまま空で返すと
                # クライアントが即座に再ポーリングして空回りするので、
                # 期限まで待機を続ける。

    # ── 書き込み ─────────────────────────────────────────────────────────
    def _check_rate(self, key: str, now: float) -> None:
        window = self._posts.get(key)
        if window is None:
            if len(self._posts) > 5000:
                # 古い記録をまとめて掃除する（メモリが際限なく増えないように）。
                for k in [k for k, w in self._posts.items() if not w or now - w[-1] > RATE_WINDOW_SECONDS]:
                    del self._posts[k]
            window = self._posts[key] = deque()
        while window and now - window[0] > RATE_WINDOW_SECONDS:
            window.popleft()
        if len(window) >= RATE_MAX_POSTS:
            raise ChatError("投稿が早すぎます。少し待ってからもう一度送ってください。", 429)
        window.append(now)

    async def add(self, name, text, rate_key: str = "") -> dict:
        text = clean_text(text)
        if not text:
            raise ChatError("メッセージが空です。")
        if len(text) > MAX_TEXT_LENGTH:
            raise ChatError(f"メッセージは {MAX_TEXT_LENGTH} 文字までです。")
        name = clean_name(name)
        async with self._cond:
            if rate_key:
                self._check_rate(rate_key, time.monotonic())
            msg = {"id": self._next_id, "name": name, "text": text, "ts": int(time.time() * 1000)}
            self._next_id += 1
            self._messages.append(msg)
            self._cond.notify_all()
        return msg
