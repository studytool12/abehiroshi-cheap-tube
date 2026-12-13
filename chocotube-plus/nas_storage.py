"""NAS 保存層（任意機能）。

環境変数 ``STORAGE_DIR`` が未設定／空なら無効で、全メソッドが安全に
フォールバックする（None / False / 空リスト / zeros）。有効な場合も、
NAS が未マウント・読み取り専用・SMB の権限差異などで失敗しうるため、
``safe_path`` の不正入力（パストラバーサル等）以外では原則として
例外を投げずにフォールバックする。

同期 I/O のみ。非同期の呼び出し側は ``asyncio.to_thread`` で包むこと。
標準ライブラリのみ使用。root のパスは status 等の外部向け出力に含めない。

設計上の注意:
- root 自体は自動作成しない。NAS 未マウント時にローカルへ書き込んで
  しまう事故を防ぐため、root が存在するディレクトリでなければ
  write は False を返す（root 配下のサブディレクトリは作成する）。
- 書き込みは同一ディレクトリ内の一時ファイルへ書いて fsync してから
  ``os.replace`` で原子的に置換する。
"""

from __future__ import annotations

import fnmatch
import os
import re
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path

__all__ = ["NasStorage", "StorageConfig", "StorageError", "get_storage"]


class StorageError(Exception):
    """safe_path の不正入力（絶対パス・..・シンボリックリンク脱出等）。"""


# ── 既定値とクランプ範囲 ──────────────────────────────────────────────
_GIB = 1024 ** 3
_MIB = 1024 ** 2

_DEFAULT_CACHE_MAX_BYTES = 2 * _GIB
_DEFAULT_CACHE_MAX_FILES = 20000
_DEFAULT_UPLOAD_MAX_BYTES = 5 * _MIB
_DEFAULT_UPLOAD_USER_MAX_BYTES = 20 * _MIB
_DEFAULT_BACKUP_GENERATIONS = 14
_DEFAULT_BACKUP_INTERVAL_HOURS = 24

# (下限, 上限)。数値として読めた値はこの範囲にクランプする。
# 下限 0 は「その上限を 0 にする」意図的な設定として許容する。
_RANGES = {
    "cache_max_bytes": (0, 100 * 1024 * _GIB),        # 最大 100TiB
    "cache_max_files": (0, 10_000_000),
    "upload_max_bytes": (0, 10 * _GIB),
    "upload_user_max_bytes": (0, 100 * _GIB),
    "backup_generations": (0, 1000),
    "backup_interval_hours": (0, 24 * 365 * 10),      # 最大 10 年
}

_TRUE_WORDS = {"1", "true", "yes", "on"}
_FALSE_WORDS = {"0", "false", "no", "off"}

_ENV_KEYS = (
    "STORAGE_DIR",
    "STORAGE_CACHE_MAX_BYTES",
    "STORAGE_CACHE_MAX_FILES",
    "STORAGE_UPLOAD_MAX_BYTES",
    "STORAGE_UPLOAD_USER_MAX_BYTES",
    "STORAGE_BACKUP_GENERATIONS",
    "STORAGE_BACKUP_INTERVAL_HOURS",
    "STORAGE_THUMB_SERVE",
    "STORAGE_THUMB_WARM",
)

_DRIVE_RE = re.compile(r"^[A-Za-z]:")


def _parse_int(raw: str | None, default: int, lo: int, hi: int) -> int:
    """整数 env を読む。未設定・空・数値でない場合は既定値、範囲外はクランプ。"""
    if raw is None:
        return default
    text = raw.strip()
    if not text:
        return default
    try:
        # "1.5" や "10MB" のような値は不正として既定値へ。
        # int() は "1_000" を受け付けるのでアンダースコアは明示的に弾く。
        if "_" in text:
            raise ValueError(text)
        value = int(text, 10)
    except (ValueError, TypeError):
        return default
    return max(lo, min(hi, value))


def _parse_bool(raw: str | None, default: bool) -> bool:
    """bool env を読む。1/true/yes/on が真、0/false/no/off が偽、それ以外は既定値。"""
    if raw is None:
        return default
    text = raw.strip().lower()
    if not text:
        return default
    if text in _TRUE_WORDS:
        return True
    if text in _FALSE_WORDS:
        return False
    return default


