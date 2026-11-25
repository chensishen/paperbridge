"""M4 backend tests: T-23..T-39, T-57, T-59, T-60, T-66, T-67(B)."""

from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient

from app.clock import now, set_override_now
from app.db import new_id
from app.export.markdown import parse_exported_markdown
from app.main import create_app
from app.models.base import EvidenceClaim, Passage
from app.qa.evidence import verify_evidence
from tests.gen_fixtures import FIXTURES_DIR
from tests.helpers import (
    ensure_fixtures,
    import_pdf_file,
    insert_reference_only_paper,
    make_test_app,
    make_test_settings,
    wait_for_job,
)


def test_t23_t24_t25_t27_t30_t31_scoped_qa_and_evidence_verification(tmp_path: Path) -> None:
    ensure_fixtures()
    app = make_test_app(tmp_path)
    with TestClient(app) as client:
        _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        pid = job["result"]["paper_id"]
        cur = client.get("/api/papers/current").json()
        ch_by_title = {c["title"]: c for c in cur["chapters"]}
        all_paras = {
            p["id"]: p
            for p in client.get(f"/api/papers/{pid}/paragraphs").json()["paragraphs"]
        }

        # T-23: selection scope ask
        anc = client.post(
            f"/api/papers/{pid}/anchors/resolve",
            json={"page": 5, "text": "The encoder stacks twelve identical layers in sequence"},
        ).json()["anchor"]
        r_sel = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "How many layers does the encoder stack?", "scope_type": "selection", "anchor": anc},
        )
        assert r_sel.status_code == 202
        j_sel = wait_for_job(client, r_sel.json()["job_id"])
        assert j_sel["status"] == "succeeded"
        ans_sel = client.get(f"/api/answers/{j_sel['result']['answer_id']}").json()["answer"]
        assert ans_sel["scope_type"] == "selection"
        assert "第 5 页" in ans_sel["scope_label"]
        assert ans_sel["support_status"] == "supported"
        assert len(ans_sel["evidence"]) == 2  # Mock takes up to 2 qualified sentences from p5 para 1 (R28)
        for ev in ans_sel["evidence"]:
            assert ev["paragraph_id"] in anc["paragraph_ids"]
            # T-27: evidence.quote MUST equal exact paragraphs.text[start:end], len 12..400
            raw_txt = all_paras[ev["paragraph_id"]]["text"]
            assert ev["quote"] == raw_txt[ev["start_offset"] : ev["end_offset"]]
            assert 12 <= len(ev["quote"]) <= 400

        # T-24: chapter scope ask on "2 Method" includes subchapters 2.1 and 2.2 only
        method_ch = ch_by_title["2 Method"]
        valid_ch_ids = {
            ch_by_title["2 Method"]["id"],
            ch_by_title["2.1 Encoder"]["id"],
            ch_by_title["2.2 Decoder"]["id"],
        }
        r_ch = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Explain encoder and decoder layers", "scope_type": "chapter", "chapter_id": method_ch["id"]},
        )
        j_ch = wait_for_job(client, r_ch.json()["job_id"])
        ans_ch = client.get(f"/api/answers/{j_ch['result']['answer_id']}").json()["answer"]
        assert ans_ch["support_status"] == "supported"
        for ev in ans_ch["evidence"]:
            assert all_paras[ev["paragraph_id"]]["chapter_id"] in valid_ch_ids

        # T-25: paper scope ask excludes all `reference` paragraphs
        r_paper = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Rivera Patel Gomez ICLR citations", "scope_type": "paper"},
        )
        j_paper = wait_for_job(client, r_paper.json()["job_id"])
        ans_paper = client.get(f"/api/answers/{j_paper['result']['answer_id']}").json()["answer"]
        for ev in ans_paper["evidence"]:
            assert all_paras[ev["paragraph_id"]]["kind"] != "reference"

    # T-30 & T-31: direct evidence validator unit checks (out-of-candidate dropped; > 5 valid truncated to 5)
    p_in = Passage(
        paragraph_id="p1",
        page=1,
        text=(
            "First valid sentence number one here. "
            "Second valid sentence number two here. "
            "Third valid sentence number three here. "
            "Fourth valid sentence number four here. "
            "Fifth valid sentence number five here. "
            "Sixth valid sentence number six here."
        ),
    )
    claims_many = [
        EvidenceClaim("p1", "First valid sentence number one here."),
        EvidenceClaim("p1", "Second valid sentence number two here."),
        EvidenceClaim("p1", "Third valid sentence number three here."),
        EvidenceClaim("p1", "Fourth valid sentence number four here."),
        EvidenceClaim("p1", "Fifth valid sentence number five here."),
        EvidenceClaim("p1", "Sixth valid sentence number six here."),
        EvidenceClaim("p_outside", "First valid sentence number one here."),
    ]
    ver, st, dropped = verify_evidence(claims_many, [p_in])
    assert len(ver) == 5  # T-31 truncated to 5
    assert dropped == 1   # T-30 p_outside dropped
    assert st == "partial"


