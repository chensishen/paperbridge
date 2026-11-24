from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

TEST_DATA = Path(tempfile.mkdtemp(prefix="paperbridge-tests-"))
os.environ["PB_DATA_DIR"] = str(TEST_DATA)
os.environ["PB_PROVIDER"] = "mock"
os.environ["PB_TEST_HOOKS"] = "1"
os.environ.pop("PB_FIXED_NOW", None)

from app.db import connect  # noqa: E402
from app.main import app, settings  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def fixtures() -> None:
    script = Path(__file__).with_name("gen_fixtures.py")
    subprocess.run([sys.executable, str(script)], check=True, capture_output=True)


@pytest.fixture(autouse=True)
def clean_database() -> Iterator[None]:
    with connect() as conn:
        for table in [
            "evidence",
            "answers",
            "notes",
            "translations",
            "reading_sessions",
            "jobs",
            "deletion_requests",
            "paragraphs_fts",
            "paragraphs",
            "chapters",
            "papers",
            "provider_consents",
            "glossary_terms",
        ]:
            conn.execute(f"DELETE FROM {table}")
        conn.commit()
    shutil.rmtree(settings.papers_dir, ignore_errors=True)
    settings.papers_dir.mkdir(parents=True, exist_ok=True)
    yield


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client
