"""Tests for per-tab model discovery (GET /api/settings/models), X-PB-Model validation,
gateway resilience/sanitization, and per-job model isolation.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient

from app.main import create_app
from app.models.catalog import clear_models_cache
from tests.gen_fixtures import FIXTURES_DIR
from tests.helpers import (
    ensure_fixtures,
    import_pdf_file,
    make_test_settings,
    unlock_headers,
    wait_for_job,
)


class ModelGatewayStub:
    """Offline OpenAI-compatible gateway stub supporting /v1/models, /chat/completions, and /responses."""

    def __init__(self, models: list[Any] | None = None) -> None:
        self.models: list[Any] = (
            list(models)
            if models is not None
            else [
                "group/auto-dfmodel",
                "auto/deepseek-v4.1-flash",
                "auto/qwen3-235b",
                *[f"auto/model-{i:02d}" for i in range(1, 28)],
            ]
        )
        self.models_mode: str = "normal"
        self.chat_mode: str = "normal"  # normal | error_once
        self.chat_delay_sec: float = 0.0
        self.models_delay_sec: float = 0.0
        self.models_requests: list[dict[str, Any]] = []
        self.chat_requests: list[dict[str, Any]] = []
        self.redirect_target_hits: int = 0
        self.secret_error_token: str = "UPSTREAM-SECRET-LEAK-DO-NOT-EXPOSE"
        self.lock = threading.Lock()
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:  # noqa: N802
                headers_lower = {k.lower(): v for k, v in self.headers.items()}
                if self.path == "/redirected-secret":
                    with stub.lock:
                        stub.redirect_target_hits += 1
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b"{}")
                    return

                if self.path.endswith("/models"):
                    with stub.lock:
                        stub.models_requests.append({"path": self.path, "headers": headers_lower})
                        mode = stub.models_mode
                        delay = stub.models_delay_sec
                        models_snapshot = list(stub.models)

                    if delay > 0:
                        time.sleep(delay)

                    if mode == "redirect":
                        self.send_response(302)
                        self.send_header("Location", f"http://127.0.0.1:{stub.port}/redirected-secret")
                        self.end_headers()
                        return

                    if mode == "error_secret":
                        err_body = json.dumps(
                            {"error": {"message": f"upstream failure: {stub.secret_error_token}"}}
                        ).encode("utf-8")
                        self.send_response(500)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(err_body)))
                        self.end_headers()
                        self.wfile.write(err_body)
                        return

                    if mode == "bad_json":
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.end_headers()
                        self.wfile.write(b"{{{not-json")
                        return

                    if mode == "bad_schema":
                        body_bytes = json.dumps({"unexpected": True}).encode("utf-8")
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.end_headers()
                        self.wfile.write(body_bytes)
                        return

                    if mode == "oversized":
                        self.send_response(200)
                        self.end_headers()
                        self.wfile.write(b" " * (1024 * 1024 + 1))
                        return

                    if mode == "timeout":
                        time.sleep(0.6)

                    data_items = [
                        item if isinstance(item, dict) else {"id": item, "object": "model"}
                        for item in models_snapshot
                    ]
                    encoded = json.dumps({"object": "list", "data": data_items}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(encoded)))
                    self.end_headers()
                    self.wfile.write(encoded)
                    return

                self.send_response(404)
                self.end_headers()

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                raw_body = self.rfile.read(length).decode("utf-8") if length else "{}"
                body = json.loads(raw_body)
                headers_lower = {k.lower(): v for k, v in self.headers.items()}
                with stub.lock:
                    stub.chat_requests.append(
                        {"path": self.path, "headers": headers_lower, "body": body}
                    )
                    c_mode = stub.chat_mode
                    if c_mode == "error_once":
                        stub.chat_mode = "normal"
                    delay = stub.chat_delay_sec

                if delay > 0:
                    time.sleep(delay)

                if c_mode == "error_once":
                    self.send_response(500)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": {"message": "transient error"}}).encode())
                    return

                model_name = str(body.get("model") or "")
                if self.path.endswith("/responses"):
                    sys_prompt = str(body.get("instructions") or "")
                    user_prompt = str(body.get("input") or "")
                else:
                    msgs = body.get("messages") or []
                    sys_prompt = next(
                        (str(m.get("content") or "") for m in msgs if m.get("role") == "system"),
                        "",
                    )
                    user_prompt = next(
                        (str(m.get("content") or "") for m in msgs if m.get("role") == "user"),
                        "",
                    )

                reply_text = stub._build_reply(sys_prompt, user_prompt, model_name)
                if self.path.endswith("/responses"):
                    resp_payload = {
                        "id": "resp_1",
                        "output": [{"type": "message", "content": [{"type": "output_text", "text": reply_text}]}],
                    }
                else:
                    resp_payload = {
                        "id": "chat_1",
                        "choices": [{"index": 0, "message": {"role": "assistant", "content": reply_text}}],
                    }
                encoded = json.dumps(resp_payload, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}/v1"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def _build_reply(self, sys_prompt: str, user_prompt: str, model_name: str) -> str:
        if "extract English search keywords" in sys_prompt:
            return json.dumps({"keywords": ["encoder", "twelve", "layers", "self-attention"]})
        if "Translate the following academic English paragraph" in sys_prompt:
            return f"译文[{model_name}]：{user_prompt[:50]}"

        import re

        matches = list(
            re.finditer(
                r"\[paragraph_id=([^\s|\]]+)\s*\|\s*page=\d+\]\n([^\n]+)",
                user_prompt,
            )
        )
        chosen = next(
            (m for m in matches if len(m.group(2).strip()) >= 25),
            matches[0] if matches else None,
        )
        if not chosen:
            return json.dumps({"answer": f"[{model_name}] 未找到有效依据。", "evidence": []})
        pid = chosen.group(1)
        para_text = chosen.group(2).strip()
        quote = para_text[: min(len(para_text), 90)].strip()
        return json.dumps(
            {
                "answer": f"[{model_name}] 根据原文段落回答。",
                "evidence": [{"paragraph_id": pid, "quote": quote}],
            },
            ensure_ascii=False,
        )

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


def _setup_paper(client: TestClient) -> tuple[str, dict[str, Any], list[dict[str, Any]]]:
    _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
    pid = job["result"]["paper_id"]
    cur = client.get("/api/papers/current").json()
    anc = client.post(
        f"/api/papers/{pid}/anchors/resolve",
        json={"page": 5, "text": "The encoder stacks twelve identical layers in sequence"},
    ).json()["anchor"]
    return pid, anc, cur["chapters"]


def _count_jobs(app: Any) -> int:
    with app.state.db.read_conn() as conn:
        return int(conn.execute("SELECT COUNT(*) FROM jobs").fetchone()[0])


def test_models_endpoint_auth_and_zero_job_creation_on_unauthorized_or_invalid_id(
    tmp_path: Path,
) -> None:
    ensure_fixtures()
    clear_models_cache()
    stub = ModelGatewayStub()
    try:
        # 1. Disabled mode (non-mock without password): 403 and zero gateway hits
        app_disabled = create_app(
            make_test_settings(
                tmp_path / "disabled",
                provider="openai_compat",
                openai_base_url=stub.base_url,
                openai_api_key="dummy-gateway-key-1",
                openai_model="group/auto-dfmodel",
                llm_password="",
            )
        )
        with TestClient(app_disabled) as c_dis:
            r_dis = c_dis.get("/api/settings/models")
            assert r_dis.status_code == 403
            assert r_dis.json()["error"]["code"] == "LLM_DISABLED"
            assert len(stub.models_requests) == 0

        # 2. Password mode: unauthorized calls must fail 401 with zero gateway calls & zero jobs
        app = create_app(
            make_test_settings(
                tmp_path / "pw",
                provider="openai_compat",
                openai_base_url=stub.base_url,
                openai_api_key="dummy-gateway-key-2",
                openai_model="group/auto-dfmodel",
                llm_password="test-pw-dummy",
            )
        )
        with TestClient(app) as client:
            pid, anc, chapters = _setup_paper(client)
            ch_enc = next(c for c in chapters if "2.1 Encoder" in c["title"])
            jobs_before = _count_jobs(app)

            assert client.get("/api/settings/models").status_code == 401
            assert (
                client.get(
                    "/api/settings/models",
                    headers={"Authorization": "Bearer wrong-token"},
                ).status_code
                == 401
            )
            assert len(stub.models_requests) == 0

            # Unauthorized ask/explain/translate with X-PB-Model -> 401, zero jobs, zero /models hits
            for path, body in (
                (
                    f"/api/papers/{pid}/ask",
                    {"question": "How many layers?", "scope_type": "selection", "anchor": anc},
                ),
                (
                    f"/api/papers/{pid}/explain",
                    {"anchor": anc, "level": "intro"},
                ),
                (
                    f"/api/papers/{pid}/translate",
                    {"chapter_id": ch_enc["id"], "engine": "ai"},
                ),
            ):
                r_unauth = client.post(
                    path,
                    json=body,
                    headers={"X-PB-Model": "auto/deepseek-v4.1-flash"},
                )
                assert r_unauth.status_code == 401
            assert _count_jobs(app) == jobs_before
            assert len(stub.models_requests) == 0

            # Unlocked user with malformed or non-whitelisted X-PB-Model -> 422, zero jobs created
            auth = unlock_headers(client, "test-pw-dummy")
            invalid_ids = [
                "",
                "   ",
                "../etc/passwd",
                "group/../secret",
                "group//model",
                "group/",
                "/leading-slash",
                "has space",
                "<script>alert(1)</script>",
                "model?query=1",
                "中文模型",
                "a" * 129,
            ]
            for bad_id in invalid_ids:
                r_bad = client.post(
                    f"/api/papers/{pid}/ask",
                    json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                    headers=[*httpx.Headers(auth).raw, (b"X-PB-Model", bad_id.encode("utf-8"))],
                )
                assert r_bad.status_code == 422, f"Expected 422 for {bad_id!r}, got {r_bad.status_code}"
                assert r_bad.json()["error"]["code"] == "INVALID_MODEL"

            duplicate = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                headers=[
                    *httpx.Headers(auth).raw,
                    (b"X-PB-Model", b"auto/deepseek-v4.1-flash"),
                    (b"X-PB-Model", b"auto/qwen3-235b"),
                ],
            )
            assert duplicate.status_code == 422
            assert duplicate.json()["error"]["code"] == "INVALID_MODEL"

            # Syntax-invalid headers must not even touch gateway /models
            assert len(stub.models_requests) == 0
            assert _count_jobs(app) == jobs_before

            # Well-formed but non-whitelisted ID across ask, explain, and AI translate -> 422, zero jobs
            for path, body in (
                (
                    f"/api/papers/{pid}/ask",
                    {"question": "Layers?", "scope_type": "selection", "anchor": anc},
                ),
                (
                    f"/api/papers/{pid}/explain",
                    {"anchor": anc, "level": "academic"},
                ),
                (
                    f"/api/papers/{pid}/translate",
                    {"anchor": anc, "engine": "ai"},
                ),
            ):
                r_unknown = client.post(
                    path,
                    json=body,
                    headers={**auth, "X-PB-Model": "not-in-whitelist/model-x"},
                )
                assert r_unknown.status_code == 422
                assert r_unknown.json()["error"]["code"] == "INVALID_MODEL"

            assert _count_jobs(app) == jobs_before
            # Gateway /models queried once and cached for subsequent checks
            assert len(stub.models_requests) == 1
    finally:
        clear_models_cache()
        stub.close()


def test_gateway_models_sanitization_redirect_timeout_cache_and_error_redaction(
    tmp_path: Path, caplog: Any
) -> None:
    ensure_fixtures()
    clear_models_cache()
    api_key_sentinel = "sk-DUMMY-API-KEY-SENTINEL-12345"
    stub = ModelGatewayStub(
        models=[
            "group/auto-dfmodel",
            "auto/deepseek-v4.1-flash",
            "../traversal-attack",
            "<script>xss</script>",
            "bad model with spaces",
            "bad\nheader",
            "非ASCII模型",
            {"id": 12345},
            {"not_id": "missing"},
            "auto/qwen3-235b",
        ]
    )
    try:
        app = create_app(
            make_test_settings(
                tmp_path,
                provider="openai_compat",
                openai_base_url=stub.base_url,
                openai_api_key=api_key_sentinel,
                openai_model="group/auto-dfmodel",
                llm_password="pw-gateway-test",
                model_timeout_sec=0.2,
            )
        )
        with caplog.at_level(logging.DEBUG, logger="paperbridge"):
            with TestClient(app) as client:
                auth = unlock_headers(client, "pw-gateway-test")

                # 1. Safe-ID filtering and caching
                r1 = client.get("/api/settings/models", headers=auth)
                assert r1.status_code == 200
                assert "no-store" in (r1.headers.get("cache-control") or "").lower()
                assert r1.json() == {
                    "models": [
                        "group/auto-dfmodel",
                        "auto/deepseek-v4.1-flash",
                        "auto/qwen3-235b",
                    ],
                    "current": "group/auto-dfmodel",
                }
                # Gateway receives server API key, never client unlock token
                assert stub.models_requests[0]["headers"].get("authorization") == f"Bearer {api_key_sentinel}"

                # Cached on second call
                r2 = client.get("/api/settings/models", headers=auth)
                assert r2.status_code == 200
                assert r2.json() == r1.json()
                assert len(stub.models_requests) == 1

                # 2. Redirect rejected without following
                clear_models_cache()
                stub.models_mode = "redirect"
                r_redir = client.get("/api/settings/models", headers=auth)
                assert r_redir.status_code == 502
                assert r_redir.json()["error"]["code"] == "MODEL_ERROR"
                assert stub.redirect_target_hits == 0

                # 3. Upstream error body & API key never leaked in response or logs
                clear_models_cache()
                stub.models_mode = "error_secret"
                r_err = client.get("/api/settings/models", headers=auth)
                assert r_err.status_code == 502
                assert stub.secret_error_token not in r_err.text
                assert api_key_sentinel not in r_err.text

                # 4. Bad JSON / schema rejected cleanly
                clear_models_cache()
                stub.models_mode = "bad_json"
                assert client.get("/api/settings/models", headers=auth).status_code == 502
                clear_models_cache()
                stub.models_mode = "bad_schema"
                assert client.get("/api/settings/models", headers=auth).status_code == 502
                clear_models_cache()
                stub.models_mode = "oversized"
                assert client.get("/api/settings/models", headers=auth).status_code == 502

                # 5. Short timeout
                clear_models_cache()
                stub.models_mode = "timeout"
                r_to = client.get("/api/settings/models", headers=auth)
                assert r_to.status_code == 504
                assert r_to.json()["error"]["code"] == "MODEL_TIMEOUT"

        assert stub.secret_error_token not in caplog.text
        assert api_key_sentinel not in caplog.text
    finally:
        clear_models_cache()
        stub.close()


def test_non_dynamic_and_unconfigured_providers_make_no_network_calls(
    tmp_path: Path, monkeypatch: Any
) -> None:
    ensure_fixtures()
    clear_models_cache()

    async def _forbid_network(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("Unexpected network call in non-dynamic/unconfigured provider!")

    monkeypatch.setattr(httpx.AsyncClient, "send", _forbid_network)

    # 1. Mock provider (open mode): returns default model only, rejects unknown X-PB-Model
    app_mock = create_app(make_test_settings(tmp_path / "mock", provider="mock"))
    with TestClient(app_mock) as c_mock:
        pid, anc, _ = _setup_paper(c_mock)
        r_models = c_mock.get("/api/settings/models")
        assert r_models.status_code == 200
        assert r_models.json() == {
            "models": ["mock-deterministic-v1"],
            "current": "mock-deterministic-v1",
        }
        # Reject unknown model with 0 jobs created
        before = _count_jobs(app_mock)
        r_bad = c_mock.post(
            f"/api/papers/{pid}/ask",
            json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
            headers={"X-PB-Model": "auto/deepseek-v4.1-flash"},
        )
        assert r_bad.status_code == 422
        assert _count_jobs(app_mock) == before

        # Explicit default model or omitted header works
        for hdrs in ({}, {"X-PB-Model": "mock-deterministic-v1"}):
            r_ok = c_mock.post(
                f"/api/papers/{pid}/ask",
                json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                headers=hdrs,
            )
            assert r_ok.status_code == 202
            j = wait_for_job(c_mock, r_ok.json()["job_id"])
            assert j["status"] == "succeeded"

    # 2. Anthropic provider: non-dynamic, retains default model only
    app_anth = create_app(
        make_test_settings(
            tmp_path / "anth",
            provider="anthropic",
            anthropic_base_url="https://invalid.example.test",
            anthropic_api_key="dummy-anth-key",
            anthropic_model="claude-sonnet-4-20250514",
            llm_password="pw-anth",
        )
    )
    with TestClient(app_anth) as c_anth:
        auth = unlock_headers(c_anth, "pw-anth")
        r_anth = c_anth.get("/api/settings/models", headers=auth)
        assert r_anth.status_code == 200
        assert r_anth.json() == {
            "models": ["claude-sonnet-4-20250514"],
            "current": "claude-sonnet-4-20250514",
        }

    # 3. Unconfigured or invalid gateway URLs never touch the network.
    for index, url in enumerate(
        ("", "ftp://invalid.example.test/v1", "https://invalid.example.test/v1#")
    ):
        app_bad_url = create_app(
            make_test_settings(
                tmp_path / f"badurl-{index}",
                provider="openai_compat",
                openai_base_url=url,
                openai_api_key="dummy-key",
                openai_model="group/auto-dfmodel",
                llm_password="pw-badurl",
            )
        )
        with TestClient(app_bad_url) as c_bad:
            auth = unlock_headers(c_bad, "pw-badurl")
            assert c_bad.get("/api/settings/models", headers=auth).status_code == 422


def test_model_choice_end_to_end_ask_rewrite_explain_translate_retry_and_consent(
    tmp_path: Path,
) -> None:
    ensure_fixtures()
    clear_models_cache()
    stub = ModelGatewayStub()
    try:
        app = create_app(
            make_test_settings(
                tmp_path,
                provider="openai_compat",
                openai_base_url=stub.base_url,
                openai_api_key="dummy-key-e2e",
                openai_model="group/auto-dfmodel",
                llm_password="pw-e2e",
            )
        )
        with TestClient(app) as client:
            auth = unlock_headers(client, "pw-e2e")
            pid, anc, chapters = _setup_paper(client)
            ch_enc = next(c for c in chapters if "2.1 Encoder" in c["title"])

            # Verify /api/settings/models returns stub list and configured default
            catalog = client.get("/api/settings/models", headers=auth).json()
            assert catalog["current"] == "group/auto-dfmodel"
            assert "auto/deepseek-v4.1-flash" in catalog["models"]
            assert len(catalog["models"]) == 30

            # Cloud consent is still enforced even when X-PB-Model is valid
            r_noconsent = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": "编码器多少层？", "scope_type": "paper"},
                headers={**auth, "X-PB-Model": "auto/deepseek-v4.1-flash"},
            )
            assert r_noconsent.status_code == 202
            j_nc = wait_for_job(client, r_noconsent.json()["job_id"])
            assert j_nc["status"] == "failed"
            assert j_nc["error"]["code"] == "CONSENT_DENIED"
            assert len(stub.chat_requests) == 0

            # Grant consent
            assert (
                client.post(
                    "/api/settings/consent",
                    json={"provider": "openai_compat", "mode": "always"},
                ).status_code
                == 204
            )

            # 1) Paper-scope CJK ask with X-PB-Model -> BOTH rewrite_query and answer use selected model!
            stub.chat_requests.clear()
            r_ask = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": "编码器堆叠了多少层？", "scope_type": "paper"},
                headers={**auth, "X-PB-Model": "auto/deepseek-v4.1-flash"},
            )
            assert r_ask.status_code == 202
            j_ask = wait_for_job(client, r_ask.json()["job_id"])
            assert j_ask["status"] == "succeeded"
            assert len(stub.chat_requests) >= 2  # rewrite_query + answer
            assert all(
                req["body"]["model"] == "auto/deepseek-v4.1-flash" for req in stub.chat_requests
            )
            ans = client.get(f"/api/answers/{j_ask['result']['answer_id']}").json()["answer"]
            assert ans["model"] == "auto/deepseek-v4.1-flash"
            assert app.state.settings.openai_model == "group/auto-dfmodel"

            # 2) Explain with X-PB-Model
            stub.chat_requests.clear()
            r_exp = client.post(
                f"/api/papers/{pid}/explain",
                json={"anchor": anc, "level": "intro"},
                headers={**auth, "X-PB-Model": "auto/qwen3-235b"},
            )
            j_exp = wait_for_job(client, r_exp.json()["job_id"])
            assert j_exp["status"] == "succeeded"
            assert [r["body"]["model"] for r in stub.chat_requests] == ["auto/qwen3-235b"]
            exp_ans = client.get(f"/api/answers/{j_exp['result']['answer_id']}").json()["answer"]
            assert exp_ans["model"] == "auto/qwen3-235b"

            # 3) Selection AI translate with X-PB-Model
            stub.chat_requests.clear()
            r_sel_tr = client.post(
                f"/api/papers/{pid}/translate",
                json={"anchor": anc, "engine": "ai"},
                headers={**auth, "X-PB-Model": "auto/deepseek-v4.1-flash"},
            )
            j_sel_tr = wait_for_job(client, r_sel_tr.json()["job_id"])
            assert j_sel_tr["status"] == "succeeded"
            assert [r["body"]["model"] for r in stub.chat_requests] == ["auto/deepseek-v4.1-flash"]
            assert j_sel_tr["result"]["model"] == "auto/deepseek-v4.1-flash"

            # 4) Batch chapter AI translate with X-PB-Model
            stub.chat_requests.clear()
            r_ch_tr = client.post(
                f"/api/papers/{pid}/translate",
                json={"chapter_id": ch_enc["id"], "engine": "ai"},
                headers={**auth, "X-PB-Model": "auto/qwen3-235b"},
            )
            j_ch_tr = wait_for_job(client, r_ch_tr.json()["job_id"])
            assert j_ch_tr["status"] == "succeeded"
            assert stub.chat_requests
            assert all(r["body"]["model"] == "auto/qwen3-235b" for r in stub.chat_requests)
            tr_items = client.get(
                f"/api/papers/{pid}/translations",
                params={"chapter_id": ch_enc["id"], "engine": "ai"},
            ).json()["items"]
            assert all(it["translation"]["model"] == "auto/qwen3-235b" for it in tr_items)

            # 5) Omitted X-PB-Model keeps original default model behavior
            stub.chat_requests.clear()
            r_def_ask = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": "How many layers?", "scope_type": "selection", "anchor": anc},
                headers=auth,
            )
            j_def_ask = wait_for_job(client, r_def_ask.json()["job_id"])
            assert j_def_ask["status"] == "succeeded"
            assert [r["body"]["model"] for r in stub.chat_requests] == ["group/auto-dfmodel"]

            # 6) Retry with X-PB-Model override, unauthorized retry, and invalid X-PB-Model retry
            stub.chat_mode = "error_once"
            r_fail = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": "How many layers?", "scope_type": "selection", "anchor": anc},
                headers={**auth, "X-PB-Model": "auto/qwen3-235b"},
            )
            j_fail = wait_for_job(client, r_fail.json()["job_id"])
            assert j_fail["status"] == "failed"
            assert stub.chat_requests[-1]["body"]["model"] == "auto/qwen3-235b"

            jobs_before = _count_jobs(app)
            assert (
                client.post(
                    f"/api/jobs/{j_fail['id']}/retry",
                    headers={"X-PB-Model": "auto/deepseek-v4.1-flash"},
                ).status_code
                == 401
            )
            assert (
                client.post(
                    f"/api/jobs/{j_fail['id']}/retry",
                    headers={**auth, "X-PB-Model": "nonexistent-model"},
                ).status_code
                == 422
            )
            assert _count_jobs(app) == jobs_before

            stub.chat_requests.clear()
            r_retry_ok = client.post(
                f"/api/jobs/{j_fail['id']}/retry",
                headers={**auth, "X-PB-Model": "auto/deepseek-v4.1-flash"},
            )
            assert r_retry_ok.status_code == 202
            j_retry = wait_for_job(client, r_retry_ok.json()["job_id"])
            assert j_retry["status"] == "succeeded"
            assert [r["body"]["model"] for r in stub.chat_requests] == ["auto/deepseek-v4.1-flash"]
            retry_ans = client.get(f"/api/answers/{j_retry['result']['answer_id']}").json()["answer"]
            assert retry_ans["model"] == "auto/deepseek-v4.1-flash"

            # Another tab, or a tab reset to default, can retry without the prior override.
            for default_headers in (auth, {**auth, "X-PB-Model": "group/auto-dfmodel"}):
                stub.chat_requests.clear()
                r_default = client.post(
                    f"/api/jobs/{j_fail['id']}/retry", headers=default_headers
                )
                assert r_default.status_code == 202
                retry_default = wait_for_job(client, r_default.json()["job_id"])
                assert retry_default["status"] == "succeeded"
                assert [r["body"]["model"] for r in stub.chat_requests] == ["group/auto-dfmodel"]
    finally:
        clear_models_cache()
        stub.close()


def test_cross_job_concurrency_and_default_mt_isolation(
    tmp_path: Path, monkeypatch: Any
) -> None:
    ensure_fixtures()
    clear_models_cache()
    stub = ModelGatewayStub()
    stub.chat_delay_sec = 0.08

    async def _fake_default_mt(text: str, **_kwargs: Any) -> str:
        return f"默认机翻：{text[:30]}"

    monkeypatch.setattr("app.qa.default_mt.translate_with_default_system", _fake_default_mt)

    try:
        app = create_app(
            make_test_settings(
                tmp_path,
                provider="openai_compat",
                openai_base_url=stub.base_url,
                openai_api_key="dummy-key-iso",
                openai_model="group/auto-dfmodel",
                llm_password="pw-iso",
            )
        )
        with TestClient(app) as client:
            auth = unlock_headers(client, "pw-iso")
            client.post(
                "/api/settings/consent",
                json={"provider": "openai_compat", "mode": "always"},
            )
            pid, anc, chapters = _setup_paper(client)
            ch_intro = next(c for c in chapters if "1 Introduction" in c["title"])

            # Submit overlapping jobs with different models, default model, and default MT
            j1_id = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": "How many layers?", "scope_type": "selection", "anchor": anc},
                headers={**auth, "X-PB-Model": "auto/deepseek-v4.1-flash"},
            ).json()["job_id"]
            j2_id = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": "What does encoder stack?", "scope_type": "selection", "anchor": anc},
                headers={**auth, "X-PB-Model": "auto/qwen3-235b"},
            ).json()["job_id"]
            j3_id = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": "Explain layers?", "scope_type": "selection", "anchor": anc},
                headers=auth,
            ).json()["job_id"]
            j_mt_id = client.post(
                f"/api/papers/{pid}/translate",
                json={"chapter_id": ch_intro["id"], "engine": "default", "mt_consent": True},
                headers={"X-PB-Model": "should-be-ignored-for-default-mt"},
            ).json()["job_id"]

            j1 = wait_for_job(client, j1_id)
            j2 = wait_for_job(client, j2_id)
            j3 = wait_for_job(client, j3_id)
            j_mt = wait_for_job(client, j_mt_id)

            assert j1["status"] == "succeeded"
            assert j2["status"] == "succeeded"
            assert j3["status"] == "succeeded"
            assert j_mt["status"] == "succeeded"

            a1 = client.get(f"/api/answers/{j1['result']['answer_id']}").json()["answer"]
            a2 = client.get(f"/api/answers/{j2['result']['answer_id']}").json()["answer"]
            a3 = client.get(f"/api/answers/{j3['result']['answer_id']}").json()["answer"]

            assert a1["model"] == "auto/deepseek-v4.1-flash"
            assert "[auto/deepseek-v4.1-flash]" in a1["answer_text"]
            assert a2["model"] == "auto/qwen3-235b"
            assert "[auto/qwen3-235b]" in a2["answer_text"]
            assert a3["model"] == "group/auto-dfmodel"
            assert "[group/auto-dfmodel]" in a3["answer_text"]

            assert j_mt["result"]["provider"] == "default_mt"
            mt_items = client.get(
                f"/api/papers/{pid}/translations",
                params={"chapter_id": ch_intro["id"], "engine": "default"},
            ).json()["items"]
            assert all(it["translation"]["model"] == "default_mt" for it in mt_items)
            assert app.state.settings.openai_model == "group/auto-dfmodel"
    finally:
        clear_models_cache()
        stub.close()


def test_responses_api_format_supports_dynamic_models(tmp_path: Path) -> None:
    ensure_fixtures()
    clear_models_cache()
    stub = ModelGatewayStub()
    try:
        app = create_app(
            make_test_settings(
                tmp_path,
                provider="openai_compat",
                api_format="responses",
                openai_base_url=stub.base_url,
                openai_api_key="dummy-resp-key",
                openai_model="group/auto-dfmodel",
                llm_password="pw-resp",
            )
        )
        with TestClient(app) as client:
            auth = unlock_headers(client, "pw-resp")
            client.post(
                "/api/settings/consent",
                json={"provider": "openai_compat", "mode": "always"},
            )
            pid, anc, _ = _setup_paper(client)
            r_models = client.get("/api/settings/models", headers=auth)
            assert r_models.status_code == 200
            assert "auto/deepseek-v4.1-flash" in r_models.json()["models"]

            r_ask = client.post(
                f"/api/papers/{pid}/ask",
                json={"question": "Layers?", "scope_type": "selection", "anchor": anc},
                headers={**auth, "X-PB-Model": "auto/deepseek-v4.1-flash"},
            )
            j_ask = wait_for_job(client, r_ask.json()["job_id"])
            assert j_ask["status"] == "succeeded"
            assert stub.chat_requests[-1]["path"].endswith("/responses")
            assert stub.chat_requests[-1]["body"]["model"] == "auto/deepseek-v4.1-flash"
    finally:
        clear_models_cache()
        stub.close()
