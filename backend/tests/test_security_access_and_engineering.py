"""Tests for PB_ALLOWED_ORIGINS/CORS, PB_LLM_PASSWORD access control, token invalidation,
rate limiting, retry auth, default MT no-fallback, credential isolation, schema.sql packaging,
and unknown /api routes.
"""

from __future__ import annotations

import errno
import json
import logging
import os
import sqlite3
import stat
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.config import DEFAULT_ALLOWED_ORIGINS, load_settings, parse_allowed_origins
from app.db import load_schema_sql
from app.main import create_app
from app.security import LlmAccessManager
from tests.gen_fixtures import FIXTURES_DIR
from tests.helpers import (
    ensure_fixtures,
    import_pdf_file,
    make_test_settings,
    unlock_headers,
    wait_for_job,
)
from tests.test_m6_p1 import LocalLLMStub


def _setup_paper(client: TestClient) -> tuple[str, dict[str, Any], list[dict[str, Any]]]:
    _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
    pid = job["result"]["paper_id"]
    cur = client.get("/api/papers/current").json()
    anc = client.post(
        f"/api/papers/{pid}/anchors/resolve",
        json={"page": 5, "text": "The encoder stacks twelve identical layers in sequence"},
    ).json()["anchor"]
    return pid, anc, cur["chapters"]


def test_allowed_origins_parsing_and_cors_pdf_range_headers(
    tmp_path: Path, monkeypatch: Any
) -> None:
    ensure_fixtures()
    assert parse_allowed_origins("") == DEFAULT_ALLOWED_ORIGINS
    assert parse_allowed_origins("   ") == DEFAULT_ALLOWED_ORIGINS

    # Exact origins preserved; wildcards and paths rejected
    parsed = parse_allowed_origins(
        "https://app.vercel.app/, https://preview.netlify.app , *, https://bad.example.com/path, ftp://nope.test"
    )
    assert parsed == ("https://app.vercel.app", "https://preview.netlify.app")
    assert parse_allowed_origins("*") == ()

    monkeypatch.setenv(
        "PB_ALLOWED_ORIGINS",
        "https://paperbridge.vercel.app,https://deploy-1--pb.netlify.app",
    )
    monkeypatch.setenv("PB_DATA_DIR", str(tmp_path / "env_data"))
    loaded = load_settings()
    assert loaded.allowed_origins == (
        "https://paperbridge.vercel.app",
        "https://deploy-1--pb.netlify.app",
    )

    settings = make_test_settings(
        tmp_path,
        provider="mock",
        allowed_origins=("https://paperbridge.vercel.app",),
    )
    app = create_app(settings)
    with TestClient(app) as client:
        pid, _, _ = _setup_paper(client)

        # Preflight allows Authorization & Range headers for configured origin
        pre = client.options(
            f"/api/papers/{pid}/file",
            headers={
                "Origin": "https://paperbridge.vercel.app",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization, Range, Content-Type",
            },
        )
        assert pre.status_code == 200
        assert pre.headers.get("access-control-allow-origin") == "https://paperbridge.vercel.app"
        allow_hdrs = (pre.headers.get("access-control-allow-headers") or "").lower()
        assert "authorization" in allow_hdrs
        assert "range" in allow_hdrs

        # Disallowed origin (including localhost when overridden) gets no ACAO
        bad = client.get(
            "/api/health",
            headers={"Origin": "http://127.0.0.1:5173"},
        )
        assert "access-control-allow-origin" not in {k.lower() for k in bad.headers}

        # Range GET exposes Accept-Ranges, Content-Range, Content-Length, Content-Disposition
        r_range = client.get(
            f"/api/papers/{pid}/file",
            headers={
                "Origin": "https://paperbridge.vercel.app",
                "Range": "bytes=0-127",
            },
        )
        assert r_range.status_code == 206
        assert r_range.headers.get("access-control-allow-origin") == "https://paperbridge.vercel.app"
        exposed = {
            h.strip().lower()
            for h in (r_range.headers.get("access-control-expose-headers") or "").split(",")
        }
        assert {
            "accept-ranges",
            "content-range",
            "content-length",
            "content-disposition",
            "x-pb-export-filename",
        }.issubset(exposed)
        assert "inline" in (r_range.headers.get("content-disposition") or "").lower()

        # HEAD on PDF file works for range probing, invalid Range returns 416
        r_head = client.head(
            f"/api/papers/{pid}/file",
            headers={"Origin": "https://paperbridge.vercel.app"},
        )
        assert r_head.status_code == 200
        assert r_head.headers.get("accept-ranges") == "bytes"
        assert r_head.content == b""
        assert (
            client.get(f"/api/papers/{pid}/file", headers={"Range": "bytes=-"}).status_code
            == 416
        )

        # Notes export exposes Content-Disposition & X-PB-Export-Filename cross-origin
        r_md = client.get(
            f"/api/papers/{pid}/notes/export.md",
            headers={"Origin": "https://paperbridge.vercel.app"},
        )
        assert r_md.status_code == 200
        assert r_md.headers.get("access-control-allow-origin") == "https://paperbridge.vercel.app"
        md_exposed = {
            h.strip().lower()
            for h in (r_md.headers.get("access-control-expose-headers") or "").split(",")
        }
        assert {"content-disposition", "x-pb-export-filename"}.issubset(md_exposed)
        assert "attachment" in (r_md.headers.get("content-disposition") or "").lower()
        assert r_md.headers.get("x-pb-export-filename")

        # Translated PDF export also exposes Content-Disposition cross-origin
        r_tpdf = client.get(
            f"/api/papers/{pid}/translated-pdf",
            params={"download": 1},
            headers={"Origin": "https://paperbridge.vercel.app"},
        )
        assert r_tpdf.status_code == 200
        tpdf_exposed = {
            h.strip().lower()
            for h in (r_tpdf.headers.get("access-control-expose-headers") or "").split(",")
        }
        assert "content-disposition" in tpdf_exposed
        assert "attachment" in (r_tpdf.headers.get("content-disposition") or "").lower()


