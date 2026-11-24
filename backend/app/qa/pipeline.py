from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any

from ..clock import iso_now
from ..db import fetch_all, fetch_one, transaction
from ..errors import ERROR_MESSAGES, AppError
from ..models import build_adapter
from .evidence import validate_evidence
from .retriever import retrieve_passages

if False:  # pragma: no cover
    from ..jobs.manager import JobManager


def _consent_ok(provider: str, settings) -> bool:
    if provider == "mock":
        return True
    row = fetch_one("SELECT mode FROM provider_consents WHERE provider=?", (provider,))
    return bool(row and row["mode"] == "always")


def _session_consent(provider: str) -> bool:
    from ..api.settings import session_consents

    return provider in session_consents


async def run_answer_job(
    manager: JobManager,
    job_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    paper_id = payload["paper_id"]
    adapter = build_adapter(manager.settings)
    has_consent = _consent_ok(adapter.name, manager.settings) or _session_consent(adapter.name)
    if adapter.is_cloud and not has_consent:
        raise AppError("CONSENT_DENIED", ERROR_MESSAGES["CONSENT_DENIED"], 403)
    if adapter.is_cloud:
        from ..db import execute

        execute(
            "UPDATE jobs SET provider=?,sent_to_cloud=1 WHERE id=?",
            (adapter.name, job_id),
        )
    manager.set_stage(job_id, "retrieving", "检索原文", None, None)
    glossary_rows = fetch_all(
        "SELECT term_en, term_zh FROM glossary_terms WHERE paper_id=?",
        (paper_id,),
    )
    glossary = [(row["term_en"], row["term_zh"]) for row in glossary_rows]
    passages = await retrieve_passages(
        paper_id,
        payload["scope_paragraph_ids"],
        payload["question"],
        adapter,
        glossary,
    )
    if manager.status(job_id) != "running":
        return {}
    manager.set_stage(job_id, "generating", "生成回答", None, None)
    result = await asyncio.wait_for(
        adapter.answer(
            payload["question"],
            passages,
            payload["kind"],
            payload.get("level"),
            payload.get("answer_language", "zh"),
            glossary,
        ),
        timeout=60,
    )
    if manager.status(job_id) != "running":
        return {}
    manager.set_stage(job_id, "validating", "校验证据", None, None)
    evidence, dropped = validate_evidence(result.evidence, payload["scope_paragraph_ids"])
    support = "unsupported" if not evidence else ("partial" if dropped else "supported")
    answer_id = uuid.uuid4().hex
    now = iso_now()
    with transaction() as conn:
        if manager.status(job_id) != "running":
            return {}
        conn.execute(
            "INSERT INTO answers(id,paper_id,kind,question,scope_type,scope_label,"
            "scope_paragraph_ids,explain_level,answer_language,answer_text,support_status,"
            "dropped_evidence,provider,model,job_id,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                answer_id,
                paper_id,
                payload["kind"],
                payload["question"],
                payload["scope_type"],
                payload["scope_label"],
                json.dumps(payload["scope_paragraph_ids"]),
                payload.get("level"),
                payload.get("answer_language", "zh"),
                result.text,
                support,
                dropped,
                adapter.name,
                adapter.model,
                job_id,
                now,
            ),
        )
        for index, item in enumerate(evidence):
            conn.execute(
                "INSERT INTO evidence(id,answer_id,paragraph_id,page,quote,start_offset,"
                "end_offset,ord) VALUES(?,?,?,?,?,?,?,?)",
                (
                    uuid.uuid4().hex,
                    answer_id,
                    item.paragraph_id,
                    item.page,
                    item.quote,
                    item.start_offset,
                    item.end_offset,
                    index,
                ),
            )
    return {"answer_id": answer_id, "support_status": support}