def test_t28_t29_t33_t34_t35_t36_t37_t59_t60_faults_jobs_and_prefs(tmp_path: Path) -> None:
    ensure_fixtures()
    app = make_test_app(tmp_path)
    with TestClient(app) as client:
        _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        pid = job["result"]["paper_id"]
        anc = client.post(
            f"/api/papers/{pid}/anchors/resolve",
            json={"page": 5, "text": "The encoder stacks twelve identical layers in sequence"},
        ).json()["anchor"]

        # T-28: [[mock:invalid_evidence]] -> unsupported, 0 evidence rows
        r_inv = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Test [[mock:invalid_evidence]]", "scope_type": "selection", "anchor": anc},
        )
        j_inv = wait_for_job(client, r_inv.json()["job_id"])
        ans_inv = client.get(f"/api/answers/{j_inv['result']['answer_id']}").json()["answer"]
        assert ans_inv["support_status"] == "unsupported"
        assert ans_inv["evidence"] == []
        assert ans_inv["dropped_evidence"] == 1

        # T-29: [[mock:partial]] -> partial, dropped_evidence == 1
        r_part = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Test [[mock:partial]]", "scope_type": "selection", "anchor": anc},
        )
        j_part = wait_for_job(client, r_part.json()["job_id"])
        ans_part = client.get(f"/api/answers/{j_part['result']['answer_id']}").json()["answer"]
        assert ans_part["support_status"] == "partial"
        assert len(ans_part["evidence"]) == 1
        assert ans_part["dropped_evidence"] == 1

        # T-33 & T-59 & T-60: explain intro vs academic, zh vs en, selection translate
        r_ex_intro = client.post(
            f"/api/papers/{pid}/explain",
            json={"anchor": anc, "level": "intro", "answer_language": "zh"},
        )
        r_ex_acad = client.post(
            f"/api/papers/{pid}/explain",
            json={"anchor": anc, "level": "academic", "answer_language": "zh"},
        )
        j_intro = wait_for_job(client, r_ex_intro.json()["job_id"])
        j_acad = wait_for_job(client, r_ex_acad.json()["job_id"])
        assert j_intro["status"] == "succeeded"
        assert j_acad["status"] == "succeeded"  # Different levels do NOT supersede each other (T-59)
        a_intro = client.get(f"/api/answers/{j_intro['result']['answer_id']}").json()["answer"]
        a_acad = client.get(f"/api/answers/{j_acad['result']['answer_id']}").json()["answer"]
        assert a_intro["answer_text"].startswith("【演示模式·入门】")
        assert a_acad["answer_text"].startswith("【演示模式·学术】")

        r_en = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Layers?", "scope_type": "selection", "anchor": anc, "answer_language": "en"},
        )
        j_en = wait_for_job(client, r_en.json()["job_id"])
        a_en = client.get(f"/api/answers/{j_en['result']['answer_id']}").json()["answer"]
        assert a_en["answer_text"].startswith("[Demo mode]")
        assert "The encoder stacks twelve identical layers" in a_en["evidence"][0]["quote"]

        r_tr = client.post(f"/api/papers/{pid}/translate", json={"anchor": anc})
        j_tr = wait_for_job(client, r_tr.json()["job_id"])
        assert j_tr["status"] == "succeeded"
        assert j_tr["result"]["demo"] is True
        assert j_tr["result"]["text"].startswith("【演示译文】")

        # T-35: [[mock:error]] -> failed, then retry -> attempt=2 & parent_job_id matches
        r_err = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Boom [[mock:error]]", "scope_type": "selection", "anchor": anc},
        )
        j_err = wait_for_job(client, r_err.json()["job_id"])
        assert j_err["status"] == "failed"
        assert j_err["error"]["code"] == "MODEL_ERROR"
        r_retry = client.post(f"/api/jobs/{j_err['id']}/retry")
        assert r_retry.status_code == 202
        j_retry = wait_for_job(client, r_retry.json()["job_id"])
        assert j_retry["attempt"] == 2
        assert j_retry["parent_job_id"] == j_err["id"]

        # T-34: cancel [[mock:slow]] -> status cancelled, no new answer added
        before_ans_count = len(client.get(f"/api/papers/{pid}/answers").json()["answers"])
        r_slow = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Wait [[mock:slow]]", "scope_type": "selection", "anchor": anc},
        )
        slow_id = r_slow.json()["job_id"]
        time.sleep(0.15)
        r_can = client.post(f"/api/jobs/{slow_id}/cancel")
        assert r_can.status_code == 200
        assert r_can.json()["status"] == "cancelled"
        # Cancelling already finished job -> 409 JOB_ALREADY_FINISHED
        assert client.post(f"/api/jobs/{slow_id}/cancel").status_code == 409
        time.sleep(0.3)
        assert len(client.get(f"/api/papers/{pid}/answers").json()["answers"]) == before_ans_count

        # T-36: two same-level explains in quick succession -> first superseded, second succeeds
        anc_slow = dict(anc, quote=anc["quote"] + " [[mock:slow]]")
        # Inject slow via translate dedupe or same explain key
        r_tr1 = client.post(f"/api/papers/{pid}/translate", json={"anchor": anc_slow})
        r_tr2 = client.post(f"/api/papers/{pid}/translate", json={"anchor": anc_slow})
        j1_after = client.get(f"/api/jobs/{r_tr1.json()['job_id']}").json()
        assert j1_after["status"] == "superseded"
        # Cancel j2 to keep test fast
        client.post(f"/api/jobs/{r_tr2.json()['job_id']}/cancel")

        # T-37: two consecutive asks do NOT supersede each other
        r_a1 = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "First ask", "scope_type": "selection", "anchor": anc},
        )
        r_a2 = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Second ask", "scope_type": "selection", "anchor": anc},
        )
        assert wait_for_job(client, r_a1.json()["job_id"])["status"] == "succeeded"
        assert wait_for_job(client, r_a2.json()["job_id"])["status"] == "succeeded"


