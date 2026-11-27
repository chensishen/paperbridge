"""Tests for configurable PDF reading order (auto / top_to_bottom / left_to_right) and segmentation accuracy."""

from __future__ import annotations

from pathlib import Path

import pymupdf as fitz
from fastapi.testclient import TestClient

from app.pdf.extract import extract_paragraphs
from tests.helpers import make_test_app, wait_for_job


def _make_two_col_sample_pdf() -> bytes:
    """Create a synthetic 2-column academic PDF with centered title, vertical watermark, bold heading, and 2 columns."""
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)

    # Vertical arXiv-like sidebar watermark in far left margin (should be filtered out)
    page.insert_text(
        fitz.Point(20, 520),
        "arXiv:2401.99999v1 [cs.CL] 1 Jan 2024",
        fontsize=10,
        rotate=90,
    )

    # Centered full-width title + centered subtitle
    page.insert_text(
        fitz.Point(110, 82),
        "Accurate Layout Segmentation for Academic Papers",
        fontsize=16,
        fontname="hebo",
    )
    page.insert_text(
        fitz.Point(215, 106),
        "With Configurable Reading Order",
        fontsize=13,
        fontname="hebo",
    )

    # Left column: Bold numbered section heading + two body paragraphs
    page.insert_text(
        fitz.Point(60, 175),
        "1 Introduction",
        fontsize=11,
        fontname="hebo",
    )
    page.insert_textbox(
        fitz.Rect(60, 195, 275, 290),
        "LEFT_ROW_ONE introduces the layout segmentation problem for multi-column PDF papers and evaluates reading order accuracy across benchmarks.",
        fontsize=10,
    )
    page.insert_textbox(
        fitz.Rect(60, 320, 275, 420),
        "LEFT_ROW_TWO continues the left column discussion with detailed error analysis and paragraph boundary preservation metrics.",
        fontsize=10,
    )

    # Right column: two body paragraphs aligned with left column y positions
    page.insert_textbox(
        fitz.Rect(320, 195, 535, 290),
        "RIGHT_ROW_ONE presents experimental results on two-column layouts and verifies that vertical gutters cleanly separate columns.",
        fontsize=10,
    )
    page.insert_textbox(
        fitz.Rect(320, 320, 535, 420),
        "RIGHT_ROW_TWO summarizes the ablation study comparing top-to-bottom row ordering against column-first left-to-right ordering.",
        fontsize=10,
    )

    data = doc.tobytes()
    doc.close()
    return data


def test_extract_reading_order_modes_and_segmentation() -> None:
    pdf_bytes = _make_two_col_sample_pdf()
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        # 1) Auto mode: filters vertical watermark, keeps title/subtitle first, separates heading, reads left col then right col
        title, paras_auto = extract_paragraphs(doc, reading_order="auto")
        assert "Accurate Layout Segmentation" in title
        texts_auto = [p.text for p in paras_auto]
        assert not any("arXiv:2401.99999v1" in t for t in texts_auto)
        heading_matches = [p for p in paras_auto if p.text.strip() == "1 Introduction"]
        assert len(heading_matches) == 1
        assert heading_matches[0].kind == "heading"

        order_auto = [
            tag
            for p in paras_auto
            for tag in ("LEFT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_ONE", "RIGHT_ROW_TWO")
            if tag in p.text
        ]
        assert order_auto == ["LEFT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_ONE", "RIGHT_ROW_TWO"]

        # 2) Top-to-bottom mode: interleaves visual rows (LEFT_ROW_ONE -> RIGHT_ROW_ONE -> LEFT_ROW_TWO -> RIGHT_ROW_TWO)
        _, paras_ttb = extract_paragraphs(doc, reading_order="top_to_bottom")
        order_ttb = [
            tag
            for p in paras_ttb
            for tag in ("LEFT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_ONE", "RIGHT_ROW_TWO")
            if tag in p.text
        ]
        assert order_ttb == ["LEFT_ROW_ONE", "RIGHT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_TWO"]

        # 3) Left-to-right mode: reads left column completely before right column
        _, paras_ltr = extract_paragraphs(doc, reading_order="left_to_right")
        order_ltr = [
            tag
            for p in paras_ltr
            for tag in ("LEFT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_ONE", "RIGHT_ROW_TWO")
            if tag in p.text
        ]
        assert order_ltr == ["LEFT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_ONE", "RIGHT_ROW_TWO"]
    finally:
        doc.close()


def test_import_with_reading_order_and_reparse_preserves_notes(tmp_path: Path) -> None:
    pdf_bytes = _make_two_col_sample_pdf()
    app = make_test_app(tmp_path)

    with TestClient(app) as client:
        # Invalid reading_order rejected with 422
        bad = client.post(
            "/api/papers/import",
            files={"file": ("two_col.pdf", pdf_bytes, "application/pdf")},
            data={"reading_order": "diagonal"},
        )
        assert bad.status_code == 422

        # Import with top_to_bottom order
        resp = client.post(
            "/api/papers/import",
            files={"file": ("two_col.pdf", pdf_bytes, "application/pdf")},
            data={"reading_order": "top_to_bottom"},
        )
        assert resp.status_code == 202
        job = wait_for_job(client, resp.json()["job_id"])
        assert job["status"] == "succeeded"
        paper_id = job["result"]["paper_id"]

        paras_before = client.get(f"/api/papers/{paper_id}/paragraphs").json()["paragraphs"]
        order_before = [
            tag
            for p in paras_before
            for tag in ("LEFT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_ONE", "RIGHT_ROW_TWO")
            if tag in p["text"]
        ]
        assert order_before == ["LEFT_ROW_ONE", "RIGHT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_TWO"]

        # Create a user note/mark on LEFT_ROW_TWO
        anchor_resp = client.post(
            f"/api/papers/{paper_id}/anchors/resolve",
            json={"page": 1, "text": "LEFT_ROW_TWO continues the left column discussion"},
        )
        assert anchor_resp.status_code == 200
        anchor = anchor_resp.json()["anchor"]
        note_resp = client.post(
            f"/api/papers/{paper_id}/notes",
            json={"anchor": anchor, "annotation": "Important column note"},
        )
        assert note_resp.status_code == 201
        note_id = note_resp.json()["note"]["id"]

        # Reparse with left_to_right order
        reparse_resp = client.post(
            f"/api/papers/{paper_id}/reparse",
            json={"reading_order": "left_to_right"},
        )
        assert reparse_resp.status_code == 200
        reparse_data = reparse_resp.json()
        assert reparse_data["reading_order"] == "left_to_right"
        assert reparse_data["relinked_notes"] == 1

        paras_after = client.get(f"/api/papers/{paper_id}/paragraphs").json()["paragraphs"]
        order_after = [
            tag
            for p in paras_after
            for tag in ("LEFT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_ONE", "RIGHT_ROW_TWO")
            if tag in p["text"]
        ]
        assert order_after == ["LEFT_ROW_ONE", "LEFT_ROW_TWO", "RIGHT_ROW_ONE", "RIGHT_ROW_TWO"]

        # Note still exists, annotation intact, and anchor remains valid & relocated cleanly
        notes_after = client.get(f"/api/papers/{paper_id}/notes").json()["notes"]
        assert len(notes_after) == 1
        assert notes_after[0]["id"] == note_id
        assert notes_after[0]["annotation"] == "Important column note"
        assert notes_after[0]["anchor_valid"] is True
