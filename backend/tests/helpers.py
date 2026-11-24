from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient

FIXTURES = Path(__file__).with_name("fixtures")


def import_fixture(
    client: TestClient,
    name: str = "paper_outline.pdf",
) -> dict:
    path = FIXTURES / name
    with path.open("rb") as stream:
        response = client.post(
            "/api/papers/import",
            files={"file": (name, stream, "application/pdf")},
        )
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["job_id"])
    return job


def wait_job(client: TestClient, job_id: str, timeout: float = 20) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in {"succeeded", "failed", "cancelled", "superseded"}:
            return job
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} did not finish")


def current_paper(client: TestClient) -> dict:
    response = client.get("/api/papers/current")
    assert response.status_code == 200
    return response.json()["paper"]


def page_paragraphs(client: TestClient, page: int = 5) -> list[dict]:
    paper = current_paper(client)
    response = client.get(f"/api/papers/{paper['id']}/paragraphs?page={page}")
    assert response.status_code == 200
    return response.json()


def resolve_paragraph(
    client: TestClient,
    paragraph: dict,
) -> dict:
    paper = current_paper(client)
    response = client.post(
        f"/api/papers/{paper['id']}/anchors/resolve",
        json={
            "page": paragraph["page"],
            "text": paragraph["text"],
            "prefix": "",
            "suffix": "",
        },
    )
    assert response.status_code == 200, response.text
    return response.json()
