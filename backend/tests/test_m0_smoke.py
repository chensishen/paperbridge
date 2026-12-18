"""M0 smoke tests: health endpoint, FTS5 check, schema tables, clock, and fixture determinism."""

from __future__ import annotations

import hashlib
from pathlib import Path

from fastapi.testclient import TestClient

from app.clock import now, set_override_now
from app.config import Settings
from app.main import create_app
from tests.gen_fixtures import FIXTURES_DIR, generate_all


def make_test_settings(tmp_path: Path, **overrides: object) -> Settings:
    defaults = dict(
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
    return Settings(**defaults)  # type: ignore[arg-type]


def test_health_and_schema_tables(tmp_path: Path) -> None:
    settings = make_test_settings(tmp_path)
    app = create_app(settings)
    with TestClient(app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["ok"] is True
        assert body["fts5"] is True
        assert body["provider"] == "mock"

    with app.state.db.read_conn() as conn:
        rows = conn.execute(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')"
        ).fetchall()
        names = {r["name"] for r in rows}
        expected = {
            "papers",
            "chapters",
            "paragraphs",
            "paragraphs_fts",
            "reading_sessions",
            "answers",
            "evidence",
            "notes",
            "jobs",
            "translations",
            "glossary_terms",
            "provider_consents",
            "deletion_requests",
        }
        assert expected.issubset(names)


def test_clock_fixed_override(monkeypatch) -> None:
    set_override_now(None)
    monkeypatch.setenv("PB_FIXED_NOW", "2026-11-24T10:00:00Z")
    assert now() == "2026-11-24T10:00:00Z"
    set_override_now("2026-11-25T12:30:00Z")
    assert now() == "2026-11-25T12:30:00Z"
    set_override_now(None)


def test_fixtures_exist_and_byte_deterministic(tmp_path: Path) -> None:
    out1 = tmp_path / "run1"
    out2 = tmp_path / "run2"
    m1 = generate_all(out1)
    m2 = generate_all(out2)
    assert m1 == m2
    for fname in m1["files"]:
        b1 = (out1 / fname).read_bytes()
        b2 = (out2 / fname).read_bytes()
        assert hashlib.sha256(b1).hexdigest() == hashlib.sha256(b2).hexdigest()
    assert (FIXTURES_DIR / "paper_outline.pdf").exists() or len(m1["facts"]) >= 15
