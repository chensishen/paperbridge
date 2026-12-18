"""M1 backend tests: T-01..T-09, T-13(B), T-15(B), T-16, T-52(B), T-53(B), T-55(B)."""

from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient

from app.clock import now
from app.db import new_id
from app.pdf.anchors import relocate_anchor
from app.pdf.normalize import normalize_text, text_sha256
from tests.gen_fixtures import FIXTURES_DIR, HEADER_TEXT
from tests.helpers import (
    ensure_fixtures,
    import_pdf_file,
    make_test_app,
    snapshot_db_non_job_tables,
    wait_for_job,
)


def test_t01_import_paper_outline(tmp_path: Path) -> None:
    manifest = ensure_fixtures()
    app = make_test_app(tmp_path)
    with TestClient(app) as client:
        status, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        assert status == 202
        assert job["status"] == "succeeded"
        paper_id = job["result"]["paper_id"]
        assert job["result"]["already_imported"] is False

        cur = client.get("/api/papers/current").json()
        assert cur["paper"]["id"] == paper_id
        assert cur["paper"]["page_count"] == 12

        chapters = cur["chapters"]
        assert all(ch["source"] == "outline" for ch in chapters)
        ch_by_title = {ch["title"]: ch for ch in chapters}
        assert ch_by_title["2.1 Encoder"]["page_start"] == 5
        assert ch_by_title["2.1 Encoder"]["page_end"] == 6
        assert ch_by_title["2 Method"]["page_start"] == 4
        assert ch_by_title["2 Method"]["page_end"] == 8

        all_paras = client.get(f"/api/papers/{paper_id}/paragraphs").json()["paragraphs"]
        # Header & standalone page numbers stripped
        for p in all_paras:
            assert HEADER_TEXT.lower() not in p["text"].lower()

        # Hyphenation merged ("architec-\nture" -> "architecture", "trans-\nformer" -> "transformer")
        joined_all = " ".join(p["text"] for p in all_paras)
        assert "architecture" in joined_all
        assert "transformer" in joined_all
        assert "architec-" not in joined_all
        assert "trans-" not in joined_all

        # Formula paragraph on page 6 has has_formula=True
        p6_paras = [p for p in all_paras if p["page"] == 6]
        assert any(p["has_formula"] is True for p in p6_paras)

        # References on page 12 all have kind='reference'
        p12_paras = [p for p in all_paras if p["page"] == 12]
        assert len(p12_paras) >= 4
        assert all(p["kind"] == "reference" for p in p12_paras)

        # Every known fact sentence in manifest is found on expected page & chapter
        ch_id_to_title = {ch["id"]: ch["title"] for ch in chapters}
        for fact in manifest["facts"]:
            sent = fact["sentence"]
            matches = [
                p
                for p in all_paras
                if sent in p["text"] and p["page"] == fact["page"]
            ]
            assert matches, f"Fact not found on page {fact['page']}: {sent}"
            assert ch_id_to_title[matches[0]["chapter_id"]] == fact["chapter"]


def test_t02_t52_import_no_outline_and_flat(tmp_path: Path) -> None:
    ensure_fixtures()
    app = make_test_app(tmp_path)
    with TestClient(app) as client:
        _, job_heur = import_pdf_file(client, FIXTURES_DIR / "paper_no_outline.pdf")
        assert job_heur["status"] == "succeeded"
        cur_heur = client.get("/api/papers/current").json()
        assert len(cur_heur["chapters"]) >= 3
        assert all(ch["source"] == "heuristic" for ch in cur_heur["chapters"])

        _, job_flat = import_pdf_file(client, FIXTURES_DIR / "paper_flat.pdf")
        assert job_flat["status"] == "succeeded"
        cur_flat = client.get("/api/papers/current").json()
        assert all(ch["source"] == "pagerange" for ch in cur_flat["chapters"])
        assert cur_flat["chapters"][0]["title"] == "第 1–5 页"
        assert cur_flat["chapters"][1]["title"] == "第 6–6 页"


