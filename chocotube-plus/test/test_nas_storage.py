"""NAS 保存層（nas_storage）の単体テスト。

検証すること:
- STORAGE_DIR 未設定で無効・read/write/delete/status が安全にフォールバック
- 書き込み→読み出し往復、原子的置換（上書き）、private 権限（POSIX のみ）
- パストラバーサル拒否（../、絶対パス、シンボリックリンク脱出）
- prune_cache が件数／容量上限で古い順に消す
- prune_backups の世代管理
- 不正 env 値のフォールバック、bool 解析、get_storage のキャッシュ
- 存在しない root／ファイルである root で available=False・write False

実行: python3 test/test_nas_storage.py
"""

import os
import stat
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from nas_storage import NasStorage, StorageConfig, StorageError, get_storage

_STORAGE_ENV_KEYS = [
    "STORAGE_DIR",
    "STORAGE_CACHE_MAX_BYTES",
    "STORAGE_CACHE_MAX_FILES",
    "STORAGE_UPLOAD_MAX_BYTES",
    "STORAGE_UPLOAD_USER_MAX_BYTES",
    "STORAGE_BACKUP_GENERATIONS",
    "STORAGE_BACKUP_INTERVAL_HOURS",
    "STORAGE_THUMB_SERVE",
    "STORAGE_THUMB_WARM",
]


@contextmanager
def clean_env(**overrides):
    """STORAGE_* を全て消した状態で overrides だけを設定する。"""
    with mock.patch.dict(os.environ):
        for key in _STORAGE_ENV_KEYS:
            os.environ.pop(key, None)
        os.environ.update(overrides)
        yield


class DisabledStorageTest(unittest.TestCase):
    def test_unset_env_is_disabled_and_falls_back(self):
        with clean_env():
            storage = NasStorage.from_env()
            self.assertFalse(storage.enabled)
            self.assertIsNone(storage.config.root)
            status = storage.status()
            self.assertFalse(status["enabled"])
            self.assertFalse(status["available"])
            self.assertIsNone(storage.read_bytes("cache/a.bin"))
            self.assertFalse(storage.write_bytes("cache/a.bin", b"data"))
            self.assertFalse(storage.exists("cache/a.bin"))
            self.assertFalse(storage.delete("cache/a.bin"))
            self.assertEqual(storage.list_files("cache"), [])
            self.assertEqual(storage.usage("cache"), (0, 0))
            self.assertEqual(
                storage.prune_cache(), {"deleted": 0, "bytes": 0, "files": 0})
            self.assertEqual(storage.prune_backups(), 0)
            with self.assertRaises(StorageError):
                storage.safe_path("cache/a.bin")

    def test_empty_env_is_disabled(self):
        with clean_env(STORAGE_DIR="   "):
            self.assertFalse(NasStorage.from_env().enabled)

    def test_status_has_no_root_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            with clean_env(STORAGE_DIR=tmp):
                status = NasStorage.from_env().status()
            self.assertTrue(status["enabled"])
            self.assertTrue(status["available"])
            self.assertNotIn(tmp, repr(status))
            self.assertEqual(
                set(status),
                {"enabled", "available", "thumb_serve", "thumb_warm",
                 "upload_max_bytes", "upload_user_max_bytes",
                 "backup_generations"})


