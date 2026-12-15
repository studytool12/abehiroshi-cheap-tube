"""動画配信サイトのブロックリスト（v2.32）。

Webプロキシ（高機能ブラウザ）と簡易ブラウジングで、動画配信サイト
への接続を止める。画像配信サイト・画像CDN（ytimg.com、twimg.com等）
は対象にしない。

既定リストは proxy-service/blocklist.py と同一に保つこと
（test/test_webproxy_v232.py が一致を検証する）。owner が本体サイト
の設定画面で変更した場合は site_config の
web_proxy_blocked_domains が正になり、未設定（null）の間は既定が有効。
"""

from __future__ import annotations

import re

MAX_BLOCKED_DOMAINS = 200

DEFAULT_BLOCKED_DOMAINS = (
    # 動画配信
    "youtube.com", "youtu.be", "youtube-nocookie.com", "googlevideo.com",
    "twitch.tv", "nicovideo.jp", "abema.tv", "netflix.com",
    "hulu.jp", "hulu.com", "disneyplus.com", "primevideo.com",
    "bilibili.com", "vimeo.com", "dailymotion.com", "tiktok.com",
    "video.dmm.co.jp",
    # 大人向け動画
    "pornhub.com", "xvideos.com", "xnxx.com", "xhamster.com",
    "redtube.com", "youporn.com", "spankbang.com", "eporner.com",
    "youjizz.com", "tube8.com", "beeg.com", "stripchat.com",
    "chaturbate.com",
)

_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")


def normalize_domain(raw) -> str | None:
    """入力をドメインへ正規化する。不正なら None。

    スキーム・パス・ポート・ワイルドカード（*.）は取り除く。
    空白やドット無し（TLDだけ等）は拒否する。"""
    if not isinstance(raw, str):
        return None
    text = raw.strip().lower()
    if not text or any(ch.isspace() for ch in text):
        return None
    if "://" in text:
        text = text.split("://", 1)[1]
    text = text.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    if "@" in text:
        text = text.rsplit("@", 1)[1]
    if text.startswith("*."):
        text = text[2:]
    text = text.strip(".")
    if ":" in text:
        host, _, port = text.rpartition(":")
        if not port.isdigit():
            return None
        text = host
    if not text or len(text) > 253 or "." not in text:
        return None
    try:
        text = text.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        return None
    labels = text.split(".")
    if len(labels) < 2 or any(not _LABEL_RE.match(label) for label in labels):
        return None
    if labels[-1].isdigit():
        return None  # IPアドレスはドメインとして扱わない
    return text


def clean_blocklist(value) -> tuple[list | None, str | None]:
    """owner保存値を検証する。(リスト, エラー文) を返す。

    value が None なら「既定に戻す」として (None, None)。
    文字列なら改行・カンマ区切りとして読む。"""
    if value is None:
        return None, None
    if isinstance(value, str):
        items = re.split(r"[\n,]+", value)
    elif isinstance(value, list):
        items = value
    else:
        return None, "ブロックリストの形式が正しくありません"
    out: list[str] = []
    seen: set[str] = set()
    for item in items:
        if isinstance(item, str) and not item.strip():
            continue
        domain = normalize_domain(item)
        if domain is None:
            return None, f"ドメインの形式が正しくありません: {str(item)[:60]}"
        if domain not in seen:
            seen.add(domain)
            out.append(domain)
    if len(out) > MAX_BLOCKED_DOMAINS:
        return None, f"ブロック対象は{MAX_BLOCKED_DOMAINS}件までです"
    return out, None


def effective_domains(settings: dict | None) -> list:
    """site_config から有効リストを決める。未設定なら既定。"""
    raw = (settings or {}).get("web_proxy_blocked_domains")
    if isinstance(raw, list):
        cleaned, error = clean_blocklist(raw)
        if error is None and cleaned is not None:
            return cleaned
    return list(DEFAULT_BLOCKED_DOMAINS)


def is_blocked_host(host: str, domains) -> bool:
    """ホストが対象ドメインと一致、またはそのサブドメインなら True。

    notyoutube.com や youtube.com.evil.example は対象外。"""
    text = (host or "").strip().lower().rstrip(".")
    if not text:
        return False
    try:
        text = text.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        return False
    for domain in domains or ():
        if text == domain or text.endswith("." + domain):
            return True
    return False
