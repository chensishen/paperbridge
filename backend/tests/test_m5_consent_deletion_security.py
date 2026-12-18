"""M5 backend tests: T-40(B), T-41, T-48, T-49, T-69(B)."""

from __future__ import annotations

import logging
import time
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app
from app.testing.fake_cloud import fake_cloud_state
from tests.gen_fixtures import FIXTURES_DIR
from tests.helpers import (
    ensure_fixtures,
    import_pdf_file,
    make_test_app,
    make_test_settings,
    unlock_headers,
    wait_for_job,
)


def test_t40_t41_cloud_consent_enforcement_and_session_expiry(tmp_path: Path) -> None:
    ensure_fixtures()
    fake_cloud_state.reset()
    settings = make_test_settings(tmp_path, provider="fake_cloud", llm_password="test-cloud-pass")
    app1 = create_app(settings)

    with TestClient(app1) as client:
        auth = unlock_headers(client, "test-cloud-pass")
        _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        pid = job["result"]["paper_id"]
        anc = client.post(
            f"/api/papers/{pid}/anchors/resolve",
            json={"page": 5, "text": "The encoder stacks twelve identical layers in sequence"},
        ).json()["anchor"]

        # T-41: direct API call without consent -> job fails CONSENT_DENIED, sent_to_cloud stays 0
        r_no_consent = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
            headers=auth,
        )
        assert r_no_consent.status_code == 202
        j_denied = wait_for_job(client, r_no_consent.json()["job_id"])
        assert j_denied["status"] == "failed"
        assert j_denied["error"]["code"] == "CONSENT_DENIED"

        with app1.state.db.read_conn() as conn:
            jrow = conn.execute("SELECT sent_to_cloud FROM jobs WHERE id = ?", (j_denied["id"],)).fetchone()
            assert jrow["sent_to_cloud"] == 0

        # Grant session consent -> succeeds and marks sent_to_cloud = 1
        assert client.post("/api/settings/consent", json={"provider": "fake_cloud", "mode": "session"}).status_code == 204
        r_ok = client.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
            headers=auth,
        )
        j_ok = wait_for_job(client, r_ok.json()["job_id"])
        assert j_ok["status"] == "succeeded"
        with app1.state.db.read_conn() as conn:
            jrow2 = conn.execute("SELECT sent_to_cloud, provider FROM jobs WHERE id = ?", (j_ok["id"],)).fetchone()
            assert jrow2["sent_to_cloud"] == 1
            assert jrow2["provider"] == "fake_cloud"

    # Restart app -> session consent MUST expire (§7.4)
    app2 = create_app(settings)
    with TestClient(app2) as client2:
        ps = client2.get("/api/settings/provider").json()
        assert ps["consent"] is None


def test_t48_t49_cors_and_log_response_secret_isolation(tmp_path: Path, caplog) -> None:
    ensure_fixtures()
    secret_sentinel = "sk-SENTINEL-KEY-9876543210"
    question_sentinel = "QUESTION_SENTINEL_XYZ_889900"
    settings = make_test_settings(
        tmp_path,
        provider="mock",
        openai_base_url="http://127.0.0.1:9999/v1",
        openai_api_key=secret_sentinel,
        openai_model="sentinel-model",
    )
    app = create_app(settings)

    with caplog.at_level(logging.DEBUG, logger="paperbridge"):
        with TestClient(app) as client:
            # T-48: non-local Origin rejected by CORS, localhost allowed
            r_bad_origin = client.options(
                "/api/health",
                headers={"Origin": "https://evil.example.com", "Access-Control-Request-Method": "GET"},
            )
            assert "access-control-allow-origin" not in {k.lower() for k in r_bad_origin.headers}

            r_ok_origin = client.get("/api/health", headers={"Origin": "http://127.0.0.1:8765"})
            assert r_ok_origin.headers.get("access-control-allow-origin") == "http://127.0.0.1:8765"

            # T-49: import, ask, check settings/provider -> sentinel key & question never in logs or provider response
            _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
            pid = job["result"]["paper_id"]
            r_ask = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": question_sentinel, "scope_type": "paper"},
            )
            wait_for_job(client, r_ask.json()["job_id"])

            r_prov = client.get("/api/settings/provider")
            assert secret_sentinel not in r_prov.text
            assert secret_sentinel not in client.get("/api/health").text

    all_logs = "\n".join(rec.getMessage() for rec in caplog.records)
    assert secret_sentinel not in all_logs
    assert question_sentinel not in all_logs
    assert "The encoder stacks twelve identical layers" not in all_logs


