from __future__ import annotations

import json

import pymupdf
from fastapi.testclient import TestClient

from app.main import settings
from app.pdf.extract import document_title

from .helpers import (
    FIXTURES,
    current_paper,
    import_fixture,
    page_paragraphs,
    resolve_paragraph,
    wait_job,
)


def test_health_reports_fts5(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True, "fts5": True, "provider": "mock"}


def test_import_extracts_structure_and_search(client: TestClient) -> None:
    job = import_fixture(client)
    assert job["status"] == "succeeded"
    current = client.get("/api/papers/current").json()
    assert current["paper"]["page_count"] == 12
    assert current["chapters"][0]["source"] == "outline"
    assert [chapter["title"] for chapter in current["chapters"]] == [
        "Abstract",
        "1 Introduction",
        "2 Method",
        "3 Experiments",
        "4 Conclusion",
        "References",
    ]
    paragraphs = page_paragraphs(client, 5)
    fact = next(item for item in paragraphs if "twelve identical" in item["text"])
    assert fact["kind"] == "body"
    assert all("Synthetic Test Paper" not in item["text"] for item in paragraphs)
    page_six = page_paragraphs(client, 6)
    assert any(item["has_formula"] for item in page_six)
    page_twelve = page_paragraphs(client, 12)
    assert any(item["kind"] == "reference" for item in page_twelve)

    response = client.get(
        f"/api/papers/{current['paper']['id']}/search?q=encoder",
    )
    assert response.status_code == 200
    assert response.json()["items"]


def test_import_error_codes_leave_database_unchanged(client: TestClient) -> None:
    import_fixture(client)
    before = current_paper(client)
    cases = [
        ("fake.pdf", "NOT_A_PDF"),
        ("corrupt.pdf", "PDF_CORRUPT"),
        ("encrypted.pdf", "PDF_ENCRYPTED"),
        ("scanned.pdf", "SCANNED_PDF_UNSUPPORTED"),
    ]
    for name, expected in cases:
        with (FIXTURES / name).open("rb") as stream:
            response = client.post(
                "/api/papers/import",
                files={"file": (name, stream, "application/pdf")},
            )
        assert response.status_code == 202
        job = wait_job(client, response.json()["job_id"])
        assert job["status"] == "failed"
        assert job["error"]["code"] == expected
        assert current_paper(client)["id"] == before["id"]
    assert len(client.get("/api/papers").json()) == 1


def test_duplicate_import_restores_missing_file(client: TestClient) -> None:
    first = import_fixture(client)
    paper_id = first["result"]["paper_id"]
    stored = next(settings.papers_dir.glob(f"{paper_id}/original.pdf"))
    stored.unlink()
    second = import_fixture(client)
    assert second["status"] == "succeeded"
    assert second["result"]["already_imported"] is True
    assert second["result"]["file_restored"] is True
    assert stored.exists()


def test_scope_reference_chapter_is_unavailable(client: TestClient) -> None:
    import_fixture(client)
    paper_id = current_paper(client)["id"]
    chapters = client.get("/api/papers/current").json()["chapters"]
    references = next(item for item in chapters if item["title"] == "References")
    response = client.get(
        f"/api/papers/{paper_id}/scopes",
        params={"chapter_id": references["id"], "selection": "none"},
    )
    assert response.status_code == 200
    assert response.json()["chapter"]["available"] is False
    assert response.json()["chapter"]["reason"] == "当前章节没有可用正文"


def test_selection_ask_validates_evidence_and_saves_note(client: TestClient) -> None:
    import_fixture(client)
    paper = current_paper(client)
    paragraphs = page_paragraphs(client, 5)
    paragraph = next(item for item in paragraphs if "twelve identical" in item["text"])
    anchor = resolve_paragraph(client, paragraph)
    ask = client.post(
        f"/api/papers/{paper['id']}/ask",
        json={
            "question": "What architecture does the encoder use?",
            "scope_type": "selection",
            "anchor": anchor,
            "answer_language": "zh",
        },
    )
    assert ask.status_code == 202, ask.text
    job = wait_job(client, ask.json()["job_id"])
    assert job["status"] == "succeeded"
    answer = client.get(f"/api/answers/{job['result']['answer_id']}").json()
    assert answer["support_status"] == "supported"
    assert answer["scope_type"] == "selection"
    assert answer["evidence"]
    assert all(
        item["quote"] == paragraph["text"][item["start_offset"] : item["end_offset"]].strip()
        for item in answer["evidence"]
    )

    note = client.post(
        f"/api/papers/{paper['id']}/notes",
        json={
            "anchor": anchor,
            "assist_kind": "answer",
            "assist_ref": answer["id"],
            "annotation": "核心结构。",
        },
    )
    assert note.status_code == 201, note.text
    note_body = note.json()
    assert note_body["assist_scope_label"] == answer["scope_label"]
    assert note_body["assist_kind"] == "answer"
    assert note_body["anchor_valid"] is True

    patched = client.patch(
        f"/api/notes/{note_body['id']}",
        json={"annotation": "更新后的批注。"},
    )
    assert patched.status_code == 200
    rejected = client.patch(
        f"/api/notes/{note_body['id']}",
        json={"annotation": "x", "quote": "不可修改"},
    )
    assert rejected.status_code == 422

    exported = client.get(f"/api/papers/{paper['id']}/notes/export.md")
    assert exported.status_code == 200
    text = exported.content.decode("utf-8")
    assert "notes: 1" in text
    assert "使用范围：" in text
    assert "依据：" in text
    assert "更新后的批注。" in text
    assert "\r\n" not in text