def test_llm_access_modes_and_endpoint_protection_reject_and_pass(tmp_path: Path) -> None:
    ensure_fixtures()
    stub = LocalLLMStub()
    try:
        # 1. Mock without password -> open
        app_open = create_app(make_test_settings(tmp_path / "open", provider="mock", llm_password=""))
        with TestClient(app_open) as c_open:
            prov = c_open.get("/api/settings/provider").json()
            assert prov["llm_access"] == "open"
            r_un = c_open.post("/api/settings/unlock", json={"password": "anything"})
            assert r_un.status_code == 400

        # 2. Non-mock without password -> disabled (403 LLM_DISABLED)
        app_dis = create_app(
            make_test_settings(
                tmp_path / "disabled",
                provider="openai_compat",
                openai_base_url=stub.base_url,
                openai_api_key="stub-key",
                openai_model="stub-model",
                llm_password="",
            )
        )
        with TestClient(app_dis) as c_dis:
            pid, anc, _ = _setup_paper(c_dis)
            prov = c_dis.get("/api/settings/provider").json()
            assert prov["llm_access"] == "disabled"
            scopes = c_dis.get(f"/api/papers/{pid}/scopes").json()
            assert scopes["provider"]["ready"] is False

            r_un = c_dis.post("/api/settings/unlock", json={"password": "secret"})
            assert r_un.status_code == 403
            assert r_un.json()["error"]["code"] == "LLM_DISABLED"

            for path, body in [
                (f"/api/papers/{pid}/ask", {"question": "Q?", "scope_type": "selection", "anchor": anc}),
                (f"/api/papers/{pid}/explain", {"anchor": anc, "level": "intro"}),
                (f"/api/papers/{pid}/translate", {"anchor": anc, "engine": "ai"}),
            ]:
                resp = c_dis.post(path, json=body)
                assert resp.status_code == 403
                assert resp.json()["error"]["code"] == "LLM_DISABLED"

        # 3. Mock WITH password -> password mode (401 without token, 202 with token)
        app_mock_pw = create_app(
            make_test_settings(tmp_path / "mock_pw", provider="mock", llm_password="mock-secret-pw")
        )
        with TestClient(app_mock_pw) as c_mpw:
            pid, anc, _ = _setup_paper(c_mpw)
            assert c_mpw.get("/api/settings/provider").json()["llm_access"] == "password"

            # Rejected without token
            for path, body in [
                (f"/api/papers/{pid}/ask", {"question": "Q?", "scope_type": "selection", "anchor": anc}),
                (f"/api/papers/{pid}/explain", {"anchor": anc, "level": "intro"}),
                (f"/api/papers/{pid}/translate", {"anchor": anc, "engine": "ai"}),
            ]:
                r_rej = c_mpw.post(path, json=body)
                assert r_rej.status_code == 401
                assert r_rej.json()["error"]["code"] == "LLM_PASSWORD_REQUIRED"

            # Unlock with wrong password -> 401
            r_bad = c_mpw.post("/api/settings/unlock", json={"password": "wrong"})
            assert r_bad.status_code == 401
            assert r_bad.json()["error"]["code"] == "LLM_PASSWORD_REQUIRED"

            # Unlock with valid password -> token + expires_in, then protected calls pass
            r_ok = c_mpw.post("/api/settings/unlock", json={"password": "mock-secret-pw"})
            assert r_ok.status_code == 200
            assert "no-store" in (r_ok.headers.get("cache-control") or "").lower()
            token = r_ok.json()["token"]
            assert isinstance(token, str) and len(token) > 20
            assert r_ok.json()["expires_in"] > 0
            auth = {"Authorization": f"Bearer {token}"}

            for path, body in [
                (f"/api/papers/{pid}/ask", {"question": "Layers?", "scope_type": "selection", "anchor": anc}),
                (f"/api/papers/{pid}/explain", {"anchor": anc, "level": "intro"}),
                (f"/api/papers/{pid}/translate", {"anchor": anc, "engine": "ai"}),
            ]:
                r_pass = c_mpw.post(path, json=body, headers=auth)
                assert r_pass.status_code == 202
                j = wait_for_job(c_mpw, r_pass.json()["job_id"])
                assert j["status"] == "succeeded"

            # Failed & cancelled mock ask/explain/ai-translate job retry: rejected without token, passes with token
            r_err = c_mpw.post(
                f"/api/papers/{pid}/ask",
                json={"question": "Boom [[mock:error]]", "scope_type": "selection", "anchor": anc},
                headers=auth,
            )
            j_err = wait_for_job(c_mpw, r_err.json()["job_id"])
            assert j_err["status"] == "failed"

            r_retry_no_auth = c_mpw.post(f"/api/jobs/{j_err['id']}/retry")
            assert r_retry_no_auth.status_code == 401
            assert r_retry_no_auth.json()["error"]["code"] == "LLM_PASSWORD_REQUIRED"

            r_retry_ok = c_mpw.post(f"/api/jobs/{j_err['id']}/retry", headers=auth)
            assert r_retry_ok.status_code == 202
            j_retried = wait_for_job(c_mpw, r_retry_ok.json()["job_id"])
            assert j_retried["attempt"] == 2
            assert j_retried["parent_job_id"] == j_err["id"]

            # Cancelled AI translate job retry: rejected without token, succeeds with token
            r_tr_slow = c_mpw.post(
                f"/api/papers/{pid}/translate",
                json={"anchor": dict(anc, quote=anc["quote"] + " [[mock:slow]]"), "engine": "ai"},
                headers=auth,
            )
            tr_slow_id = r_tr_slow.json()["job_id"]
            c_mpw.post(f"/api/jobs/{tr_slow_id}/cancel")
            assert c_mpw.post(f"/api/jobs/{tr_slow_id}/retry").status_code == 401
            r_tr_retry = c_mpw.post(f"/api/jobs/{tr_slow_id}/retry", headers=auth)
            assert r_tr_retry.status_code == 202

            # Switching to disabled blocks retrying an existing ask job with 403 LLM_DISABLED
            c_mpw.post(
                "/api/_test/set-provider",
                json={"provider": "openai_compat", "llm_password": ""},
            )
            r_dis_retry = c_mpw.post(f"/api/jobs/{j_err['id']}/retry", headers=auth)
            assert r_dis_retry.status_code == 403
            assert r_dis_retry.json()["error"]["code"] == "LLM_DISABLED"

        # 4. Non-mock WITH password -> requires unlock AND still enforces cloud consent
        app_cloud_pw = create_app(
            make_test_settings(
                tmp_path / "cloud_pw",
                provider="openai_compat",
                openai_base_url=stub.base_url,
                openai_api_key="stub-key",
                openai_model="stub-model",
                llm_password="cloud-secret-pw",
            )
        )
        with TestClient(app_cloud_pw) as c_cpw:
            pid, anc, _ = _setup_paper(c_cpw)
            assert c_cpw.get("/api/settings/provider").json()["llm_access"] == "password"
            auth = unlock_headers(c_cpw, "cloud-secret-pw")

            # Consent still enforced even when unlocked!
            r_nc = c_cpw.post(
                f"/api/papers/{pid}/ask",
                json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                headers=auth,
            )
            assert r_nc.status_code == 202
            j_nc = wait_for_job(c_cpw, r_nc.json()["job_id"])
            assert j_nc["status"] == "failed"
            assert j_nc["error"]["code"] == "CONSENT_DENIED"

            c_cpw.post("/api/settings/consent", json={"provider": "openai_compat", "mode": "session"})
            r_retry = c_cpw.post(f"/api/jobs/{j_nc['id']}/retry", headers=auth)
            assert r_retry.status_code == 202
            j_ok = wait_for_job(c_cpw, r_retry.json()["job_id"])
            assert j_ok["status"] == "succeeded"
    finally:
        stub.close()