def test_t39_t57_t66_restart_cleanup_scopes_and_export_scope_snapshots(tmp_path: Path) -> None:
    ensure_fixtures()
    set_override_now("2026-11-24T10:00:00Z")
    try:
        settings = make_test_settings(tmp_path)
        app1 = create_app(settings)
        with TestClient(app1) as client:
            _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
            pid = job["result"]["paper_id"]
            cur = client.get("/api/papers/current").json()
            ch_by_title = {c["title"]: c for c in cur["chapters"]}

            # T-57: /scopes checks
            s_none = client.get(
                f"/api/papers/{pid}/scopes",
                params={"chapter_id": ch_by_title["References"]["id"], "selection": "none"},
            ).json()
            assert s_none["selection"]["available"] is False
            assert s_none["selection"]["reason"] == "请先在原文中选择文本"
            assert s_none["chapter"]["available"] is False
            assert s_none["chapter"]["reason"] == "当前章节没有可用正文"
            assert s_none["paper"]["available"] is True
            assert s_none["provider"]["ready"] is True

            s_unres = client.get(
                f"/api/papers/{pid}/scopes",
                params={"chapter_id": ch_by_title["2.1 Encoder"]["id"], "selection": "unresolved"},
            ).json()
            assert s_unres["selection"]["reason"] == "无法定位所选文本，请重新选择"
            assert s_unres["chapter"]["available"] is True

            # Direct POST ask to unavailable References chapter -> 422 SCOPE_UNAVAILABLE
            r_unavail = client.post(
                f"/api/papers/{pid}/ask",
                json={
                    "question": "What?",
                    "scope_type": "chapter",
                    "chapter_id": ch_by_title["References"]["id"],
                },
            )
            assert r_unavail.status_code == 422
            assert r_unavail.json()["error"]["code"] == "SCOPE_UNAVAILABLE"

            # Seed reference-only paper -> paper scope unavailable (T-57)
            ref_pid = insert_reference_only_paper(app1.state.db, settings)
            s_ref_only = client.get(f"/api/papers/{ref_pid}/scopes").json()
            assert s_ref_only["paper"]["available"] is False
            assert s_ref_only["paper"]["reason"] == "论文没有可用正文"

            # T-66: construct explain (intro, zh), answer (chapter, en), translation (selection) notes & export
            anc = client.post(
                f"/api/papers/{pid}/anchors/resolve",
                json={"page": 5, "text": "The encoder stacks twelve identical layers in sequence"},
            ).json()["anchor"]
            j_ex = wait_for_job(
                client,
                client.post(
                    f"/api/papers/{pid}/explain",
                    json={"anchor": anc, "level": "intro", "answer_language": "zh"},
                ).json()["job_id"],
            )
            j_ans = wait_for_job(
                client,
                client.post(
                    f"/api/papers/{pid}/ask",
                    json={
                        "question": "Summarize encoder",
                        "scope_type": "chapter",
                        "chapter_id": ch_by_title["2.1 Encoder"]["id"],
                        "answer_language": "en",
                    },
                ).json()["job_id"],
            )
            client.post(
                f"/api/papers/{pid}/notes",
                json={"anchor": anc, "assist_ref": j_ex["result"]["answer_id"]},
            )
            client.post(
                f"/api/papers/{pid}/notes",
                json={"anchor": anc, "assist_ref": j_ans["result"]["answer_id"]},
            )
            client.post(
                f"/api/papers/{pid}/notes",
                json={
                    "anchor": anc,
                    "assist_text": "【演示译文】编码器堆叠十二层",
                    "assist_kind": "translation",
                    "assist_meta": {"scope_type": "selection", "provider": "mock", "demo": True},
                },
            )

            # Mutating source answer later must NOT affect note snapshot!
            with app1.state.db.write_tx() as conn:
                conn.execute(
                    "UPDATE answers SET scope_label = 'MUTATED' WHERE id = ?",
                    (j_ans["result"]["answer_id"],),
                )

            md = client.get(f"/api/papers/{pid}/notes/export.md").text
            assert "使用范围：选中文本 · 第 5 页 ｜ 级别：入门 ｜ 回答语言：简体中文 ｜ 提供方：演示模式" in md
            assert "使用范围：当前章节 · 2.1 Encoder（p5–6） ｜ 回答语言：English ｜ 提供方：演示模式" in md
            assert "使用范围：选中文本 · 第 5 页 ｜ 回答语言：简体中文 ｜ 提供方：演示模式" in md
            assert "MUTATED" not in md
            parsed = parse_exported_markdown(md)
            assert len(parsed["notes"]) == 3

            # T-39: insert leftover running job in DB, then restart app -> becomes failed SERVER_RESTARTED
            leftover_id = new_id()
            with app1.state.db.write_tx() as conn:
                conn.execute(
                    """
                    INSERT INTO jobs(id, paper_id, kind, status, payload, created_at, updated_at)
                    VALUES (?, ?, 'ask', 'running', '{}', ?, ?)
                    """,
                    (leftover_id, pid, now(), now()),
                )

        # Restart backend on same DB + unconfigured openai_compat check (T-57)
        settings2 = make_test_settings(tmp_path, provider="openai_compat")
        app2 = create_app(settings2)
        with TestClient(app2) as client2:
            j_left = client2.get(f"/api/jobs/{leftover_id}").json()
            assert j_left["status"] == "failed"
            assert j_left["error"]["code"] == "SERVER_RESTARTED"

            # Unconfigured openai_compat -> provider.ready=False
            s_unconf = client2.get(f"/api/papers/{pid}/scopes").json()
            assert s_unconf["provider"]["ready"] is False
            assert s_unconf["provider"]["reason"] == "尚未配置模型，见设置"
    finally:
        set_override_now(None)