def test_invalid_and_partial_evidence_are_hidden(client: TestClient) -> None:
    import_fixture(client)
    paper = current_paper(client)
    chapter = client.get("/api/papers/current").json()["chapters"][2]["children"][0]
    for marker, expected, expected_evidence in [
        ("[[mock:invalid_evidence]]", "unsupported", 0),
        ("[[mock:partial]]", "partial", 1),
    ]:
        response = client.post(
            f"/api/papers/{paper['id']}/ask",
            json={
                "question": f"Explain residual paths {marker}",
                "scope_type": "chapter",
                "chapter_id": chapter["id"],
            },
        )
        job = wait_job(client, response.json()["job_id"])
        answer = client.get(f"/api/answers/{job['result']['answer_id']}").json()
        assert answer["support_status"] == expected
        assert len(answer["evidence"]) == expected_evidence
        if expected == "partial":
            assert answer["dropped_evidence"] == 1


def test_explain_and_selection_translation(client: TestClient) -> None:
    import_fixture(client)
    paper = current_paper(client)
    paragraph = next(item for item in page_paragraphs(client, 5) if item["kind"] == "body")
    anchor = resolve_paragraph(client, paragraph)
    explain = client.post(
        f"/api/papers/{paper['id']}/explain",
        json={"anchor": anchor, "level": "academic", "answer_language": "en"},
    )
    explain_job = wait_job(client, explain.json()["job_id"])
    answer = client.get(f"/api/answers/{explain_job['result']['answer_id']}").json()
    assert answer["explain_level"] == "academic"
    assert answer["answer_language"] == "en"
    assert answer["answer_text"].startswith("[Demo mode · Academic]")

    translated = client.post(
        f"/api/papers/{paper['id']}/translate",
        json={"anchor": anchor},
    )
    translation_job = wait_job(client, translated.json()["job_id"])
    assert translation_job["result"]["demo"] is True
    assert translation_job["result"]["text"].startswith("【演示译文】")


def test_note_export_zero_notes_is_valid(client: TestClient) -> None:
    import_fixture(client)
    paper_id = current_paper(client)["id"]
    text = client.get(f"/api/papers/{paper_id}/notes/export.md").content.decode("utf-8")
    assert "notes: 0" in text
    assert "暂无笔记" in text


def test_break_anchor_test_hook_marks_note_invalid(client: TestClient) -> None:
    import_fixture(client)
    paper = current_paper(client)
    paragraph = next(item for item in page_paragraphs(client, 5) if item["kind"] == "body")
    anchor = resolve_paragraph(client, paragraph)
    note = client.post(
        f"/api/papers/{paper['id']}/notes",
        json={"anchor": anchor, "annotation": "test"},
    ).json()
    broken = client.post(f"/api/_test/break-anchor/{note['id']}")
    assert broken.status_code == 200
    notes = client.get(f"/api/papers/{paper['id']}/notes").json()
    assert notes[0]["anchor_valid"] is False


def test_delete_paper_clears_local_data(client: TestClient) -> None:
    import_fixture(client)
    paper = current_paper(client)
    paragraph = next(item for item in page_paragraphs(client, 5) if item["kind"] == "body")
    anchor = resolve_paragraph(client, paragraph)
    client.post(
        f"/api/papers/{paper['id']}/notes",
        json={"anchor": anchor, "annotation": "delete me"},
    )
    response = client.delete(f"/api/papers/{paper['id']}")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["remote_status"] == "not_applicable"
    assert client.get("/api/papers/current").json() == {"paper": None}
    assert not (settings.papers_dir / paper["id"]).exists()
    deletions = client.get("/api/deletions").json()
    assert deletions[0]["local_status"] == "local_cleared"