def test_token_invalidation_expiry_restart_and_rate_limiting(tmp_path: Path) -> None:
    # Unit-level deterministic clock tests for expiry & throttling
    clock = [1000.0]
    mgr = LlmAccessManager(
        token_ttl_sec=60,
        max_failures=5,
        window_sec=60.0,
        lockout_sec=30.0,
        time_fn=lambda: clock[0],
    )
    s_pw = make_test_settings(tmp_path / "u1", provider="mock", llm_password="pw1", llm_token_ttl_sec=60)
    s_pw2 = make_test_settings(tmp_path / "u1", provider="mock", llm_password="pw2", llm_token_ttl_sec=60)

    tok, ttl = mgr.unlock("pw1", s_pw, "client-a")
    assert ttl == 60
    assert mgr.verify_token(tok, s_pw)["v"] == 1

    # Tampered token rejected
    tampered = tok[:-1] + ("A" if tok[-1] != "A" else "B")
    for bad_tok in (tampered, "not-a-token", "a.b.c", "."):
        try:
            mgr.verify_token(bad_tok, s_pw)
            raise AssertionError("Expected 401")
        except Exception as exc:
            assert getattr(exc, "code", None) == "LLM_PASSWORD_REQUIRED"

    # Password change invalidates existing token immediately
    try:
        mgr.verify_token(tok, s_pw2)
        raise AssertionError("Expected password change invalidation")
    except Exception as exc:
        assert getattr(exc, "code", None) == "LLM_PASSWORD_REQUIRED"

    # Explicit revoke invalidates token
    assert mgr.revoke_token(tok) is True
    try:
        mgr.verify_token(tok, s_pw)
        raise AssertionError("Expected revoked token rejection")
    except Exception as exc:
        assert getattr(exc, "code", None) == "LLM_PASSWORD_REQUIRED"

    # Expiration invalidates token
    tok2, _ = mgr.unlock("pw1", s_pw, "client-a")
    clock[0] += 61.0
    try:
        mgr.verify_token(tok2, s_pw)
        raise AssertionError("Expected expired token rejection")
    except Exception as exc:
        assert getattr(exc, "code", None) == "LLM_PASSWORD_REQUIRED"

    # Invalidate-all invalidates live tokens
    tok3, _ = mgr.unlock("pw1", s_pw, "client-a")
    mgr.invalidate_all()
    try:
        mgr.verify_token(tok3, s_pw)
        raise AssertionError("Expected invalidate_all rejection")
    except Exception as exc:
        assert getattr(exc, "code", None) == "LLM_PASSWORD_REQUIRED"

    # Failure throttling: 5 wrong attempts -> 6th attempt (even with right password) returns 429
    for _ in range(5):
        try:
            mgr.unlock("wrong", s_pw, "client-b")
            raise AssertionError("Expected 401")
        except Exception as exc:
            assert getattr(exc, "status_code", None) == 401

    try:
        mgr.unlock("pw1", s_pw, "client-b")
        raise AssertionError("Expected 429 lockout")
    except Exception as exc:
        assert getattr(exc, "status_code", None) == 429
        assert getattr(exc, "code", None) == "RATE_LIMITED"
        assert "Retry-After" in getattr(exc, "headers", {})

    # Separate client is unaffected
    tok_c, _ = mgr.unlock("pw1", s_pw, "client-c")
    assert mgr.verify_token(tok_c, s_pw)["v"] == 1

    # After lockout expires, client-b can unlock again
    clock[0] += 31.0
    tok_b, _ = mgr.unlock("pw1", s_pw, "client-b")
    assert mgr.verify_token(tok_b, s_pw)["v"] == 1

    # HTTP integration: token issued before server restart is invalid after restart + 429 over HTTP
    ensure_fixtures()
    s_http = make_test_settings(tmp_path / "http_restart", provider="mock", llm_password="http-pw")
    app1 = create_app(s_http)
    with TestClient(app1) as c1:
        pid, anc, _ = _setup_paper(c1)
        old_auth = unlock_headers(c1, "http-pw")

        # Trigger HTTP 429 throttling
        for _ in range(5):
            assert c1.post("/api/settings/unlock", json={"password": "bad"}).status_code == 401
        r_429 = c1.post("/api/settings/unlock", json={"password": "http-pw"})
        assert r_429.status_code == 429
        assert int(r_429.headers["retry-after"]) >= 1

    app2 = create_app(s_http)
    with TestClient(app2) as c2:
        r_stale = c2.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Q?", "scope_type": "selection", "anchor": anc},
            headers=old_auth,
        )
        assert r_stale.status_code == 401
        assert r_stale.json()["error"]["code"] == "LLM_PASSWORD_REQUIRED"


