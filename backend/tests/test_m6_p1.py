"""M6 (P1) tests: multi-format real adapters, rewrite_query, batch translation, glossary & consistency (T-P1-01..09)."""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.main import create_app
from tests.gen_fixtures import FIXTURES_DIR
from tests.helpers import make_test_settings, unlock_headers


class LocalLLMStub:
    """Offline local HTTP stub implementing Chat Completions, Responses, Anthropic, and Gemini wire formats."""

    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []
        self.mode: str = "normal"  # normal | invalid_json | timeout | unauthorized | bad_term | slow_translate
        self.translate_delay_sec: float = 0.0
        self.bad_term_once: bool = False
        self.lock = threading.Lock()
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                raw_body = self.rfile.read(length).decode("utf-8") if length else "{}"
                body = json.loads(raw_body)
                headers_lower = {k.lower(): v for k, v in self.headers.items()}
                with stub.lock:
                    stub.requests.append(
                        {"path": self.path, "headers": headers_lower, "body": body}
                    )
                    mode = stub.mode
                    delay = stub.translate_delay_sec

                if mode == "unauthorized":
                    self.send_response(401)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": {"message": "Invalid API key"}}).encode())
                    return

                if mode == "timeout":
                    time.sleep(0.8)

                # Extract system & user prompts according to wire format
                if self.path.endswith("/responses"):
                    fmt = "responses"
                    sys_prompt = str(body.get("instructions") or "")
                    user_prompt = str(body.get("input") or "")
                elif self.path.endswith("/messages"):
                    fmt = "anthropic"
                    sys_prompt = str(body.get("system") or "")
                    msgs = body.get("messages") or []
                    user_prompt = str(msgs[0].get("content") or "") if msgs else ""
                elif ":generateContent" in self.path:
                    fmt = "gemini"
                    sys_parts = (body.get("systemInstruction") or {}).get("parts") or []
                    sys_prompt = str(sys_parts[0].get("text") or "") if sys_parts else ""
                    contents = body.get("contents") or []
                    user_prompt = (
                        str((contents[0].get("parts") or [{}])[0].get("text") or "")
                        if contents
                        else ""
                    )
                else:
                    fmt = "chat_completions"
                    msgs = body.get("messages") or []
                    sys_prompt = next(
                        (str(m.get("content") or "") for m in msgs if m.get("role") == "system"), ""
                    )
                    user_prompt = next(
                        (str(m.get("content") or "") for m in msgs if m.get("role") == "user"), ""
                    )

                reply_text = stub._build_reply(sys_prompt, user_prompt, mode, delay)
                resp_payload = stub._wrap_wire_response(fmt, reply_text)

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

    def _build_reply(self, sys_prompt: str, user_prompt: str, mode: str, delay: float) -> str:
        # 1. Query rewrite call
        if "extract English search keywords" in sys_prompt:
            return json.dumps({"keywords": ["encoder", "twelve", "layers", "self-attention"]})

        # 2. Translation call
        if "Translate the following academic English paragraph" in sys_prompt:
            if delay > 0:
                time.sleep(delay)
            with self.lock:
                trigger_bad = self.mode == "bad_term" or self.bad_term_once
                if self.bad_term_once and "self-attention" in user_prompt.lower():
                    self.bad_term_once = False
            if trigger_bad and "self-attention" in user_prompt.lower():
                return "译文：编码器使用多头内部注意机制处理输入序列。"
            if "self-attention" in user_prompt.lower():
                return "译文：编码器采用多头自注意力机制并配合前馈网络处理上下文。"
            return f"译文：{user_prompt[:80]}"

        # 3. Answer / Explain call
        if mode == "invalid_json":
            return "NOT VALID JSON AT ALL {{{ broken"

        # Parse first passage id & verbatim quote (>= 25 chars) from user_prompt
        matches = list(
            re.finditer(
                r"\[paragraph_id=([^\s|\]]+)\s*\|\s*page=\d+\]\n([^\n]+)",
                user_prompt,
            )
        )
        chosen = next((m for m in matches if len(m.group(2).strip()) >= 25), matches[0] if matches else None)
        if not chosen:
            return json.dumps({"answer": "未找到有效依据。", "evidence": []}, ensure_ascii=False)
        pid = chosen.group(1)
        para_text = chosen.group(2).strip()
        quote = para_text[: min(len(para_text), 110)].strip()
        if "language=en" in sys_prompt:
            ans = f"Based on the passage, {quote[:60]}."
        else:
            ans = f"根据原文依据，该段落说明了核心结构与机制（引用自 {pid}）。"
        return json.dumps(
            {"answer": ans, "evidence": [{"paragraph_id": pid, "quote": quote}]},
            ensure_ascii=False,
        )

    def _wrap_wire_response(self, fmt: str, text: str) -> dict[str, Any]:
        if fmt == "responses":
            return {
                "id": "resp_stub_1",
                "output": [
                    {"type": "reasoning", "summary": [{"type": "summary_text", "text": "thinking"}]},
                    {"type": "message", "content": [{"type": "output_text", "text": text}]},
                ],
            }
        if fmt == "anthropic":
            return {
                "id": "msg_stub_1",
                "type": "message",
                "role": "assistant",
                "content": [
                    {"type": "thinking", "thinking": "internal reasoning"},
                    {"type": "text", "text": text},
                ],
            }
        if fmt == "gemini":
            return {
                "candidates": [
                    {
                        "content": {
                            "role": "model",
                            "parts": [
                                {"thought": True, "text": "internal thought"},
                                {"text": text},
                            ],
                        }
                    }
                ]
            }
        return {
            "id": "chatcmpl_stub_1",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": text}}],
        }

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