def test_fixture_manifest_matches_pdf_pages() -> None:
    manifest = json.loads((FIXTURES / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["pages"] == 12
    assert manifest["chapter_pages"]["2.1 Encoder"] == [5, 6]
    assert any("twelve identical" in item["text"] for item in manifest["paragraphs"])


def test_document_title_falls_back_to_largest_page_heading() -> None:
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.insert_text((40, 30), "arXiv:1234.56789 [cs.CL]", fontsize=20)
    page.insert_text((150, 150), "A Real Paper Title", fontsize=18)
    page.insert_text((150, 220), "Abstract", fontsize=12)
    assert document_title(doc, "filename") == "A Real Paper Title"
    doc.close()


def test_chapter_translation_writes_each_paragraph(client: TestClient) -> None:
    import_fixture(client)
    paper = current_paper(client)
    chapter = client.get("/api/papers/current").json()["chapters"][2]["children"][0]
    response = client.post(
        f"/api/papers/{paper['id']}/translate",
        json={"chapter_id": chapter["id"]},
    )
    assert response.status_code == 202, response.text
    job = wait_job(client, response.json()["job_id"])
    assert job["status"] == "succeeded"
    translations = client.get(
        f"/api/papers/{paper['id']}/translations?chapter_id={chapter['id']}"
    ).json()
    assert translations["items"]
    assert all(item["translation"]["text"] for item in translations["items"])
    assert all(item["paragraph"]["page"] in {5, 6} for item in translations["items"])


def test_retry_creates_new_attempt(client: TestClient) -> None:
    import_fixture(client)
    paper = current_paper(client)
    chapter = client.get("/api/papers/current").json()["chapters"][2]["children"][0]
    response = client.post(
        f"/api/papers/{paper['id']}/ask",
        json={
            "question": "Explain the encoder [[mock:error]]",
            "scope_type": "chapter",
            "chapter_id": chapter["id"],
        },
    )
    failed = wait_job(client, response.json()["job_id"])
    assert failed["status"] == "failed"
    retried = client.post(f"/api/jobs/{failed['id']}/retry")
    assert retried.status_code == 202
    job = wait_job(client, retried.json()["job_id"])
    assert job["status"] == "failed"
    assert job["attempt"] == 2
    assert job["parent_job_id"] == failed["id"]


def test_fake_cloud_is_rejected_without_consent(client: TestClient) -> None:
    import_fixture(client)
    paper = current_paper(client)
    chapter = client.get("/api/papers/current").json()["chapters"][2]["children"][0]
    original_provider = settings.provider
    object.__setattr__(settings, "provider", "fake_cloud")
    try:
        denied = client.post(
            f"/api/papers/{paper['id']}/ask",
            json={
                "question": "What does the encoder stack?",
                "scope_type": "chapter",
                "chapter_id": chapter["id"],
            },
        )
        denied_job = wait_job(client, denied.json()["job_id"])
        assert denied_job["status"] == "failed"
        assert denied_job["error"]["code"] == "CONSENT_DENIED"

        consent = client.post(
            "/api/settings/consent",
            json={"provider": "fake_cloud", "mode": "session"},
        )
        assert consent.status_code == 204
        allowed = client.post(
            f"/api/papers/{paper['id']}/ask",
            json={
                "question": "What does the encoder stack?",
                "scope_type": "chapter",
                "chapter_id": chapter["id"],
            },
        )
        allowed_job = wait_job(client, allowed.json()["job_id"])
        assert allowed_job["status"] == "succeeded"
    finally:
        object.__setattr__(settings, "provider", original_provider)
        client.delete("/api/settings/consent/fake_cloud")


def test_fake_cloud_marks_job_as_sent_for_deletion(client: TestClient) -> None:
    import_fixture(client)
    paper = current_paper(client)
    chapter = client.get("/api/papers/current").json()["chapters"][2]
    original_provider = settings.provider
    object.__setattr__(settings, "provider", "fake_cloud")
    try:
        client.post(
            "/api/settings/consent",
            json={"provider": "fake_cloud", "mode": "always"},
        )
        response = client.post(
            f"/api/papers/{paper['id']}/ask",
            json={
                "question": "What does the encoder stack?",
                "scope_type": "chapter",
                "chapter_id": chapter["id"],
            },
        )
        job = wait_job(client, response.json()["job_id"])
        assert job["status"] == "succeeded"
        row = client.get(f"/api/jobs/{job['id']}").json()
        assert row["status"] == "succeeded"
        from app.db import fetch_one

        stored = fetch_one("SELECT provider,sent_to_cloud FROM jobs WHERE id=?", (job["id"],))
        assert stored == {"provider": "fake_cloud", "sent_to_cloud": 1}
    finally:
        object.__setattr__(settings, "provider", original_provider)
        client.delete("/api/settings/consent/fake_cloud")