def test_default_mt_consent_no_fallback_retry_and_deletion_audit(
    tmp_path: Path, monkeypatch: Any
) -> None:
    ensure_fixtures()
    stub = LocalLLMStub()
    try:
        # 1) Mock mode stays offline and never requires mt_consent
        app_mock = create_app(make_test_settings(tmp_path / "mock", provider="mock"))
        with TestClient(app_mock) as c_mock:
            pid_m, anc_m, _ = _setup_paper(c_mock)
            r_m = c_mock.post(f"/api/papers/{pid_m}/translate", json={"anchor": anc_m, "engine": "default"})
            assert r_m.status_code == 202
            j_m = wait_for_job(c_mock, r_m.json()["job_id"])
            assert j_m["status"] == "succeeded"
            assert j_m["result"]["provider"] == "mock"

        # 2) Even when non-mock is disabled (no password), default MT path does NOT require LLM password
        #    but DOES require mt_consent:true, NEVER falls back to LLM, and marks external sending!
        app = create_app(
            make_test_settings(
                tmp_path / "nonmock",
                provider="openai_compat",
                openai_base_url=stub.base_url,
                openai_api_key="stub-key",
                openai_model="stub-model",
                llm_password="",
            )
        )
        with TestClient(app) as client:
            client.post("/api/settings/consent", json={"provider": "openai_compat", "mode": "always"})
            pid, anc, chapters = _setup_paper(client)
            ch_enc = next(c for c in chapters if "2.1 Encoder" in c["title"])
            paras = client.get(f"/api/papers/{pid}/paragraphs").json()["paragraphs"]
            sample_pid = paras[0]["id"]

            # Missing or false mt_consent rejected across all 4 translate scopes with 403 MT_CONSENT_REQUIRED
            for body in (
                {"anchor": anc, "engine": "default"},
                {"anchor": anc, "engine": "default", "mt_consent": False},
                {"paragraph_id": sample_pid, "engine": "default"},
                {"chapter_id": ch_enc["id"], "engine": "default"},
                {"scope": "paper", "engine": "default"},
            ):
                r_nc = client.post(f"/api/papers/{pid}/translate", json=body)
                assert r_nc.status_code == 403
                assert r_nc.json()["error"]["code"] == "MT_CONSENT_REQUIRED"

            # Retrying a default translate job whose original payload lacked mt_consent is also rejected 403
            from app.clock import now as pb_now
            from app.db import new_id

            unconsented_job_id = new_id()
            with app.state.db.write_tx() as conn:
                conn.execute(
                    """
                    INSERT INTO jobs(id, paper_id, kind, status, payload, created_at, updated_at)
                    VALUES (?, ?, 'translate', 'failed', ?, ?, ?)
                    """,
                    (
                        unconsented_job_id,
                        pid,
                        json.dumps({"mode": "selection", "anchor": anc, "engine": "default"}),
                        pb_now(),
                        pb_now(),
                    ),
                )
            r_unconsented_retry = client.post(f"/api/jobs/{unconsented_job_id}/retry")
            assert r_unconsented_retry.status_code == 403
            assert r_unconsented_retry.json()["error"]["code"] == "MT_CONSENT_REQUIRED"

            # MT fails -> selection & chapter translate with mt_consent=True fail with DEFAULT_MT_UNAVAILABLE, zero LLM stub calls!
            async def _mt_fail(*_args: Any, **_kwargs: Any) -> str | None:
                return None

            monkeypatch.setattr("app.qa.default_mt.translate_with_default_system", _mt_fail)
            stub.requests.clear()

            r_sel_fail = client.post(
                f"/api/papers/{pid}/translate",
                json={"anchor": anc, "engine": "default", "mt_consent": True},
            )
            assert r_sel_fail.status_code == 202
            j_sel_fail = wait_for_job(client, r_sel_fail.json()["job_id"])
            assert j_sel_fail["status"] == "failed"
            assert j_sel_fail["error"]["code"] == "DEFAULT_MT_UNAVAILABLE"
            assert stub.requests == []

            r_ch_fail = client.post(
                f"/api/papers/{pid}/translate",
                json={"chapter_id": ch_enc["id"], "engine": "default", "mt_consent": True},
            )
            assert r_ch_fail.status_code == 202
            j_ch_fail = wait_for_job(client, r_ch_fail.json()["job_id"])
            assert j_ch_fail["status"] == "failed"
            assert j_ch_fail["error"]["code"] == "DEFAULT_MT_UNAVAILABLE"
            assert stub.requests == []

            # MT recovers -> retrying default translate job (which recorded mt_consent=True) succeeds WITHOUT Bearer token!
            async def _mt_ok(text: str, **_kwargs: Any) -> str:
                return f"默认机翻：{text[:30]}"

            monkeypatch.setattr("app.qa.default_mt.translate_with_default_system", _mt_ok)

            r_retry_sel = client.post(f"/api/jobs/{j_sel_fail['id']}/retry")
            assert r_retry_sel.status_code == 202
            j_sel_ok = wait_for_job(client, r_retry_sel.json()["job_id"])
            assert j_sel_ok["status"] == "succeeded"
            assert j_sel_ok["result"]["provider"] == "default_mt"
            assert j_sel_ok["result"]["text"].startswith("默认机翻：")

            r_retry_ch = client.post(f"/api/jobs/{j_ch_fail['id']}/retry")
            assert r_retry_ch.status_code == 202
            j_ch_ok = wait_for_job(client, r_retry_ch.json()["job_id"])
            assert j_ch_ok["status"] == "succeeded"
            assert j_ch_ok["result"]["provider"] == "default_mt"
            assert stub.requests == []

            # External send marked on default_mt jobs; deletion truthfully reports third-party non-deletable
            with app.state.db.read_conn() as conn:
                sent_provs = {
                    r["provider"]
                    for r in conn.execute("SELECT DISTINCT provider FROM jobs WHERE sent_to_cloud = 1").fetchall()
                }
                assert sent_provs == {"default_mt"}
                tr_provs = {
                    r["provider"]
                    for r in conn.execute("SELECT DISTINCT provider FROM translations").fetchall()
                }
                assert tr_provs == {"default_mt"}

            del_prev = client.get(f"/api/papers/{pid}/delete-preview").json()
            assert del_prev["sent_to_cloud"] is True
            assert del_prev["cloud_provider"] == "default_mt"
            del_res = client.delete(f"/api/papers/{pid}").json()
            assert del_res["remote_status"] == "not_applicable"
            del_rec = client.get(f"/api/deletions/{del_res['deletion_id']}").json()["deletion"]
            assert del_rec["provider"] == "default_mt"
            assert "无法保证" in (del_rec["error_message"] or "")

        # 3) Real/fake_cloud remote deletion is NOT shadowed when default_mt was ALSO used on the same paper!
        from app.testing.fake_cloud import fake_cloud_state

        fake_cloud_state.reset()
        app_both = create_app(
            make_test_settings(tmp_path / "both", provider="fake_cloud", llm_password="both-pw")
        )
        with TestClient(app_both) as c_both:
            auth = unlock_headers(c_both, "both-pw")
            c_both.post("/api/settings/consent", json={"provider": "fake_cloud", "mode": "always"})
            pid_b, anc_b, _ = _setup_paper(c_both)

            async def _mt_ok2(text: str, **_kwargs: Any) -> str:
                return f"机翻：{text[:20]}"

            monkeypatch.setattr("app.qa.default_mt.translate_with_default_system", _mt_ok2)

            # First send via fake_cloud, then send via default_mt (more recent!)
            j_cloud = wait_for_job(
                c_both,
                c_both.post(
                    f"/api/papers/{pid_b}/ask",
                    json={"question": "Summary?", "scope_type": "paper"},
                    headers=auth,
                ).json()["job_id"],
            )
            assert j_cloud["status"] == "succeeded"

            j_mt = wait_for_job(
                c_both,
                c_both.post(
                    f"/api/papers/{pid_b}/translate",
                    json={"anchor": anc_b, "engine": "default", "mt_consent": True},
                ).json()["job_id"],
            )
            assert j_mt["status"] == "succeeded"

            c_both.post("/api/_test/fake-cloud", json={"request_status": "pending", "check_status": "confirmed"})
            prev_b = c_both.get(f"/api/papers/{pid_b}/delete-preview").json()
            assert prev_b["sent_to_cloud"] is True
            assert prev_b["cloud_provider"] == "fake_cloud"
            assert prev_b["sent_to_default_mt"] is True

            del_b = c_both.delete(f"/api/papers/{pid_b}").json()
            assert del_b["remote_status"] == "pending"
            rec_b = c_both.get(f"/api/deletions/{del_b['deletion_id']}").json()["deletion"]
            assert rec_b["provider"] == "fake_cloud"
            assert rec_b["remote_status"] == "confirmed"
            assert "无法保证" in (rec_b["error_message"] or "")
    finally:
        stub.close()