@dataclass
class StorageConfig:
    """NAS 保存の設定。root が None なら無効。"""

    root: Path | None = None
    cache_max_bytes: int = _DEFAULT_CACHE_MAX_BYTES
    cache_max_files: int = _DEFAULT_CACHE_MAX_FILES
    upload_max_bytes: int = _DEFAULT_UPLOAD_MAX_BYTES
    upload_user_max_bytes: int = _DEFAULT_UPLOAD_USER_MAX_BYTES
    backup_generations: int = _DEFAULT_BACKUP_GENERATIONS
    backup_interval_hours: int = _DEFAULT_BACKUP_INTERVAL_HOURS
    thumb_serve: bool = False
    thumb_warm: bool = True

    @classmethod
    def from_env(cls) -> "StorageConfig":
        env = os.environ
        raw_dir = env.get("STORAGE_DIR")
        root: Path | None = None
        if raw_dir is not None and raw_dir.strip():
            root = Path(raw_dir.strip()).expanduser()
        return cls(
            root=root,
            cache_max_bytes=_parse_int(
                env.get("STORAGE_CACHE_MAX_BYTES"),
                _DEFAULT_CACHE_MAX_BYTES, *_RANGES["cache_max_bytes"]),
            cache_max_files=_parse_int(
                env.get("STORAGE_CACHE_MAX_FILES"),
                _DEFAULT_CACHE_MAX_FILES, *_RANGES["cache_max_files"]),
            upload_max_bytes=_parse_int(
                env.get("STORAGE_UPLOAD_MAX_BYTES"),
                _DEFAULT_UPLOAD_MAX_BYTES, *_RANGES["upload_max_bytes"]),
            upload_user_max_bytes=_parse_int(
                env.get("STORAGE_UPLOAD_USER_MAX_BYTES"),
                _DEFAULT_UPLOAD_USER_MAX_BYTES, *_RANGES["upload_user_max_bytes"]),
            backup_generations=_parse_int(
                env.get("STORAGE_BACKUP_GENERATIONS"),
                _DEFAULT_BACKUP_GENERATIONS, *_RANGES["backup_generations"]),
            backup_interval_hours=_parse_int(
                env.get("STORAGE_BACKUP_INTERVAL_HOURS"),
                _DEFAULT_BACKUP_INTERVAL_HOURS, *_RANGES["backup_interval_hours"]),
            thumb_serve=_parse_bool(env.get("STORAGE_THUMB_SERVE"), False),
            thumb_warm=_parse_bool(env.get("STORAGE_THUMB_WARM"), True),
        )