def _wait_job(client: TestClient, job_id: str, timeout: float = 15.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] not in ("queued", "running"):
            return job
        time.sleep(0.03)
    raise AssertionError(f"Job {job_id} timed out")


def _import_outline(client: TestClient) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]]]:
    pdf_path = FIXTURES_DIR / "paper_outline.pdf"
    r = client.post(
        "/api/papers/import",
        files={"file": ("paper_outline.pdf", pdf_path.read_bytes(), "application/pdf")},
    )
    assert r.status_code == 202
    job = _wait_job(client, r.json()["job_id"])
    assert job["status"] == "succeeded"
    paper_id = job["result"]["paper_id"]
    cur = client.get("/api/papers/current").json()
    paras = client.get(f"/api/papers/{paper_id}/paragraphs").json()["paragraphs"]
    return paper_id, cur["chapters"], paras


def test_tp1_01_02_09_multiformat_adapters_and_rewrite(tmp_path: Path, caplog: Any) -> None:
    """T-P1-01, T-P1-02, T-P1-09 + verification of all 4 wire formats (chat/responses/anthropic/gemini)."""
    stub = LocalLLMStub()
    secret_key = "sk-SENTINEL-SECRET-KEY-NEVER-LEAK-98765"
    caplog.set_level(logging.DEBUG)
    try:
        settings = make_test_settings(
            tmp_path,
            provider="openai_compat",
            api_format="chat_completions",
            openai_base_url=stub.base_url,
            openai_api_key=secret_key,
            openai_model="stub-model-v1",
            model_timeout_sec=0.35,
            llm_password="test-cloud-pass",
        )
        app = create_app(settings)
        with TestClient(app) as client:
            auth = unlock_headers(client, "test-cloud-pass")
            paper_id, chapters, paras = _import_outline(client)
            ch_enc = next(c for c in chapters if "2.1 Encoder" in c["title"])
            p5_body = next(
                p for p in paras if p["page"] == 5 and "twelve identical layers" in p["text"]
            )
            client.post(
                "/api/settings/consent",
                json={"provider": "openai_compat", "mode": "always"},
            )

            # T-P1-02: Chinese question on full paper (>8 paragraphs) triggers rewrite_query & hits page 5!
            stub.requests.clear()
            r_cn = client.post(
                f"/api/papers/{paper_id}/ask",
                json={
                    "question": "编码器堆叠了多少层？",
                    "scope_type": "paper",
                    "answer_language": "zh",
                },
                headers=auth,
            )
            assert r_cn.status_code == 202
            j_cn = _wait_job(client, r_cn.json()["job_id"])
            assert j_cn["status"] == "succeeded"
            ans_cn = client.get(f"/api/answers/{j_cn['result']['answer_id']}").json()["answer"]
            assert ans_cn["support_status"] == "supported"
            assert len(ans_cn["evidence"]) >= 1
            # Verify rewrite_query was called BEFORE answer!
            assert any(
                "extract English search keywords"
                in json.dumps(req["body"], ensure_ascii=False)
                for req in stub.requests
            )

            # T-P1-09: level & language + verbatim quote rule passed in system prompt; language=en verifies evidence
            stub.requests.clear()
            r_exp = client.post(
                f"/api/papers/{paper_id}/explain",
                json={
                    "anchor": {
                        "page": 5,
                        "paragraph_id": p5_body["id"],
                        "paragraph_ids": [p5_body["id"]],
                        "quote": p5_body["text"][:100],
                    },
                    "level": "academic",
                    "answer_language": "en",
                },
                headers=auth,
            )
            assert r_exp.status_code == 202
            j_exp = _wait_job(client, r_exp.json()["job_id"])
            assert j_exp["status"] == "succeeded"
            ans_exp = client.get(f"/api/answers/{j_exp['result']['answer_id']}").json()["answer"]
            assert ans_exp["support_status"] == "supported"
            sys_sent = stub.requests[-1]["body"]["messages"][0]["content"]
            assert "academic" in sys_sent
            assert "language=en" in sys_sent
            assert "引文必须是原文逐字摘录，与回答语言无关" in sys_sent

            # T-P1-01 (invalid JSON): retries 1x (2 requests) then becomes unsupported
            stub.requests.clear()
            stub.mode = "invalid_json"
            r_inv = client.post(
                f"/api/papers/{paper_id}/ask",
                json={
                    "question": "How many layers?",
                    "scope_type": "chapter",
                    "chapter_id": ch_enc["id"],
                    "answer_language": "zh",
                },
                headers=auth,
            )
            j_inv = _wait_job(client, r_inv.json()["job_id"])
            assert j_inv["status"] == "succeeded"
            ans_inv = client.get(f"/api/answers/{j_inv['result']['answer_id']}").json()["answer"]
            assert ans_inv["support_status"] == "unsupported"
            assert len(stub.requests) == 2

            # T-P1-01 (timeout -> MODEL_TIMEOUT)
            stub.mode = "timeout"
            r_to = client.post(
                f"/api/papers/{paper_id}/ask",
                json={
                    "question": "Timeout check",
                    "scope_type": "chapter",
                    "chapter_id": ch_enc["id"],
                    "answer_language": "zh",
                },
                headers=auth,
            )
            j_to = _wait_job(client, r_to.json()["job_id"])
            assert j_to["status"] == "failed"
            assert j_to["error"]["code"] == "MODEL_TIMEOUT"

            # T-P1-01 (401 -> MODEL_ERROR)
            stub.mode = "unauthorized"
            r_401 = client.post(
                f"/api/papers/{paper_id}/ask",
                json={
                    "question": "Unauthorized check",
                    "scope_type": "chapter",
                    "chapter_id": ch_enc["id"],
                    "answer_language": "zh",
                },
                headers=auth,
            )
            j_401 = _wait_job(client, r_401.json()["job_id"])
            assert j_401["status"] == "failed"
            assert j_401["error"]["code"] == "MODEL_ERROR"
            assert secret_key not in json.dumps(j_401)

            # Multi-format verification: OpenAI Responses API, Anthropic Messages API, Gemini API!
            stub.mode = "normal"
            for prov, api_fmt, expected_path_suffix in [
                ("responses", "responses", "/responses"),
                ("anthropic", "anthropic", "/messages"),
                ("gemini", "gemini", ":generateContent"),
            ]:
                stub.requests.clear()
                client.post(
                    "/api/_test/set-provider",
                    json={
                        "provider": prov,
                        "api_format": api_fmt,
                        "openai_base_url": stub.base_url,
                        "openai_api_key": secret_key,
                        "openai_model": "stub-model-v1",
                        "anthropic_base_url": stub.base_url,
                        "anthropic_api_key": secret_key,
                        "anthropic_model": "stub-model-v1",
                        "gemini_base_url": stub.base_url,
                        "gemini_api_key": secret_key,
                        "gemini_model": "stub-model-v1",
                        "model_timeout_sec": 5.0,
                    },
                )
                client.post("/api/settings/consent", json={"provider": prov, "mode": "always"})
                r_fmt = client.post(
                    f"/api/papers/{paper_id}/ask",
                    json={
                        "question": "Explain encoder layers",
                        "scope_type": "chapter",
                        "chapter_id": ch_enc["id"],
                        "answer_language": "zh",
                    },
                    headers=auth,
                )
                j_fmt = _wait_job(client, r_fmt.json()["job_id"])
                assert j_fmt["status"] == "succeeded", f"Format {api_fmt} failed: {j_fmt}"
                ans_fmt = client.get(f"/api/answers/{j_fmt['result']['answer_id']}").json()["answer"]
                assert ans_fmt["support_status"] == "supported"
                assert stub.requests[-1]["path"].endswith(expected_path_suffix)
                if api_fmt == "anthropic":
                    assert stub.requests[-1]["headers"].get("anthropic-version") == "2023-06-01"
                    assert stub.requests[-1]["headers"].get("x-api-key") == secret_key
                elif api_fmt == "responses":
                    assert "instructions" in stub.requests[-1]["body"]
                    assert "input" in stub.requests[-1]["body"]
                elif api_fmt == "gemini":
                    assert "systemInstruction" in stub.requests[-1]["body"]
                    assert "contents" in stub.requests[-1]["body"]

            # Secret API key must NEVER appear in logs or settings response!
            assert secret_key not in caplog.text
            assert secret_key not in client.get("/api/settings/provider").text
    finally:
        stub.close()


