from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from .config import Settings

_write_lock = threading.RLock()


def get_settings() -> Settings:
    from .main import settings

    return settings


def connect(path: Path | None = None) -> sqlite3.Connection:
    db_path = path or get_settings().db_path
    conn = sqlite3.connect(db_path, timeout=30, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=30000")
    return conn


def check_fts5(conn: sqlite3.Connection | None = None) -> bool:
    owned = conn is None
    conn = conn or sqlite3.connect(":memory:")
    try:
        conn.execute("CREATE VIRTUAL TABLE fts_check USING fts5(value)")
        conn.execute("DROP TABLE fts_check")
        return True
    except sqlite3.OperationalError:
        return False
    finally:
        if owned:
            conn.close()


def init_db(settings: Settings) -> None:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.papers_dir.mkdir(parents=True, exist_ok=True)
    settings.temp_dir.mkdir(parents=True, exist_ok=True)
    with connect(settings.db_path) as conn:
        if not check_fts5(conn):
            raise RuntimeError("SQLite 未启用 FTS5；请安装带 FTS5 支持的 SQLite。")
        schema_path = Path(__file__).with_name("schema.sql")
        conn.executescript(schema_path.read_text(encoding="utf-8"))


@contextmanager
def transaction() -> Iterator[sqlite3.Connection]:
    with _write_lock:
        with connect() as conn:
            try:
                conn.execute("BEGIN IMMEDIATE")
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise


def fetch_one(sql: str, params: tuple[Any, ...] = ()) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(sql, params).fetchone()
        return dict(row) if row else None


def fetch_all(sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    with connect() as conn:
        return [dict(row) for row in conn.execute(sql, params).fetchall()]


def execute(sql: str, params: tuple[Any, ...] = ()) -> None:
    with transaction() as conn:
        conn.execute(sql, params)


def execute_many(sql: str, rows: list[tuple[Any, ...]]) -> None:
    with transaction() as conn:
        conn.executemany(sql, rows)