class EnvParsingTest(unittest.TestCase):
    def test_defaults(self):
        with clean_env(STORAGE_DIR="/tmp/whatever"):
            cfg = NasStorage.from_env().config
        self.assertEqual(cfg.cache_max_bytes, 2 * 1024 ** 3)
        self.assertEqual(cfg.cache_max_files, 20000)
        self.assertEqual(cfg.upload_max_bytes, 5 * 1024 ** 2)
        self.assertEqual(cfg.upload_user_max_bytes, 20 * 1024 ** 2)
        self.assertEqual(cfg.backup_generations, 14)
        self.assertEqual(cfg.backup_interval_hours, 24)
        self.assertFalse(cfg.thumb_serve)
        self.assertTrue(cfg.thumb_warm)

    def test_invalid_values_fall_back_to_defaults(self):
        with clean_env(
            STORAGE_DIR="/tmp/whatever",
            STORAGE_CACHE_MAX_BYTES="abc",
            STORAGE_CACHE_MAX_FILES="1.5",
            STORAGE_UPLOAD_MAX_BYTES="10MB",
            STORAGE_UPLOAD_USER_MAX_BYTES="",
            STORAGE_BACKUP_GENERATIONS="many",
            STORAGE_BACKUP_INTERVAL_HOURS="daily",
            STORAGE_THUMB_SERVE="maybe",
            STORAGE_THUMB_WARM="perhaps",
        ):
            cfg = NasStorage.from_env().config
        self.assertEqual(cfg.cache_max_bytes, 2 * 1024 ** 3)
        self.assertEqual(cfg.cache_max_files, 20000)
        self.assertEqual(cfg.upload_max_bytes, 5 * 1024 ** 2)
        self.assertEqual(cfg.upload_user_max_bytes, 20 * 1024 ** 2)
        self.assertEqual(cfg.backup_generations, 14)
        self.assertEqual(cfg.backup_interval_hours, 24)
        self.assertFalse(cfg.thumb_serve)
        self.assertTrue(cfg.thumb_warm)

    def test_values_are_clamped(self):
        with clean_env(
            STORAGE_DIR="/tmp/whatever",
            STORAGE_CACHE_MAX_BYTES=str(10 ** 30),
            STORAGE_CACHE_MAX_FILES="-5",
            STORAGE_BACKUP_GENERATIONS="99999",
            STORAGE_BACKUP_INTERVAL_HOURS="-1",
        ):
            cfg = NasStorage.from_env().config
        self.assertLess(cfg.cache_max_bytes, 10 ** 30)
        self.assertEqual(cfg.cache_max_files, 0)
        self.assertLess(cfg.backup_generations, 99999)
        self.assertEqual(cfg.backup_interval_hours, 0)

    def test_bool_parsing(self):
        for word in ("1", "true", "TRUE", "yes", "on", " On "):
            with clean_env(STORAGE_DIR="/tmp/x", STORAGE_THUMB_SERVE=word):
                self.assertTrue(
                    NasStorage.from_env().config.thumb_serve, word)
        for word in ("0", "false", "FALSE", "no", "off", " Off "):
            with clean_env(STORAGE_DIR="/tmp/x", STORAGE_THUMB_WARM=word):
                self.assertFalse(
                    NasStorage.from_env().config.thumb_warm, word)

    def test_get_storage_caches_until_env_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            with clean_env(STORAGE_DIR=tmp):
                first = get_storage()
                self.assertIs(first, get_storage())
                self.assertTrue(first.enabled)
            with clean_env():
                second = get_storage()
                self.assertIsNot(first, second)
                self.assertFalse(second.enabled)


class ReadWriteTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self.storage = NasStorage(StorageConfig(root=self.root))

    def test_write_read_round_trip_and_overwrite(self):
        self.assertTrue(self.storage.write_bytes("cache/sub/a.bin", b"hello"))
        self.assertTrue(self.storage.exists("cache/sub/a.bin"))
        self.assertEqual(self.storage.read_bytes("cache/sub/a.bin"), b"hello")
        # 原子的置換で上書きでき、一時ファイルが残らない
        self.assertTrue(self.storage.write_bytes("cache/sub/a.bin", b"world!"))
        self.assertEqual(self.storage.read_bytes("cache/sub/a.bin"), b"world!")
        rels = [f["rel"] for f in self.storage.list_files("cache")]
        self.assertEqual(rels, ["cache/sub/a.bin"])

    def test_read_missing_and_max_bytes(self):
        self.assertIsNone(self.storage.read_bytes("cache/none.bin"))
        self.assertTrue(self.storage.write_bytes("cache/a.bin", b"12345"))
        self.assertEqual(self.storage.read_bytes("cache/a.bin", max_bytes=5),
                         b"12345")
        self.assertIsNone(self.storage.read_bytes("cache/a.bin", max_bytes=4))
        self.assertIsNone(self.storage.read_bytes("cache"))  # ディレクトリ

    def test_delete(self):
        self.assertTrue(self.storage.write_bytes("cache/a.bin", b"x"))
        self.assertTrue(self.storage.delete("cache/a.bin"))
        self.assertFalse(self.storage.exists("cache/a.bin"))
        self.assertFalse(self.storage.delete("cache/a.bin"))  # 不存在
        self.assertFalse(self.storage.delete("cache"))        # ディレクトリ

    @unittest.skipUnless(os.name == "posix", "POSIX のみ権限を確認")
    def test_private_permissions(self):
        self.assertTrue(
            self.storage.write_bytes("backups/kv-1.json", b"{}", private=True))
        path = self.root / "backups" / "kv-1.json"
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(
            stat.S_IMODE(path.parent.stat().st_mode), 0o700)

    def test_list_files_and_usage(self):
        self.storage.write_bytes("cache/a.bin", b"123")
        self.storage.write_bytes("cache/sub/b.bin", b"12345")
        self.storage.write_bytes("other/c.bin", b"1")
        files = self.storage.list_files("cache/")
        self.assertEqual([f["rel"] for f in files],
                         ["cache/a.bin", "cache/sub/b.bin"])
        self.assertEqual(self.storage.usage("cache"), (8, 2))
        self.assertEqual(self.storage.usage("missing"), (0, 0))


class SafePathTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name) / "root"
        self.root.mkdir()
        self.storage = NasStorage(StorageConfig(root=self.root))

    def test_traversal_rejected(self):
        for rel in ("../secret", "cache/../../secret", "..", "/etc/passwd",
                    "", "cache//a.bin", "./a.bin", "cache/./a.bin",
                    "cache\\a.bin", "a\x00b", "C:/windows/win.ini"):
            with self.assertRaises(StorageError, msg=rel):
                self.storage.safe_path(rel)
            # 他メソッドは例外でなくフォールバック
            self.assertIsNone(self.storage.read_bytes(rel))
            self.assertFalse(self.storage.write_bytes(rel, b"x"))
            self.assertFalse(self.storage.delete(rel))

    def test_safe_path_is_under_root(self):
        path = self.storage.safe_path("cache/a.bin")
        self.assertTrue(path.is_relative_to(self.root.resolve()))

    @unittest.skipUnless(os.name == "posix", "シンボリックリンク前提")
    def test_symlink_escape_rejected(self):
        outside = Path(self._tmp.name) / "outside"
        outside.mkdir()
        (outside / "secret.txt").write_bytes(b"secret")
        os.symlink(outside, self.root / "link")
        with self.assertRaises(StorageError):
            self.storage.safe_path("link/secret.txt")
        self.assertIsNone(self.storage.read_bytes("link/secret.txt"))
        self.assertFalse(self.storage.write_bytes("link/secret.txt", b"pwned"))
        self.assertEqual((outside / "secret.txt").read_bytes(), b"secret")
        # list_files はリンクを辿らない
        self.assertEqual(self.storage.list_files(""), [])
        self.assertEqual(self.storage.list_files("link"), [])


class UnavailableRootTest(unittest.TestCase):
    def test_nonexistent_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "not-mounted"
            storage = NasStorage(StorageConfig(root=root))
            self.assertTrue(storage.enabled)
            self.assertFalse(storage.status()["available"])
            # root を勝手に作らず、例外なしで False
            self.assertFalse(storage.write_bytes("cache/a.bin", b"x"))
            self.assertFalse(root.exists())
            self.assertIsNone(storage.read_bytes("cache/a.bin"))
            self.assertEqual(storage.list_files("cache"), [])

    def test_root_is_a_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "file"
            root.write_bytes(b"x")
            storage = NasStorage(StorageConfig(root=root))
            self.assertFalse(storage.status()["available"])
            self.assertFalse(storage.write_bytes("cache/a.bin", b"x"))
            self.assertIsNone(storage.read_bytes("cache/a.bin"))


class PruneTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)

    def _make(self, storage, rel, size, mtime):
        self.assertTrue(storage.write_bytes(rel, b"x" * size))
        os.utime(self.root / rel, (mtime, mtime))

    def test_prune_cache_by_file_count_oldest_first(self):
        storage = NasStorage(StorageConfig(
            root=self.root, cache_max_bytes=10 ** 9, cache_max_files=2))
        for i in range(4):
            self._make(storage, f"cache/{i}.bin", 10, 1000 + i)
        result = storage.prune_cache()
        self.assertEqual(result, {"deleted": 2, "bytes": 20, "files": 2})
        remaining = [f["rel"] for f in storage.list_files("cache")]
        self.assertEqual(remaining, ["cache/2.bin", "cache/3.bin"])

    def test_prune_cache_by_bytes_oldest_first(self):
        storage = NasStorage(StorageConfig(
            root=self.root, cache_max_bytes=25, cache_max_files=100))
        for i in range(4):
            self._make(storage, f"cache/{i}.bin", 10, 1000 + i)
        result = storage.prune_cache()
        self.assertEqual(result["deleted"], 2)
        self.assertLessEqual(result["bytes"], 25)
        remaining = [f["rel"] for f in storage.list_files("cache")]
        self.assertEqual(remaining, ["cache/2.bin", "cache/3.bin"])

    def test_prune_cache_within_limits_deletes_nothing(self):
        storage = NasStorage(StorageConfig(root=self.root))
        self._make(storage, "cache/a.bin", 10, 1000)
        self.assertEqual(storage.prune_cache(),
                         {"deleted": 0, "bytes": 10, "files": 1})

    def test_prune_backups_keeps_newest_generations(self):
        storage = NasStorage(StorageConfig(root=self.root,
                                           backup_generations=2))
        for i in range(5):
            self._make(storage, f"backups/kv-{i}.json", 2, 1000 + i)
        # 対象外ファイルは残る
        self._make(storage, "backups/other.json", 2, 500)
        self._make(storage, "backups/kv-note.txt", 2, 500)
        self.assertEqual(storage.prune_backups(), 3)
        remaining = sorted(
            f["rel"] for f in storage.list_files("backups"))
        self.assertEqual(remaining, [
            "backups/kv-3.json", "backups/kv-4.json",
            "backups/kv-note.txt", "backups/other.json",
        ])

    def test_prune_backups_explicit_keep(self):
        storage = NasStorage(StorageConfig(root=self.root))
        for i in range(3):
            self._make(storage, f"backups/kv-{i}.json", 2, 1000 + i)
        self.assertEqual(storage.prune_backups(keep=1), 2)
        self.assertEqual(storage.prune_backups(keep=1), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