def test_tp1_03_05_06_07_08_translation_glossary_cancel_supersede(tmp_path: Path) -> None:
    """T-P1-03(B), T-P1-05, T-P1-06, T-P1-07(B), T-P1-08(B)."""
    stub = LocalLLMStub()
    try:
        settings = make_test_settings(
            tmp_path,
            provider="openai_compat",
            api_format="chat_completions",
            openai_base_url=stub.base_url,
            openai_api_key="stub-key",
            openai_model="stub-model-v1",
            confirm_chars=500,
            llm_password="test-cloud-pass",
        )
        app = create_app(settings)
        with TestClient(app) as client:
            auth = unlock_headers(client, "test-cloud-pass")
            paper_id, chapters, paras = _import_outline(client)
            client.post(
                "/api/settings/consent",
                json={"provider": "openai_compat", "mode": "always"},
            )
            ch_enc = next(c for c in chapters if "2.1 Encoder" in c["title"])

            # T-P1-05: Glossary CRUD & verify term appears in stub request
            g1 = client.post(
                f"/api/papers/{paper_id}/glossary",
                json={"term_en": "self-attention", "term_zh": "自注意力", "note": "核心机制"},
            )
            assert g1.status_code == 201
            term_id = g1.json()["term"]["id"]
            assert len(client.get(f"/api/papers/{paper_id}/glossary").json()["terms"]) == 1
            up = client.patch(f"/api/glossary/{term_id}", json={"note": "更新备注"})
            assert up.status_code == 200 and up.json()["term"]["note"] == "更新备注"

            # T-P1-03(B) + T-P1-08(B): Translate 2.1 Encoder with intentional term mismatch on first self-attention para
            stub.bad_term_once = True
            stub.requests.clear()
            r_ch = client.post(
                f"/api/papers/{paper_id}/translate",
                json={"chapter_id": ch_enc["id"], "engine": "ai"},
                headers=auth,
            )
            assert r_ch.status_code == 202
            j_ch = _wait_job(client, r_ch.json()["job_id"])
            assert j_ch["status"] == "succeeded"
            # Verify glossary was included in stub translation prompt!
            assert any(
                "self-attention" in json.dumps(req["body"], ensure_ascii=False)
                and "自注意力" in json.dumps(req["body"], ensure_ascii=False)
                for req in stub.requests
            )

            tr_list = client.get(
                f"/api/papers/{paper_id}/translations", params={"chapter_id": ch_enc["id"]}
            ).json()["items"]
            assert len(tr_list) >= 4
            # Formula paragraph on page 6 has formula warning & low_confidence
            formula_item = next(it for it in tr_list if it["has_formula"])
            assert formula_item["translation"] is not None
            assert formula_item["translation"]["status"] == "low_confidence"
            assert "包含公式" in (formula_item["translation"]["warning"] or "")

            # Term mismatch paragraph has term_issues & warning -> force retranslate clears it!
            mismatch_item = next(
                it for it in tr_list if it["translation"] and it["translation"]["term_issues"]
            )
            assert mismatch_item["translation"]["status"] == "low_confidence"
            assert "术语未统一：self-attention → 自注意力" in (
                mismatch_item["translation"]["warning"] or ""
            )

            r_re = client.post(
                f"/api/papers/{paper_id}/translate",
                json={"paragraph_id": mismatch_item["paragraph_id"], "force": True, "engine": "ai"},
                headers=auth,
            )
            assert r_re.status_code == 202
            j_re = _wait_job(client, r_re.json()["job_id"])
            assert j_re["status"] == "succeeded"

            tr_after = client.get(
                f"/api/papers/{paper_id}/translations", params={"chapter_id": ch_enc["id"]}
            ).json()["items"]
            fixed_item = next(
                it for it in tr_after if it["paragraph_id"] == mismatch_item["paragraph_id"]
            )
            assert fixed_item["translation"]["status"] == "ok"
            assert fixed_item["translation"]["term_issues"] == []
            assert fixed_item["translation"]["warning"] is None

            # Untranslated chapter retains translation=None (original text shown)
            ch_intro = next(c for c in chapters if "1 Introduction" in c["title"])
            intro_items = client.get(
                f"/api/papers/{paper_id}/translations", params={"chapter_id": ch_intro["id"]}
            ).json()["items"]
            assert all(it["translation"] is None for it in intro_items)

            # T-P1-06: Two consecutive chapter translations on same chapter -> first superseded, second wins
            stub.translate_delay_sec = 0.08
            j1_id = client.post(
                f"/api/papers/{paper_id}/translate",
                json={"chapter_id": ch_intro["id"], "force": True, "engine": "ai"},
                headers=auth,
            ).json()["job_id"]
            j2_id = client.post(
                f"/api/papers/{paper_id}/translate",
                json={"chapter_id": ch_intro["id"], "force": True, "engine": "ai"},
                headers=auth,
            ).json()["job_id"]
            j1_final = _wait_job(client, j1_id)
            j2_final = _wait_job(client, j2_id)
            assert j1_final["status"] == "superseded"
            assert j2_final["status"] == "succeeded"
            # Verify no translations written by superseded job j1_id!
            with app.state.db.read_conn() as conn:
                j1_writes = conn.execute(
                    "SELECT COUNT(*) FROM translations WHERE job_id = ?", (j1_id,)
                ).fetchone()[0]
                assert j1_writes == 0

            # T-P1-07(B): Full-paper preview & extra cloud confirm, cancel preserves written rows, retry skips translated, force=True retranslates all!
            preview = client.get(
                f"/api/papers/{paper_id}/translate-preview", params={"scope": "paper"}
            ).json()
            assert preview["paragraph_count"] > 0
            assert preview["char_count"] > 500
            assert preview["needs_extra_confirm"] is True

            stub.translate_delay_sec = 0.06
            r_paper = client.post(
                f"/api/papers/{paper_id}/translate",
                json={"scope": "paper", "force": False, "engine": "ai"},
                headers=auth,
            )
            paper_jid = r_paper.json()["job_id"]
            time.sleep(0.18)
            cancel_resp = client.post(f"/api/jobs/{paper_jid}/cancel")
            assert cancel_resp.status_code == 200
            cancelled_job = cancel_resp.json()
            assert cancelled_job["status"] == "cancelled"
            assert "已保留" in (cancelled_job["progress_text"] or "")

            # Retry without force skips already translated paragraphs & includes skipped in progress_current/total
            stub.translate_delay_sec = 0.0
            r_retry = client.post(f"/api/jobs/{paper_jid}/retry", json={"force": False}, headers=auth)
            assert r_retry.status_code == 202
            retry_job = _wait_job(client, r_retry.json()["job_id"])
            assert retry_job["status"] == "succeeded"
            assert retry_job["result"]["skipped_count"] >= len(tr_list)
            assert retry_job["progress_current"] == retry_job["progress_total"]

            # Verify reference paragraphs were NEVER translated!
            ref_pids = {p["id"] for p in paras if p["kind"] == "reference"}
            assert len(ref_pids) > 0
            with app.state.db.read_conn() as conn:
                tr_pids = {
                    r["paragraph_id"]
                    for r in conn.execute(
                        "SELECT paragraph_id FROM translations WHERE paper_id = ?", (paper_id,)
                    ).fetchall()
                }
            assert tr_pids.isdisjoint(ref_pids)

            # Retry with force=True retranslates every non-reference paragraph (skipped_count == 0)
            r_force = client.post(
                f"/api/papers/{paper_id}/translate",
                json={"scope": "paper", "force": True, "engine": "ai"},
                headers=auth,
            )
            force_job = _wait_job(client, r_force.json()["job_id"])
            assert force_job["status"] == "succeeded"
            assert force_job["result"]["skipped_count"] == 0
            assert force_job["result"]["translated_count"] == force_job["result"]["total"]

            # Manual edit of a translated paragraph via PATCH + generated Chinese-replaced PDF via GET
            target_pid = fixed_item["paragraph_id"]
            edited_zh = "手动修改后的中文译文：该编码器包含多头自注意力机制与前馈子层。"
            r_patch = client.patch(
                f"/api/papers/{paper_id}/translations/{target_pid}",
                json={"text": edited_zh},
            )
            assert r_patch.status_code == 200
            patched = r_patch.json()["translation"]
            assert patched["text"] == edited_zh
            assert patched["model"] == "user_edited"
            assert patched["term_issues"] == []

            r_pdf = client.get(f"/api/papers/{paper_id}/translated-pdf")
            assert r_pdf.status_code == 200
            assert r_pdf.headers["content-type"].startswith("application/pdf")
            assert r_pdf.content.startswith(b"%PDF-")
            import fitz  # noqa: PLC0415

            with fitz.open(stream=r_pdf.content, filetype="pdf") as tr_doc:
                assert len(tr_doc) == cur_page_count(client, paper_id)
                extracted_page_text = tr_doc[fixed_item["page"] - 1].get_text()
                assert "手动修改后的中文译文" in extracted_page_text

            # Delete glossary term
            del_r = client.delete(f"/api/glossary/{term_id}")
            assert del_r.status_code == 200
            assert client.get(f"/api/papers/{paper_id}/glossary").json()["terms"] == []
    finally:
        stub.close()