def test_translation_engine_strict_isolation_and_dedupe_keys(
    tmp_path: Path, monkeypatch: Any
) -> None:
    ensure_fixtures()
    stub = LocalLLMStub()
    try:
        app = create_app(
            make_test_settings(
                tmp_path,
                provider="openai_compat",
                openai_base_url=stub.base_url,
                openai_api_key="stub-key",
                openai_model="stub-model",
                llm_password="iso-pw",
            )
        )
        with TestClient(app) as client:
            auth = unlock_headers(client, "iso-pw")
            client.post("/api/settings/consent", json={"provider": "openai_compat", "mode": "always"})
            pid, _, chapters = _setup_paper(client)
            ch_enc = next(c for c in chapters if "2.1 Encoder" in c["title"])
            ch_intro = next(c for c in chapters if "1 Introduction" in c["title"])

            # 1) Translate 2.1 Encoder with AI only -> default engine reads/preview/PDF must remain isolated & empty
            j_ai = wait_for_job(
                client,
                client.post(
                    f"/api/papers/{pid}/translate",
                    json={"chapter_id": ch_enc["id"], "engine": "ai"},
                    headers=auth,
                ).json()["job_id"],
            )
            assert j_ai["status"] == "succeeded"

            ai_list = client.get(
                f"/api/papers/{pid}/translations",
                params={"chapter_id": ch_enc["id"], "engine": "ai"},
            ).json()
            assert ai_list["provider"] == "openai_compat"
            assert all(it["translation"] is not None for it in ai_list["items"])

            def_list = client.get(
                f"/api/papers/{pid}/translations",
                params={"chapter_id": ch_enc["id"], "engine": "default"},
            ).json()
            assert def_list["provider"] == "default_mt"
            assert all(it["translation"] is None for it in def_list["items"])

            # Legacy omitted engine keeps fallback compatibility
            legacy_list = client.get(
                f"/api/papers/{pid}/translations",
                params={"chapter_id": ch_enc["id"]},
            ).json()
            assert all(it["translation"] is not None for it in legacy_list["items"])

            # Preview counts isolated by engine
            prev_ai = client.get(
                f"/api/papers/{pid}/translate-preview",
                params={"scope": "chapter", "chapter_id": ch_enc["id"], "engine": "ai"},
            ).json()
            prev_def = client.get(
                f"/api/papers/{pid}/translate-preview",
                params={"scope": "chapter", "chapter_id": ch_enc["id"], "engine": "default"},
            ).json()
            assert prev_ai["already_translated_count"] == len(ai_list["items"])
            assert prev_def["already_translated_count"] == 0
            assert prev_def["is_cloud"] is False

            # translated-pdf isolated by engine: AI PDF has AI Chinese text, default PDF does not
            import fitz

            pdf_ai = client.get(f"/api/papers/{pid}/translated-pdf", params={"engine": "ai"})
            pdf_def = client.get(f"/api/papers/{pid}/translated-pdf", params={"engine": "default"})
            assert pdf_ai.status_code == 200 and pdf_def.status_code == 200
            with fitz.open(stream=pdf_ai.content, filetype="pdf") as d_ai:
                assert "编码器" in d_ai[4].get_text()
            with fitz.open(stream=pdf_def.content, filetype="pdf") as d_def:
                assert "编码器" not in d_def[4].get_text()

            # PATCH isolated by engine
            target_pid = ai_list["items"][0]["paragraph_id"]
            r_p_def = client.patch(
                f"/api/papers/{pid}/translations/{target_pid}",
                params={"engine": "default"},
                json={"text": "仅默认引擎手工修订译文"},
            )
            assert r_p_def.status_code == 200
            assert r_p_def.json()["translation"]["provider"] == "default_mt"

            # AI row untouched, default row updated!
            ai_after = client.get(
                f"/api/papers/{pid}/translations",
                params={"chapter_id": ch_enc["id"], "engine": "ai"},
            ).json()["items"]
            def_after = client.get(
                f"/api/papers/{pid}/translations",
                params={"chapter_id": ch_enc["id"], "engine": "default"},
            ).json()["items"]
            assert ai_after[0]["translation"]["text"] != "仅默认引擎手工修订译文"
            assert def_after[0]["translation"]["text"] == "仅默认引擎手工修订译文"
            assert def_after[1]["translation"] is None

            # 2) Dedupe keys include engine: default & ai on same chapter do NOT supersede each other!
            async def _mt_slow(text: str, **_kwargs: Any) -> str:
                import asyncio

                await asyncio.sleep(0.08)
                return f"默认译：{text[:20]}"

            monkeypatch.setattr("app.qa.default_mt.translate_with_default_system", _mt_slow)
            stub.translate_delay_sec = 0.08

            j_def_id = client.post(
                f"/api/papers/{pid}/translate",
                json={"chapter_id": ch_intro["id"], "engine": "default", "mt_consent": True},
            ).json()["job_id"]
            j_ai_id = client.post(
                f"/api/papers/{pid}/translate",
                json={"chapter_id": ch_intro["id"], "engine": "ai"},
                headers=auth,
            ).json()["job_id"]
            j_def_fin = wait_for_job(client, j_def_id)
            j_ai_fin = wait_for_job(client, j_ai_id)
            assert j_def_fin["status"] == "succeeded"
            assert j_ai_fin["status"] == "succeeded"
    finally:
        stub.close()


def test_default_mt_does_not_log_raw_query_string(caplog: Any) -> None:
    import asyncio

    import httpx

    from app.qa.default_mt import reset_default_mt_cooldown, translate_with_default_system

    reset_default_mt_cooldown()
    secret_query = "SECRET_PAPER_PARAGRAPH_QUERY_88776655"

    def _ok_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[[["默认翻译结果", secret_query]]])

    def _err_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("network unreachable", request=request)

    caplog.set_level(logging.DEBUG)
    async def _run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(_ok_handler)) as c_ok:
            res = await translate_with_default_system(secret_query, client=c_ok)
            assert res == "默认翻译结果"
        async with httpx.AsyncClient(transport=httpx.MockTransport(_err_handler)) as c_err:
            res2 = await translate_with_default_system(secret_query, client=c_err)
            assert res2 is None

    asyncio.run(_run())
    reset_default_mt_cooldown()
    assert secret_query not in caplog.text
    for rec in caplog.records:
        assert secret_query not in rec.getMessage()


def test_credentials_never_echoed_logged_or_persisted(tmp_path: Path, caplog: Any) -> None:
    ensure_fixtures()
    stub = LocalLLMStub()
    pw_sentinel = "PW-SENTINEL-NEVER-LEAK-771122"
    key_sentinel = "sk-KEY-SENTINEL-NEVER-LEAK-993344"
    try:
        settings = make_test_settings(
            tmp_path,
            provider="openai_compat",
            openai_base_url=stub.base_url,
            openai_api_key=key_sentinel,
            openai_model="stub-model",
            llm_password=pw_sentinel,
        )
        assert pw_sentinel not in repr(settings)
        assert key_sentinel not in repr(settings)

        app = create_app(settings)
        with caplog.at_level(logging.DEBUG, logger="paperbridge"):
            with TestClient(app) as client:
                pid, anc, _ = _setup_paper(client)
                client.post(
                    "/api/settings/consent",
                    json={"provider": "openai_compat", "mode": "always"},
                )

                # Failed unlock + valid unlock + ask + validation error
                client.post("/api/settings/unlock", json={"password": "wrong-attempt-value"})
                r_un = client.post("/api/settings/unlock", json={"password": pw_sentinel})
                token = r_un.json()["token"]
                auth = {"Authorization": f"Bearer {token}"}

                r_ask = client.post(
                    f"/api/papers/{pid}/ask",
                    json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                    headers=auth,
                )
                wait_for_job(client, r_ask.json()["job_id"])

                # Invalid unlock type (422 validation) must not echo raw values
                r_val = client.post("/api/settings/unlock", json={"password": {"nested": pw_sentinel}})
                assert r_val.status_code == 422
                assert pw_sentinel not in r_val.text

                assert pw_sentinel not in client.get("/api/settings/provider").text
                assert key_sentinel not in client.get("/api/settings/provider").text
                assert token not in client.get("/api/settings/provider").text
                assert pw_sentinel not in client.get("/api/health").text

        all_logs = "\n".join(rec.getMessage() for rec in caplog.records)
        assert pw_sentinel not in all_logs
        assert key_sentinel not in all_logs
        assert token not in all_logs
        assert "wrong-attempt-value" not in all_logs

        # Inspect entire SQLite file for any credential leakage
        with sqlite3.connect(str(settings.db_path)) as conn:
            tables = [
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'paragraphs_fts%'"
                ).fetchall()
            ]
            for tbl in tables:
                for row in conn.execute(f"SELECT * FROM {tbl}").fetchall():
                    row_str = json.dumps(list(row), ensure_ascii=False)
                    assert pw_sentinel not in row_str
                    assert key_sentinel not in row_str
                    assert token not in row_str
    finally:
        stub.close()