def test_t03_to_t08_error_codes_and_zero_residue(tmp_path: Path) -> None:
    ensure_fixtures()
    app = make_test_app(tmp_path)
    settings = app.state.settings
    db = app.state.db

    with TestClient(app) as client:
        # T-03: > 20 MB -> 413 FILE_TOO_LARGE, zero residue
        code, body = import_pdf_file(client, FIXTURES_DIR / "big_21mb.pdf")
        assert code == 413
        assert body["error"]["code"] == "FILE_TOO_LARGE"
        assert list(settings.papers_dir.iterdir()) == []
        with db.read_conn() as conn:
            assert conn.execute("SELECT COUNT(*) FROM papers").fetchone()[0] == 0
            assert conn.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] == 0

        # T-04: fake.pdf -> 415 NOT_A_PDF
        code, body = import_pdf_file(client, FIXTURES_DIR / "fake.pdf")
        assert code == 415
        assert body["error"]["code"] == "NOT_A_PDF"

        # T-05: corrupt.pdf -> 422 PDF_CORRUPT
        code, body = import_pdf_file(client, FIXTURES_DIR / "corrupt.pdf")
        assert code == 422
        assert body["error"]["code"] == "PDF_CORRUPT"

        # T-06: encrypted.pdf -> 422 PDF_ENCRYPTED
        code, body = import_pdf_file(client, FIXTURES_DIR / "encrypted.pdf")
        assert code == 422
        assert body["error"]["code"] == "PDF_ENCRYPTED"

        # T-07: paper_201.pdf -> 422 TOO_MANY_PAGES; paper_200.pdf -> succeeds within 30s budget
        code, body = import_pdf_file(client, FIXTURES_DIR / "paper_201.pdf")
        assert code == 422
        assert body["error"]["code"] == "TOO_MANY_PAGES"

        t0 = time.monotonic()
        code, job_200 = import_pdf_file(client, FIXTURES_DIR / "paper_200.pdf")
        elapsed_200 = time.monotonic() - t0
        assert code == 202
        assert job_200["status"] == "succeeded"
        assert elapsed_200 <= 30.0

        # T-08: scanned.pdf -> SCANNED_PDF_UNSUPPORTED
        code, job_scan = import_pdf_file(client, FIXTURES_DIR / "scanned.pdf")
        assert code == 202
        assert job_scan["status"] == "failed"
        assert job_scan["error"]["code"] == "SCANNED_PDF_UNSUPPORTED"


def test_t09_duplicate_import_and_t55_file_restore_and_range(tmp_path: Path) -> None:
    ensure_fixtures()
    app = make_test_app(tmp_path)
    settings = app.state.settings
    with TestClient(app) as client:
        _, job1 = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        pid = job1["result"]["paper_id"]

        # Range request check (§8)
        r_range = client.get(f"/api/papers/{pid}/file", headers={"Range": "bytes=0-99"})
        assert r_range.status_code == 206
        assert r_range.headers["accept-ranges"] == "bytes"
        assert len(r_range.content) == 100
        assert r_range.content.startswith(b"%PDF-")

        # Duplicate import -> already_imported: True, no duplicate row
        _, job2 = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        assert job2["status"] == "succeeded"
        assert job2["result"]["paper_id"] == pid
        assert job2["result"]["already_imported"] is True
        assert job2["result"]["file_restored"] is False
        assert len(client.get("/api/papers").json()["papers"]) == 1

        # T-55 backend: delete original.pdf on disk -> file_missing=True & 409 PAPER_FILE_MISSING
        pdf_on_disk = settings.papers_dir / pid / "original.pdf"
        pdf_on_disk.unlink()
        cur = client.get("/api/papers/current").json()
        assert cur["paper"]["file_missing"] is True
        r_missing = client.get(f"/api/papers/{pid}/file")
        assert r_missing.status_code == 409
        assert r_missing.json()["error"]["code"] == "PAPER_FILE_MISSING"

        # Re-importing same file restores it and returns file_restored=True
        _, job3 = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        assert job3["result"]["already_imported"] is True
        assert job3["result"]["file_restored"] is True
        assert pdf_on_disk.is_file()


def test_t53_failed_or_cancelled_imports_never_alter_existing_data(tmp_path: Path) -> None:
    ensure_fixtures()
    app = make_test_app(tmp_path)
    db = app.state.db
    settings = app.state.settings

    with TestClient(app) as client:
        _, job1 = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        pid = job1["result"]["paper_id"]

        # Seed reading position, 1 answer, and 2 notes
        client.put(
            f"/api/papers/{pid}/reading-session",
            json={"page": 5, "scroll_ratio": 0.42, "scale": 1.25},
        )
        p5 = client.get(f"/api/papers/{pid}/paragraphs", params={"page": 5}).json()["paragraphs"]
        body_para = next(p for p in p5 if p["kind"] == "body")
        ts = now()
        with db.write_tx() as conn:
            ans_id = new_id()
            conn.execute(
                """
                INSERT INTO answers(
                  id, paper_id, kind, question, scope_type, scope_label, scope_paragraph_ids,
                  answer_language, answer_text, support_status, provider, created_at
                ) VALUES (?, ?, 'ask', 'Q1', 'selection', '选中文本', '[]', 'zh', 'A1', 'supported', 'mock', ?)
                """,
                (ans_id, pid, ts),
            )
            for idx in range(2):
                conn.execute(
                    """
                    INSERT INTO notes(id, paper_id, page, paragraph_id, anchor, quote, annotation, created_at, updated_at)
                    VALUES (?, ?, 5, ?, '{}', ?, ?, ?, ?)
                    """,
                    (new_id(), pid, body_para["id"], body_para["text"][:40], f"Note {idx}", ts, ts),
                )

        baseline_snap = snapshot_db_non_job_tables(db)
        baseline_dirs = sorted(p.name for p in settings.papers_dir.iterdir() if not p.name.startswith("."))

        # Run all 6 failing imports sequentially
        for bad_name in (
            "big_21mb.pdf",
            "fake.pdf",
            "corrupt.pdf",
            "encrypted.pdf",
            "paper_201.pdf",
            "scanned.pdf",
        ):
            import_pdf_file(client, FIXTURES_DIR / bad_name)
            assert client.get("/api/papers/current").json()["paper"]["id"] == pid
            assert snapshot_db_non_job_tables(db) == baseline_snap
            cur_dirs = sorted(p.name for p in settings.papers_dir.iterdir() if not p.name.startswith("."))
            assert cur_dirs == baseline_dirs

        # Also start a slow import of paper_flat.pdf and cancel during parsing stage!
        with (FIXTURES_DIR / "paper_flat.pdf").open("rb") as fp:
            resp = client.post(
                "/api/papers/import",
                files={"file": ("paper_flat.pdf", fp, "application/pdf")},
                headers={"x-pb-test-slow-parse": "1"},
            )
        assert resp.status_code == 202
        slow_job_id = resp.json()["job_id"]
        # Wait briefly until running/parsing
        for _ in range(30):
            j = client.get(f"/api/jobs/{slow_job_id}").json()
            if j["stage"] == "parsing":
                break
            time.sleep(0.02)
        cancel_resp = client.post(f"/api/jobs/{slow_job_id}/cancel")
        assert cancel_resp.status_code == 200
        assert cancel_resp.json()["status"] == "cancelled"

        wait_for_job(client, slow_job_id)
        assert client.get("/api/papers/current").json()["paper"]["id"] == pid
        assert snapshot_db_non_job_tables(db) == baseline_snap
        cur_dirs = sorted(p.name for p in settings.papers_dir.iterdir() if not p.name.startswith("."))
        assert cur_dirs == baseline_dirs


