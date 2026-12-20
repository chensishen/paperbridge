"""Shared backend test helpers for PaperBridge test suite."""

from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.clock import now
from app.config import Settings
from app.db import Database, new_id
from app.main import create_app
from tests.gen_fixtures import FIXTURES_DIR, generate_all


def ensure_fixtures() -> dict[str, Any]:
    manifest_path = FIXTURES_DIR / "manifest.json"
    if not manifest_path.is_file() or not (FIXTURES_DIR / "paper_outline.pdf").is_file():
        return generate_all(FIXTURES_DIR)
    return json.loads(manifest_path.read_text(encoding="utf-8"))


def make_test_settings(tmp_path: Path, **overrides: Any) -> Settings:
    defaults: dict[str, Any] = dict(
        data_dir=tmp_path / "data",
        provider="mock",
        api_format="auto",
        openai_base_url="",
        openai_api_key="",
        openai_model="",
        anthropic_base_url="",
        anthropic_api_key="",
        anthropic_model="",
        gemini_base_url="",
        gemini_api_key="",
        gemini_model="",
        max_pdf_mb=20,
        max_pages=200,
        confirm_chars=50000,
        test_hooks=True,
        serve_static=False,
    )
    defaults.update(overrides)
    return Settings(**defaults)


def make_test_app(tmp_path: Path, **overrides: Any) -> FastAPI:
    return create_app(make_test_settings(tmp_path, **overrides))


def unlock_headers(client: TestClient, password: str) -> dict[str, str]:
    resp = client.post("/api/settings/unlock", json={"password": password})
    assert resp.status_code == 200, f"Unlock failed: {resp.status_code} {resp.text}"
    token = resp.json()["token"]
    return {"Authorization": f"Bearer {token}"}


def wait_for_job(client: TestClient, job_id: str, timeout_sec: float = 35.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_sec
    last: dict[str, Any] = {}
    while time.monotonic() < deadline:
        resp = client.get(f"/api/jobs/{job_id}")
        assert resp.status_code == 200
        last = resp.json()
        if last["status"] in ("succeeded", "failed", "cancelled", "superseded"):
            return last
        time.sleep(0.05)
    raise TimeoutError(f"Job {job_id} did not finish within {timeout_sec}s: {last}")


def import_pdf_file(
    client: TestClient,
    pdf_path: Path,
    extra_headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    with pdf_path.open("rb") as fp:
        resp = client.post(
            "/api/papers/import",
            files={"file": (pdf_path.name, fp, "application/pdf")},
            headers=extra_headers or {},
        )
    if resp.status_code != 202:
        return resp.status_code, resp.json()
    job = wait_for_job(client, resp.json()["job_id"])
    return 202, job


def snapshot_db_non_job_tables(db: Database) -> dict[str, tuple[int, str]]:
    """Return {table_name: (row_count, sha256_of_sorted_rows)} for all tables except jobs."""
    tables = [
        "papers",
        "chapters",
        "paragraphs",
        "reading_sessions",
        "answers",
        "evidence",
        "notes",
        "translations",
        "glossary_terms",
        "provider_consents",
        "deletion_requests",
    ]
    snap: dict[str, tuple[int, str]] = {}
    with db.read_conn() as conn:
        for tbl in tables:
            rows = conn.execute(f"SELECT * FROM {tbl}").fetchall()
            serialized = sorted(json.dumps(dict(r), sort_keys=True, ensure_ascii=False) for r in rows)
            digest = hashlib.sha256("\n".join(serialized).encode("utf-8")).hexdigest()
            snap[tbl] = (len(rows), digest)
    return snap


def insert_reference_only_paper(db: Database, settings: Settings) -> str:
    """Directly seed a paper containing only `reference` paragraphs for T-57."""
    paper_id = new_id()
    ch_id = new_id()
    ts = now()
    pdir = settings.papers_dir / paper_id
    pdir.mkdir(parents=True, exist_ok=True)
    pdf_bytes = (FIXTURES_DIR / "paper_flat.pdf").read_bytes()
    (pdir / "original.pdf").write_bytes(pdf_bytes)

    with db.write_tx() as conn:
        conn.execute("UPDATE papers SET is_current = 0")
        conn.execute(
            """
            INSERT INTO papers(id, title, file_sha256, file_path, page_count, size_bytes, is_current, created_at)
            VALUES (?, 'Reference Only Paper', ?, ?, 1, ?, 1, ?)
            """,
            (paper_id, f"refonly-{paper_id}", f"papers/{paper_id}/original.pdf", len(pdf_bytes), ts),
        )
        conn.execute(
            """
            INSERT INTO chapters(id, paper_id, parent_id, title, level, ord, page_start, page_end, source)
            VALUES (?, ?, NULL, 'References', 1, 0, 1, 1, 'outline')
            """,
            (ch_id, paper_id),
        )
        conn.execute(
            """
            INSERT INTO paragraphs(id, paper_id, chapter_id, ord, page, text, norm_text, text_hash, bboxes, kind, has_formula)
            VALUES (?, ?, ?, 0, 1, '[1] Only reference item here.', '[1] only reference item here.', 'abc', '[[50,50,300,70]]', 'reference', 0)
            """,
            (new_id(), paper_id, ch_id),
        )
    return paper_id