def test_schema_packaging_and_api_unknown_routes(tmp_path: Path) -> None:
    # 1. schema.sql must be declared in pyproject.toml package-data & loadable via importlib.resources
    pyproject_text = (Path(__file__).resolve().parents[1] / "pyproject.toml").read_text(encoding="utf-8")
    assert "*.sql" in pyproject_text
    assert "CREATE TABLE IF NOT EXISTS papers" in load_schema_sql()

    # 2. Unknown /api routes must return 404 JSON even when serve_static=True with SPA dist
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html><body>PaperBridge SPA</body></html>", encoding="utf-8")
    (dist / "assets" / "app.js").write_text("console.log('ok');", encoding="utf-8")

    for serve_static in (False, True):
        settings = make_test_settings(
            tmp_path / f"srv_{serve_static}",
            serve_static=serve_static,
            static_dir=dist,
        )
        app = create_app(settings)
        with TestClient(app) as client:
            for method in ("get", "post", "delete"):
                for path in ("/api", "/api/nonexistent", "/api/settings/unknown"):
                    r = getattr(client, method)(path)
                    assert r.status_code == 404, f"{method} {path} static={serve_static} -> {r.status_code}"
                    assert r.headers["content-type"].startswith("application/json")
                    assert r.json()["error"]["code"] == "NOT_FOUND"
                    assert "PaperBridge SPA" not in r.text

            r_405 = client.post("/api/health")
            assert r_405.status_code == 405
            assert r_405.json()["error"]["code"] == "METHOD_NOT_ALLOWED"

            if serve_static:
                r_root = client.get("/")
                assert r_root.status_code == 200
                assert "PaperBridge SPA" in r_root.text
                r_spa = client.get("/papers/some-id")
                assert r_spa.status_code == 200
                assert "PaperBridge SPA" in r_spa.text
                r_asset = client.get("/assets/app.js")
                assert r_asset.status_code == 200
                r_missing_asset = client.get("/assets/missing.js")
                assert r_missing_asset.status_code == 404
                assert r_missing_asset.json()["error"]["code"] == "NOT_FOUND"


def test_password_management_disabled_and_empty_password_cannot_hijack(
    tmp_path: Path, monkeypatch: Any
) -> None:
    # 1. Default PB_PASSWORD_MANAGEMENT is False; PB_PASSWORD_MANAGEMENT=1 enables it in load_settings
    monkeypatch.setenv("PB_DATA_DIR", str(tmp_path / "env_pm"))
    monkeypatch.delenv("PB_PASSWORD_MANAGEMENT", raising=False)
    assert load_settings().password_management is False
    monkeypatch.setenv("PB_PASSWORD_MANAGEMENT", "1")
    assert load_settings().password_management is True

    # 2. Disabled by default even when password IS configured
    s_disabled_flag = make_test_settings(
        tmp_path / "flag_off",
        provider="mock",
        llm_password="configured-pw",
        password_management=False,
    )
    with TestClient(create_app(s_disabled_flag)) as c_off:
        prov = c_off.get("/api/settings/provider").json()
        assert prov["llm_access"] == "password"
        assert prov["password_management"] is False
        r_put = c_off.put(
            "/api/settings/password",
            json={"current_password": "configured-pw", "new_password": "new-secret-pw"},
        )
        assert r_put.status_code == 403
        assert r_put.json()["error"]["code"] == "PASSWORD_MANAGEMENT_DISABLED"
        assert not s_disabled_flag.llm_password_file.exists()

    # 3. PB_PASSWORD_MANAGEMENT=1 but NO initial password (mock -> open, non-mock -> disabled):
    #    empty current_password MUST NOT hijack/initialize a password!
    for idx, prov_name in enumerate(("mock", "openai_compat")):
        s_empty = make_test_settings(
            tmp_path / f"empty_{idx}",
            provider=prov_name,
            openai_base_url="http://127.0.0.1:9999/v1",
            openai_api_key="stub-key",
            openai_model="stub-model",
            llm_password="",
            password_management=True,
        )
        with TestClient(create_app(s_empty)) as c_empty:
            prov = c_empty.get("/api/settings/provider").json()
            assert prov["llm_access"] == ("open" if prov_name == "mock" else "disabled")
            assert prov["password_management"] is False
            r_hijack = c_empty.put(
                "/api/settings/password",
                json={"current_password": "", "new_password": "attacker-pw-123"},
            )
            assert r_hijack.status_code == 403
            assert r_hijack.json()["error"]["code"] == "PASSWORD_MANAGEMENT_DISABLED"
            assert not s_empty.llm_password_file.exists()
            assert c_empty.get("/api/settings/provider").json()["llm_access"] == prov["llm_access"]