def test_t69_paper_deletion_four_remote_states_and_cleanup(tmp_path: Path) -> None:
    ensure_fixtures()
    fake_cloud_state.reset()
    app = make_test_app(tmp_path, provider="fake_cloud", llm_password="test-cloud-pass")
    settings = app.state.settings
    db = app.state.db

    with TestClient(app) as client:
        auth = unlock_headers(client, "test-cloud-pass")
        # (a) Never sent to cloud -> remote_status = not_applicable
        _, job_a = import_pdf_file(client, FIXTURES_DIR / "paper_flat.pdf")
        pid_a = job_a["result"]["paper_id"]
        preview_a = client.get(f"/api/papers/{pid_a}/delete-preview").json()
        assert preview_a["sent_to_cloud"] is False
        del_a = client.delete(f"/api/papers/{pid_a}").json()
        assert del_a["remote_status"] == "not_applicable"
        assert not (settings.papers_dir / pid_a).exists()
        assert client.get("/api/papers/current").json()["paper"] is None

        # Grant consent so subsequent papers send content to fake_cloud
        client.post("/api/settings/consent", json={"provider": "fake_cloud", "mode": "always"})

        # (b) Sent to cloud, request returns pending -> check returns confirmed
        _, job_b = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
        pid_b = job_b["result"]["paper_id"]
        wait_for_job(
            client,
            client.post(
                f"/api/papers/{pid_b}/ask",
                json={"question": "Summary?", "scope_type": "paper"},
                headers=auth,
            ).json()["job_id"],
        )
        # Start a slow running job on pid_b to verify delete cancels active jobs and deletes jobs rows!
        r_slow = client.post(
            f"/api/papers/{pid_b}/ask",
            json={"question": "Wait [[mock:slow]]", "scope_type": "paper"},
            headers=auth,
        )
        assert r_slow.status_code == 202
        time.sleep(0.1)

        client.post("/api/_test/fake-cloud", json={"request_status": "pending", "check_status": "confirmed"})
        del_b = client.delete(f"/api/papers/{pid_b}").json()
        assert del_b["remote_status"] == "pending"
        with db.read_conn() as conn:
            assert conn.execute("SELECT COUNT(*) FROM jobs WHERE paper_id = ?", (pid_b,)).fetchone()[0] == 0

        # Reading deletion record polls provider -> transitions pending -> confirmed
        rec_b = client.get(f"/api/deletions/{del_b['deletion_id']}").json()["deletion"]
        assert rec_b["local_status"] == "local_cleared"
        assert rec_b["remote_status"] == "confirmed"

        # (c) Remote deletion fails -> local still cleared, retry increments attempt -> confirmed
        _, job_c = import_pdf_file(client, FIXTURES_DIR / "paper_no_outline.pdf")
        pid_c = job_c["result"]["paper_id"]
        wait_for_job(
            client,
            client.post(
                f"/api/papers/{pid_c}/ask",
                json={"question": "Q", "scope_type": "paper"},
                headers=auth,
            ).json()["job_id"],
        )
        client.post(
            "/api/_test/fake-cloud",
            json={"request_status": "failed", "request_error": "远端网关暂时不可用"},
        )
        del_c = client.delete(f"/api/papers/{pid_c}").json()
        assert del_c["remote_status"] == "failed"
        assert not (settings.papers_dir / pid_c).exists()  # Local clear never rolls back!

        client.post("/api/_test/fake-cloud", json={"request_status": "confirmed"})
        retried_c = client.post(f"/api/deletions/{del_c['deletion_id']}/retry").json()["deletion"]
        assert retried_c["attempt"] == 2
        assert retried_c["remote_status"] == "confirmed"

        # (d) Provider does not support remote deletion -> not_applicable with explanation
        _, job_d = import_pdf_file(client, FIXTURES_DIR / "paper_flat.pdf")
        pid_d = job_d["result"]["paper_id"]
        wait_for_job(
            client,
            client.post(
                f"/api/papers/{pid_d}/ask",
                json={"question": "Q", "scope_type": "paper"},
                headers=auth,
            ).json()["job_id"],
        )
        client.post("/api/_test/fake-cloud", json={"supports_remote_deletion": False})
        del_d = client.delete(f"/api/papers/{pid_d}").json()
        assert del_d["remote_status"] == "not_applicable"
        rec_d = client.get(f"/api/deletions/{del_d['deletion_id']}").json()["deletion"]
        assert "未提供删除接口" in (rec_d["error_message"] or "")