def test_t13_search_and_t15_t16_anchor_resolution_and_relocation(tmp_path: Path) -> None:
    manifest = ensure_fixtures()
    app = make_test_app(tmp_path)
    db = app.state.db

    with TestClient(app) as client:
        _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        pid = job["result"]["paper_id"]

        # T-13(B): search known term matches manifest paragraph hits; FTS operators escaped safely
        res_sa = client.get(f"/api/papers/{pid}/search", params={"q": "self-attention"}).json()
        assert res_sa["total"] == manifest["terms"]["self-attention"]["paragraph_hits"]

        res_none = client.get(
            f"/api/papers/{pid}/search",
            params={"q": 'nonexistent_xyz_token AND "unclosed * NEAR ('},
        ).json()
        assert res_none["total"] == 0
        assert res_none["hits"] == []

        # T-15(B): single-paragraph and cross-paragraph anchor resolution
        p5_paras = client.get(f"/api/papers/{pid}/paragraphs", params={"page": 5}).json()["paragraphs"]
        body_paras = [p for p in p5_paras if p["kind"] == "body"]
        first_body = body_paras[0]
        second_body = body_paras[1]

        sel_single = "The encoder stacks twelve identical layers in sequence"
        r_single = client.post(
            f"/api/papers/{pid}/anchors/resolve",
            json={"page": 5, "text": sel_single, "prefix": "", "suffix": " to refine"},
        )
        assert r_single.status_code == 200
        anc = r_single.json()["anchor"]
        assert anc["paragraph_id"] == first_body["id"]
        assert normalize_text(anc["quote"]) == normalize_text(sel_single)

        # Cross-paragraph selection spanning end of first_body and start of second_body
        cross_text = first_body["text"][-45:] + "\n" + second_body["text"][:50]
        r_cross = client.post(
            f"/api/papers/{pid}/anchors/resolve",
            json={"page": 5, "text": cross_text},
        )
        assert r_cross.status_code == 200
        anc_cross = r_cross.json()["anchor"]
        assert anc_cross["paragraph_ids"] == [first_body["id"], second_body["id"]]

        # T-16: 3-step relocation verification
        with db.read_conn() as conn:
            # Step 1: exact offset + hash
            rel1 = relocate_anchor(conn, pid, anc)
            assert rel1["valid"] is True and rel1["step"] == 1

            # Step 2: corrupt text_hash & paragraph_id, keep correct page=5 & quote -> resolves via step 2
            anc_s2 = dict(anc, paragraph_id="missing_id", text_hash="0" * 64)
            rel2 = relocate_anchor(conn, pid, anc_s2)
            assert rel2["valid"] is True and rel2["step"] == 2
            assert rel2["paragraph_id"] == first_body["id"]

            # Step 3: wrong page (page=1) + wrong hash -> resolves via FTS5 full-paper fallback step 3
            anc_s3 = dict(anc, paragraph_id="missing_id", text_hash="0" * 64, page=1)
            rel3 = relocate_anchor(conn, pid, anc_s3)
            assert rel3["valid"] is True and rel3["step"] == 3
            assert rel3["page"] == 5

            # Step 4: completely nonexistent quote -> fails all 3 steps cleanly
            anc_fail = dict(
                anc,
                paragraph_id="missing_id",
                text_hash=text_sha256("nope"),
                page=1,
                quote="utterly nonexistent phrase zeta omega 999999",
            )
            rel_fail = relocate_anchor(conn, pid, anc_fail)
            assert rel_fail["valid"] is False and rel_fail["step"] is None