def test_password_change_validation_leading_zeros_persistence_restart_and_aba_invalidation(
    tmp_path: Path,
) -> None:
    ensure_fixtures()
    key_sentinel = "sk-API-KEY-MUST-STAY-INTACT-112233"
    settings = make_test_settings(
        tmp_path / "persist",
        provider="mock",
        openai_api_key=key_sentinel,
        llm_password="001234",
        password_management=True,
    )

    app1 = create_app(settings)
    with TestClient(app1) as c1:
        pid, anc, _ = _setup_paper(c1)
        prov = c1.get("/api/settings/provider").json()
        assert prov["llm_access"] == "password"
        assert prov["password_management"] is True

        tok_a1 = unlock_headers(c1, "001234")
        assert c1.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
            headers=tok_a1,
        ).status_code == 202

        # Validation failures -> 422 (length <6, >128, leading/trailing whitespace, linebreaks, same as current)
        for bad_new in (
            "12345",
            "00005",
            "a" * 129,
            " 123456",
            "123456 ",
            "\t123456",
            "123456\t",
            "      ",
            "123\n456",
            "123\r456",
            "123\r\n456",
            "123456\n",
            "\n123456",
            "123\u2028456",
            "123\u2029456",
            "001234",  # identical to current
        ):
            r_bad = c1.put(
                "/api/settings/password",
                json={"current_password": "001234", "new_password": bad_new},
            )
            assert r_bad.status_code == 422, f"Expected 422 for {bad_new!r}, got {r_bad.status_code}"
            assert r_bad.json()["error"]["code"] == "VALIDATION"

        # Non-string JSON types rejected 422
        for bad_type in (123456, None, ["001234"], {"v": "001234"}):
            r_type = c1.put(
                "/api/settings/password",
                json={"current_password": "001234", "new_password": bad_type},
            )
            assert r_type.status_code == 422

        # Wrong current_password == new_password MUST return 401 (not 422 oracle!)
        r_oracle = c1.put(
            "/api/settings/password",
            json={"current_password": "wrong1", "new_password": "wrong1"},
        )
        assert r_oracle.status_code == 401
        assert r_oracle.json()["error"]["code"] == "LLM_PASSWORD_REQUIRED"

        # Boundary: 6 chars with leading zeros ("000456") succeeds -> 204, preserves leading zeros
        r_b = c1.put(
            "/api/settings/password",
            json={"current_password": "001234", "new_password": "000456"},
        )
        assert r_b.status_code == 204
        assert r_b.text == ""
        assert "no-store" in (r_b.headers.get("cache-control") or "").lower()

        # Persisted file checks: exists, 0600 perms, scrypt hash, no plaintext
        pw_file = settings.llm_password_file
        assert pw_file.is_file()
        assert stat.S_IMODE(pw_file.stat().st_mode) == 0o600
        raw_text = pw_file.read_text(encoding="utf-8")
        parsed = json.loads(raw_text)
        assert parsed["version"] == 1
        assert parsed["algorithm"] == "scrypt"
        assert "001234" not in raw_text
        assert "000456" not in raw_text
        assert key_sentinel not in raw_text

        # Old token_a1 invalidated immediately after A -> B
        r_stale_a1 = c1.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
            headers=tok_a1,
        )
        assert r_stale_a1.status_code == 401
        assert r_stale_a1.json()["error"]["code"] == "LLM_PASSWORD_REQUIRED"

        # Leading zeros preserved: "456" and "001234" rejected, "000456" succeeds
        assert c1.post("/api/settings/unlock", json={"password": "456"}).status_code == 401
        assert c1.post("/api/settings/unlock", json={"password": "001234"}).status_code == 401
        tok_b1 = unlock_headers(c1, "000456")

        # Change back B -> A ("000456" -> "001234"): BOTH earliest tok_a1 AND tok_b1 MUST return 401!
        r_aba = c1.put(
            "/api/settings/password",
            json={"current_password": "000456", "new_password": "001234"},
        )
        assert r_aba.status_code == 204
        for stale_hdr in (tok_a1, tok_b1):
            r_ask_stale = c1.post(
                f"/api/papers/{pid}/ask",
                json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                headers=stale_hdr,
            )
            assert r_ask_stale.status_code == 401
            assert r_ask_stale.json()["error"]["code"] == "LLM_PASSWORD_REQUIRED"

        # Boundary: 128 chars succeeds, then restart with original settings (env still "001234")
        pw_128 = "0" + ("z" * 127)
        assert (
            c1.put(
                "/api/settings/password",
                json={"current_password": "001234", "new_password": pw_128},
            ).status_code
            == 204
        )
        tok_128 = unlock_headers(c1, pw_128)
        assert c1.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
            headers=tok_128,
        ).status_code == 202

    # Restart server with the exact same Settings (llm_password still "001234" from env)
    app2 = create_app(settings)
    with TestClient(app2) as c2:
        # Persisted pw_128 overrides initial env "001234" across restart, and old token is invalid
        assert c2.post("/api/settings/unlock", json={"password": "001234"}).status_code == 401
        assert (
            c2.post(
                f"/api/papers/{pid}/ask",
                json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                headers=tok_128,
            ).status_code
            == 401
        )
        tok_after_restart = unlock_headers(c2, pw_128)
        assert c2.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
            headers=tok_after_restart,
        ).status_code == 202
        # API key untouched
        assert app2.state.settings.openai_api_key == key_sentinel


def test_password_change_shared_rate_limiting_across_endpoints(tmp_path: Path) -> None:
    clock = [2000.0]
    s = make_test_settings(
        tmp_path / "throttle",
        provider="mock",
        llm_password="shared-pw-1",
        password_management=True,
        trust_proxy=True,
    )

    # Unit-level shared throttling between unlock and change_password with deterministic clock
    mgr = LlmAccessManager(
        max_failures=5,
        window_sec=60.0,
        lockout_sec=45.0,
        time_fn=lambda: clock[0],
        trust_proxy=True,
    )
    for _ in range(3):
        try:
            mgr.unlock("wrong", s, "10.0.0.1")
            raise AssertionError("Expected 401")
        except Exception as exc:
            assert getattr(exc, "status_code", None) == 401
    for _ in range(2):
        try:
            mgr.change_password("wrong", "shared-pw-2", s, "10.0.0.1")
            raise AssertionError("Expected 401")
        except Exception as exc:
            assert getattr(exc, "status_code", None) == 401

    # 6th attempt on EITHER endpoint returns 429 even with correct current password
    for fn in (
        lambda: mgr.unlock("shared-pw-1", s, "10.0.0.1"),
        lambda: mgr.change_password("shared-pw-1", "shared-pw-2", s, "10.0.0.1"),
    ):
        try:
            fn()
            raise AssertionError("Expected 429")
        except Exception as exc:
            assert getattr(exc, "status_code", None) == 429
            assert getattr(exc, "code", None) == "RATE_LIMITED"
            assert int(getattr(exc, "headers", {})["Retry-After"]) >= 1

    # Different client is unaffected; after lockout expires 10.0.0.1 recovers
    assert mgr.unlock("shared-pw-1", s, "10.0.0.2")[0]
    clock[0] += 46.0
    mgr.change_password("shared-pw-1", "shared-pw-2", s, "10.0.0.1")
    assert mgr.unlock("shared-pw-2", s, "10.0.0.1")[0]

    # HTTP integration: 3 failed change_password + 2 failed unlock -> unlock & change_password both 429
    s_http = make_test_settings(
        tmp_path / "throttle_http",
        provider="mock",
        llm_password="http-pw-1",
        password_management=True,
        trust_proxy=True,
    )
    with TestClient(create_app(s_http)) as client:
        hdr_a = {"X-Forwarded-For": "203.0.113.10"}
        hdr_b = {"X-Forwarded-For": "203.0.113.20"}
        for _ in range(3):
            r = client.put(
                "/api/settings/password",
                json={"current_password": "wrong", "new_password": "http-pw-2"},
                headers=hdr_a,
            )
            assert r.status_code == 401
        for _ in range(2):
            r = client.post("/api/settings/unlock", json={"password": "wrong"}, headers=hdr_a)
            assert r.status_code == 401

        r_lock_unlock = client.post(
            "/api/settings/unlock", json={"password": "http-pw-1"}, headers=hdr_a
        )
        assert r_lock_unlock.status_code == 429
        assert int(r_lock_unlock.headers["retry-after"]) >= 1

        r_lock_put = client.put(
            "/api/settings/password",
            json={"current_password": "http-pw-1", "new_password": "http-pw-2"},
            headers=hdr_a,
        )
        assert r_lock_put.status_code == 429
        assert int(r_lock_put.headers["retry-after"]) >= 1

        # Separate client IP still succeeds
        assert (
            client.put(
                "/api/settings/password",
                json={"current_password": "http-pw-1", "new_password": "http-pw-2"},
                headers=hdr_b,
            ).status_code
            == 204
        )