class NasStorage:
    """STORAGE_DIR 配下への安全な読み書き。同期 I/O。"""

    def __init__(self, config: StorageConfig | None = None):
        self.config = config if config is not None else StorageConfig()

    @classmethod
    def from_env(cls) -> "NasStorage":
        return cls(StorageConfig.from_env())

    @property
    def enabled(self) -> bool:
        return self.config.root is not None

    # ── 状態 ──────────────────────────────────────────────────────────
    def _root_resolved(self) -> Path | None:
        if self.config.root is None:
            return None
        try:
            # root 自体がシンボリックリンクの場合はそれが意図した root。
            return self.config.root.resolve(strict=False)
        except (OSError, RuntimeError):
            return None

    def _available(self) -> bool:
        root = self.config.root
        if root is None:
            return False
        try:
            return (
                root.is_dir()
                and os.access(root, os.R_OK | os.W_OK | os.X_OK)
            )
        except (OSError, RuntimeError):
            return False

    def status(self) -> dict:
        """外部向け状態。root のパスは含めない。例外を投げない。"""
        cfg = self.config
        try:
            available = self._available()
        except Exception:
            available = False
        return {
            "enabled": self.enabled,
            "available": available,
            "thumb_serve": bool(cfg.thumb_serve),
            "thumb_warm": bool(cfg.thumb_warm),
            "upload_max_bytes": cfg.upload_max_bytes,
            "upload_user_max_bytes": cfg.upload_user_max_bytes,
            "backup_generations": cfg.backup_generations,
        }

    # ── パス検証 ──────────────────────────────────────────────────────
    def safe_path(self, rel: str) -> Path:
        """rel を root 配下の絶対パスへ正規化する。不正入力は StorageError。

        拒否するもの: 空・非文字列・NUL・バックスラッシュ・絶対パス・
        Windows ドライブ表記・``.`` / ``..`` / 空のパス要素・
        既存の親（または最終要素）のシンボリックリンク経由で
        root の外へ出るパス。無効時（root 未設定）も StorageError。
        """
        root = self._root_resolved()
        if root is None:
            raise StorageError("storage is disabled")
        if not isinstance(rel, str) or not rel:
            raise StorageError("empty path")
        if "\x00" in rel or "\\" in rel:
            raise StorageError("invalid character in path")
        if rel.startswith("/") or _DRIVE_RE.match(rel):
            raise StorageError("absolute path is not allowed")
        parts = rel.split("/")
        for part in parts:
            if part in ("", ".", ".."):
                raise StorageError("invalid path component")
        candidate = root.joinpath(*parts)
        # 既存要素のシンボリックリンクを解決した先が root 内か確認する。
        # 最終要素が未存在でも、存在する親のリンクは resolve で辿られる。
        try:
            resolved = candidate.resolve(strict=False)
        except (OSError, RuntimeError) as exc:
            raise StorageError("cannot resolve path") from exc
        if resolved != root and not resolved.is_relative_to(root):
            raise StorageError("path escapes storage root")
        return candidate

    def _safe_or_none(self, rel: str) -> Path | None:
        if not self.enabled:
            return None
        try:
            return self.safe_path(rel)
        except StorageError:
            return None

    @staticmethod
    def _normalize_prefix(prefix: str) -> str | None:
        """list_files 等の prefix を正規化する。"" / "." は root 全体。"""
        if not isinstance(prefix, str):
            return None
        text = prefix.strip("/")
        if text in ("", "."):
            return ""
        return text

    # ── 読み書き ──────────────────────────────────────────────────────
    def read_bytes(self, rel: str, max_bytes: int | None = None) -> bytes | None:
        """読み出す。無効・不存在・読めない・max_bytes 超過は None。"""
        path = self._safe_or_none(rel)
        if path is None:
            return None
        if max_bytes is not None and max_bytes < 0:
            return None
        try:
            if not path.is_file():
                return None
            if max_bytes is not None and path.stat().st_size > max_bytes:
                return None
            with open(path, "rb") as fh:
                if max_bytes is None:
                    return fh.read()
                data = fh.read(max_bytes + 1)
            if len(data) > max_bytes:
                return None
            return data
        except (OSError, RuntimeError, ValueError):
            return None

    def write_bytes(self, rel: str, data: bytes, private: bool = False) -> bool:
        """原子的に書く。無効・失敗は False。

        root が存在するディレクトリでなければ書かない（自動作成しない）。
        private=True ならファイル 0o600・親ディレクトリ 0o700 を試みる
        （SMB 等で失敗しても無視する）。
        """
        if not self.enabled:
            return False
        if not isinstance(data, (bytes, bytearray, memoryview)):
            return False
        path = self._safe_or_none(rel)
        if path is None:
            return False
        root = self.config.root
        try:
            if root is None or not root.is_dir():
                return False
        except (OSError, RuntimeError):
            return False

        parent = path.parent
        tmp_path: Path | None = None
        try:
            parent.mkdir(parents=True, exist_ok=True)
            if private:
                try:
                    os.chmod(parent, 0o700)
                except OSError:
                    pass
            fd, tmp_name = tempfile.mkstemp(
                dir=str(parent), prefix=".tmp-", suffix=".tmp")
            tmp_path = Path(tmp_name)
            try:
                with os.fdopen(fd, "wb") as fh:
                    fh.write(bytes(data))
                    fh.flush()
                    os.fsync(fh.fileno())
                    try:
                        os.fchmod(fh.fileno(), 0o600 if private else 0o644)
                    except (OSError, AttributeError):
                        pass
            except BaseException:
                # fdopen 失敗時などに fd が残らないよう念のため閉じる。
                try:
                    os.close(fd)
                except OSError:
                    pass
                raise
            os.replace(tmp_path, path)
            tmp_path = None
            # 置換自体の永続化（可能な範囲で。SMB では失敗しうる）。
            try:
                dir_fd = os.open(str(parent), os.O_RDONLY)
                try:
                    os.fsync(dir_fd)
                finally:
                    os.close(dir_fd)
            except OSError:
                pass
            return True
        except (OSError, RuntimeError, ValueError):
            return False
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink()
                except OSError:
                    pass

    def exists(self, rel: str) -> bool:
        path = self._safe_or_none(rel)
        if path is None:
            return False
        try:
            return path.exists()
        except (OSError, RuntimeError):
            return False

    def delete(self, rel: str) -> bool:
        """ファイルを消す。無効・不存在・失敗・ディレクトリは False。"""
        path = self._safe_or_none(rel)
        if path is None:
            return False
        try:
            if path.is_dir() and not path.is_symlink():
                return False
            path.unlink()
            return True
        except (OSError, RuntimeError):
            return False

    # ── 列挙・使用量 ──────────────────────────────────────────────────
    def list_files(self, prefix: str) -> list[dict]:
        """prefix 配下を再帰列挙する。無効・失敗は空リスト。

        シンボリックリンクは辿らず、リンク自体も含めない。
        返り値は rel（root からの相対、"/" 区切り）順にソート済み。
        """
        if not self.enabled:
            return []
        normalized = self._normalize_prefix(prefix)
        if normalized is None:
            return []
        root = self._root_resolved()
        if root is None:
            return []
        if normalized == "":
            base = root
        else:
            base = self._safe_or_none(normalized)
            if base is None:
                return []

        results: list[dict] = []

        def _append(path: Path) -> None:
            try:
                st = path.stat()
                rel = path.relative_to(root).as_posix()
            except (OSError, RuntimeError, ValueError):
                return
            results.append({"rel": rel, "size": st.st_size, "mtime": st.st_mtime})

        try:
            if base.is_symlink():
                return []
            if base.is_file():
                _append(base)
                return results
            if not base.is_dir():
                return []
        except (OSError, RuntimeError):
            return []

        try:
            for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
                # シンボリックリンクのディレクトリは辿らない。
                dirnames[:] = [
                    d for d in dirnames
                    if not os.path.islink(os.path.join(dirpath, d))
                ]
                for name in filenames:
                    full = Path(dirpath) / name
                    try:
                        if full.is_symlink() or not full.is_file():
                            continue
                    except (OSError, RuntimeError):
                        continue
                    _append(full)
        except (OSError, RuntimeError):
            return []
        results.sort(key=lambda item: item["rel"])
        return results

    def usage(self, prefix: str) -> tuple[int, int]:
        """(合計バイト, 件数)。無効・失敗は (0, 0)。"""
        files = self.list_files(prefix)
        return (sum(f["size"] for f in files), len(files))

    # ── 整理 ──────────────────────────────────────────────────────────
    def prune_cache(self) -> dict:
        """cache/ 配下を上限（バイト／件数）内に収める。

        mtime の古い順に削除する。返り値は
        {"deleted": 削除件数, "bytes": 残り合計バイト, "files": 残り件数}。
        無効時は zeros。
        """
        zeros = {"deleted": 0, "bytes": 0, "files": 0}
        if not self.enabled:
            return zeros
        files = self.list_files("cache")
        total_bytes = sum(f["size"] for f in files)
        total_files = len(files)
        max_bytes = self.config.cache_max_bytes
        max_files = self.config.cache_max_files
        if total_bytes <= max_bytes and total_files <= max_files:
            return {"deleted": 0, "bytes": total_bytes, "files": total_files}

        deleted = 0
        for item in sorted(files, key=lambda f: (f["mtime"], f["rel"])):
            if total_bytes <= max_bytes and total_files <= max_files:
                break
            if self.delete(item["rel"]):
                deleted += 1
                total_bytes -= item["size"]
                total_files -= 1
            # 削除できないファイルは残したまま次を試す（上限到達を優先）。
        return {"deleted": deleted, "bytes": total_bytes, "files": total_files}

    def prune_backups(self, prefix: str = "backups", keep: int | None = None) -> int:
        """prefix 直下の kv-*.json を新しい順に keep 世代だけ残す。

        keep 省略時は config.backup_generations。削除件数を返す。
        無効・失敗は 0。kv-*.json 以外のファイルには触らない。
        """
        if not self.enabled:
            return 0
        if keep is None:
            keep = self.config.backup_generations
        try:
            keep = max(0, int(keep))
        except (TypeError, ValueError):
            keep = max(0, self.config.backup_generations)

        normalized = self._normalize_prefix(prefix)
        if normalized is None:
            return 0
        candidates = []
        for item in self.list_files(normalized):
            rel = item["rel"]
            parent, _, name = rel.rpartition("/")
            if parent != normalized:
                continue  # 直下のみ（サブディレクトリ内は対象外）
            if fnmatch.fnmatchcase(name, "kv-*.json"):
                candidates.append(item)
        # 新しい順。同 mtime は名前の大きい方（タイムスタンプ名想定）を新しいとみなす。
        candidates.sort(key=lambda f: (f["mtime"], f["rel"]), reverse=True)
        deleted = 0
        for item in candidates[keep:]:
            if self.delete(item["rel"]):
                deleted += 1
        return deleted


# ── シングルトン ──────────────────────────────────────────────────────
_cache_lock = threading.Lock()
_cached_storage: NasStorage | None = None
_cached_env_key: tuple | None = None


def get_storage() -> NasStorage:
    """env から作った NasStorage を返す。env 値が変わったら作り直す。"""
    global _cached_storage, _cached_env_key
    key = tuple(os.environ.get(name) for name in _ENV_KEYS)
    with _cache_lock:
        if _cached_storage is None or key != _cached_env_key:
            _cached_storage = NasStorage.from_env()
            _cached_env_key = key
        return _cached_storage
