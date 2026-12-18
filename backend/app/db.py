"""SQLite database management, FTS5 verification, and serialized write lock."""

from __future__ import annotations

import importlib.resources
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

SCHEMA_VERSION = 1
SCHEMA_PATH = Path(__file__).with_name("schema.sql")


def load_schema_sql() -> str:
    """Load schema.sql from installed package data or local source tree."""
    try:
        res = importlib.resources.files("app").joinpath("schema.sql")
        if res.is_file():
            return res.read_text(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    return SCHEMA_PATH.read_text(encoding="utf-8")


def new_id() -> str:
    return uuid.uuid4().hex


def check_fts5_support() -> bool:
    """Verify sqlite3 build supports FTS5."""
    conn = sqlite3.connect(":memory:")
    try:
        conn.execute("CREATE VIRTUAL TABLE _fts5_probe USING fts5(x)")
        return True
    except sqlite3.OperationalError:
        return False
    finally:
        conn.close()


class Database:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._write_lock = threading.RLock()

    def connect(self) -> sqlite3.Connection:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=10000")
        return conn

    def initialize(self) -> None:
        if not check_fts5_support():
            raise RuntimeError(
                "当前 Python 的 sqlite3 未启用 FTS5 扩展，PaperBridge 需要 SQLite FTS5 支持才能启动。"
            )
        with self.write_tx() as conn:
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version == 0:
                schema_sql = load_schema_sql()
                conn.executescript(schema_sql)
                conn.execute("PRAGMA foreign_keys=ON")
                conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    @contextmanager
    def read_conn(self) -> Iterator[sqlite3.Connection]:
        conn = self.connect()
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def write_tx(self) -> Iterator[sqlite3.Connection]:
        with self._write_lock:
            conn = self.connect()
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()