def test_corrupted_password_file_never_falls_back_and_recovers_on_admin_delete(
    tmp_path: Path,
) -> None:
    ensure_fixtures()
    settings = make_test_settings(
        tmp_path / "corrupt",
        provider="mock",
        llm_password="initial-env-pw",
        password_management=True,
    )
    with TestClient(create_app(settings)) as c1:
        pid, anc, _ = _setup_paper(c1)
        assert (
            c1.put(
                "/api/settings/password",
                json={"current_password": "initial-env-pw", "new_password": "persisted-pw-1"},
            ).status_code
            == 204
        )
        live_tok = unlock_headers(c1, "persisted-pw-1")

        # Corrupt persisted file while running
        settings.llm_password_file.write_text("{corrupted-json", encoding="utf-8")

        prov = c1.get("/api/settings/provider").json()
        assert prov["llm_access"] == "disabled"
        assert prov["password_store_corrupted"] is True
        assert prov["password_management"] is False
        assert prov["model_timeout_sec"] == settings.model_timeout_sec
        scopes_prov = c1.get(f"/api/papers/{pid}/scopes").json()["provider"]
        assert scopes_prov["ready"] is False
        assert "损坏" in scopes_prov["reason"]

        # Must NOT fall back to initial env password or open mode
        for candidate in ("initial-env-pw", "persisted-pw-1", ""):
            r_un = c1.post("/api/settings/unlock", json={"password": candidate})
            assert r_un.status_code == 403
            assert r_un.json()["error"]["code"] == "LLM_DISABLED"

        r_put = c1.put(
            "/api/settings/password",
            json={"current_password": "initial-env-pw", "new_password": "new-pw-123"},
        )
        assert r_put.status_code == 403

        r_ask = c1.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
            headers=live_tok,
        )
        assert r_ask.status_code == 403
        assert r_ask.json()["error"]["code"] == "LLM_DISABLED"

    # Also verify invalid schema/params and restart behavior without fallback
    settings.llm_password_file.write_text(
        json.dumps({"version": 1, "algorithm": "scrypt", "n": 4, "r": 8, "p": 1, "salt": "AA==", "hash": "AA=="}),
        encoding="utf-8",
    )
    with TestClient(create_app(settings)) as c2:
        assert c2.get("/api/settings/provider").json()["llm_access"] == "disabled"
        assert c2.get("/api/settings/provider").json()["password_store_corrupted"] is True
        assert c2.get("/api/settings/provider").json()["password_management"] is False
        assert c2.post("/api/settings/unlock", json={"password": "initial-env-pw"}).status_code == 403

    # Admin recovery: delete corrupted file and restart -> env password works again
    settings.llm_password_file.unlink()
    with TestClient(create_app(settings)) as c3:
        assert c3.get("/api/settings/provider").json()["llm_access"] == "password"
        assert c3.get("/api/settings/provider").json()["password_store_corrupted"] is False
        assert c3.get("/api/settings/provider").json()["password_management"] is True
        tok_rec = unlock_headers(c3, "initial-env-pw")
        assert (
            c3.post(
                f"/api/papers/{pid}/ask",
                json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                headers=tok_rec,
            ).status_code
            == 202
        )


def test_password_write_failure_preserves_previous_state_and_cleans_temp_files(
    tmp_path: Path, monkeypatch: Any, caplog: Any
) -> None:
    ensure_fixtures()
    settings = make_test_settings(
        tmp_path / "write_fail",
        provider="mock",
        llm_password="orig-pw-1",
        password_management=True,
    )
    with caplog.at_level(logging.DEBUG, logger="paperbridge"):
        with TestClient(create_app(settings)) as client:
            pid, anc, _ = _setup_paper(client)
            assert (
                client.put(
                    "/api/settings/password",
                    json={"current_password": "orig-pw-1", "new_password": "saved-pw-2"},
                ).status_code
                == 204
            )
            tok_before = unlock_headers(client, "saved-pw-2")
            before_bytes = settings.llm_password_file.read_bytes()

            def _fail_replace(_src: Any, _dst: Any) -> None:
                raise OSError(errno.ENOSPC, "No space left on device")

            monkeypatch.setattr(os, "replace", _fail_replace)
            new_fail_sentinel = "FAIL-NEW-PW-SECRET-9988"
            r_err = client.put(
                "/api/settings/password",
                json={"current_password": "saved-pw-2", "new_password": new_fail_sentinel},
            )
            assert r_err.status_code == 500
            assert r_err.json()["error"]["code"] == "PASSWORD_PERSIST_FAILED"
            assert new_fail_sentinel not in r_err.text
            assert "saved-pw-2" not in r_err.text

            # Old persisted file, old password, and existing live token all remain intact; no temp leftovers
            assert settings.llm_password_file.read_bytes() == before_bytes
            leftover_tmps = [p for p in settings.data_dir.iterdir() if p.name.endswith(".tmp")]
            assert leftover_tmps == []
            assert client.post("/api/settings/unlock", json={"password": new_fail_sentinel}).status_code == 401
            assert client.post("/api/settings/unlock", json={"password": "saved-pw-2"}).status_code == 200
            assert (
                client.post(
                    f"/api/papers/{pid}/ask",
                    json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                    headers=tok_before,
                ).status_code
                == 202
            )

    all_logs = "\n".join(rec.getMessage() for rec in caplog.records)
    assert new_fail_sentinel not in all_logs
    assert "saved-pw-2" not in all_logs


def test_concurrent_password_changes_and_no_raw_input_leaked(
    tmp_path: Path, caplog: Any
) -> None:
    cur_sentinel = "CUR-SENTINEL-CONC-111"
    cand_a = "NEW-SENTINEL-A-2222"
    cand_b = "NEW-SENTINEL-B-3333"
    bad_sentinel = "BAD-SENTINEL-\n-4444"
    settings = make_test_settings(
        tmp_path / "conc",
        provider="mock",
        llm_password=cur_sentinel,
        password_management=True,
    )

    with caplog.at_level(logging.DEBUG, logger="paperbridge"):
        with TestClient(create_app(settings)) as client:
            # Validation & malformed JSON & wrong current password leak zero raw inputs
            r_bad = client.put(
                "/api/settings/password",
                json={"current_password": cur_sentinel, "new_password": bad_sentinel},
            )
            assert r_bad.status_code == 422
            assert bad_sentinel not in r_bad.text
            assert cur_sentinel not in r_bad.text

            r_malformed = client.put(
                "/api/settings/password",
                content='{"current_password": "' + cur_sentinel + '", ',
                headers={"Content-Type": "application/json"},
            )
            assert r_malformed.status_code == 422
            assert cur_sentinel not in r_malformed.text

            def _do_change(new_pw: str) -> int:
                return client.put(
                    "/api/settings/password",
                    json={"current_password": cur_sentinel, "new_password": new_pw},
                ).status_code

            with ThreadPoolExecutor(max_workers=2) as pool:
                f1 = pool.submit(_do_change, cand_a)
                f2 = pool.submit(_do_change, cand_b)
                statuses = sorted([f1.result(), f2.result()])

            assert statuses == [204, 401]
            ok_a = client.post("/api/settings/unlock", json={"password": cand_a}).status_code == 200
            ok_b = client.post("/api/settings/unlock", json={"password": cand_b}).status_code == 200
            assert ok_a != ok_b
            assert client.post("/api/settings/unlock", json={"password": cur_sentinel}).status_code == 401

    all_logs = "\n".join(rec.getMessage() for rec in caplog.records)
    for secret in (cur_sentinel, cand_a, cand_b, bad_sentinel):
        assert secret not in all_logs