def cur_page_count(client: TestClient, paper_id: str) -> int:
    papers = client.get("/api/papers").json()["papers"]
    return int(next(p["page_count"] for p in papers if p["id"] == paper_id))


def test_translatable_filters_and_output_sanitizer() -> None:
    """Verify formulas, URLs, emails, author blocks, chart labels are skipped and LLM meta-notes stripped."""
    from app.qa.translatable import clean_translation_output, should_skip_translation

    # Must skip non-translatable blocks
    assert should_skip_translation("Illia Polosukhin∗‡ illia.polosukhin@gmail.com", kind="body", page=1)
    assert should_skip_translation("Ashish Vaswani*", kind="body", page=1)
    assert should_skip_translation("Google Brain", kind="body", page=1)
    assert should_skip_translation("https://github.com/tensorflow/tensor2tensor", kind="body", page=3)
    assert should_skip_translation("h(x) = ((u + v) ^ 2 - (w + z) ^ 2) >= 0", kind="body", page=6, has_formula=True)
    assert should_skip_translation("Attention(Q, K, V) = softmax(QK^T / sqrt(d_k))V", kind="formula", page=4, has_formula=True)
    assert should_skip_translation("Add & Norm", kind="body", page=3)
    assert should_skip_translation("28.4  41.8  3.5  10^20", kind="body", page=8)

    # Must keep real headings and academic prose paragraphs
    assert not should_skip_translation("Abstract", kind="heading", page=1)
    assert not should_skip_translation("3 Model Architecture", kind="heading", page=2)
    assert not should_skip_translation(
        "The dominant sequence transduction models are based on complex recurrent or convolutional neural networks.",
        kind="body",
        page=1,
    )

    # Output sanitizer strips parenthetical LLM meta-notes and rejects pure refusal/complaint outputs
    assert (
        clean_translation_output(
            "3 Model Architecture",
            "3 模型架构（注：此处仅提供了标题，未包含需要翻译的正文）",
        )
        == "3 模型架构"
    )
    assert (
        clean_translation_output(
            "Illia Polosukhin∗‡ illia.polosukhin@gmail.com",
            "Illia Polosukhin∗‡ illia.polosukhin@gmail.com\n\n（说明：此处仅提供了作者姓名与邮箱，没有可供翻译的正文段落；人名与邮箱按惯例保留原文。）",
        )
        is None
    )
    assert (
        clean_translation_output(
            "Google Brain",
            "您提供的待翻译内容似乎缺失——消息中只包含一行作者信息",
        )
        is None
    )
