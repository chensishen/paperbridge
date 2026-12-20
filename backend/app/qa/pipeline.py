"""End-to-end ask, explain, and selection-translate job execution pipelines (§6, §7)."""

from __future__ import annotations

import json
import logging
from typing import Any

from app.clock import now
from app.config import Settings
from app.db import Database, new_id
from app.errors import AppError
from app.jobs.manager import JobContext
from app.models.base import AnswerResult, ModelAdapter, Passage
from app.models.catalog import apply_job_model_override
from app.models.mock import get_adapter
from app.qa.evidence import verify_evidence
from app.qa.retriever import Fts5Bm25Retriever
from app.qa.scope import resolve_scope_paragraphs
from app.security import ensure_llm_enabled

logger = logging.getLogger("paperbridge.qa")


def resolve_active_provider_name(settings: Settings) -> str:
    """Return the active adapter name without throwing on incomplete cloud config."""
    try:
        return get_adapter(settings).name
    except AppError:
        return settings.provider.strip().lower() or "mock"


def resolve_translation_provider(settings: Settings, engine: str | None) -> str:
    """Resolve the storage provider name for a translation engine ('default' | 'ai' | None)."""
    if engine == "default":
        return "mock" if settings.provider.strip().lower() == "mock" else "default_mt"
    return resolve_active_provider_name(settings)


def ensure_adapter_and_consent(db: Database, settings: Settings) -> ModelAdapter:
    ensure_llm_enabled(settings)
    adapter = get_adapter(settings)
    if not adapter.configured:
        raise AppError(
            "PROVIDER_NOT_CONFIGURED",
            "尚未配置模型，请在设置中检查环境变量配置。",
            status_code=422,
        )
    if adapter.is_cloud:
        with db.read_conn() as conn:
            consent = conn.execute(
                "SELECT mode FROM provider_consents WHERE provider = ?", (adapter.name,)
            ).fetchone()
        if not consent:
            raise AppError(
                "CONSENT_DENIED",
                "尚未授权向第三方云端模型发送论文内容，请在授权确认后重试。",
                status_code=403,
            )
    return adapter


def _load_paper_glossary(db: Database, paper_id: str) -> list[tuple[str, str]]:
    with db.read_conn() as conn:
        rows = conn.execute(
            "SELECT term_en, term_zh FROM glossary_terms WHERE paper_id = ? ORDER BY created_at ASC",
            (paper_id,),
        ).fetchall()
    return [(r["term_en"], r["term_zh"]) for r in rows]


async def run_qa_job(ctx: JobContext, db: Database, settings: Settings) -> dict[str, Any]:
    """Execute an `ask` or `explain` job with retrieval, generation, and evidence verification."""
    ctx.check_cancelled()
    settings = apply_job_model_override(settings, ctx.payload)
    paper_id = ctx.paper_id
    assert paper_id is not None

    payload = ctx.payload
    kind: str = payload["kind"]  # 'ask' | 'explain'
    question: str = payload["question"]
    scope_type: str = payload["scope_type"]
    scope_label: str = payload["scope_label"]
    scope_paragraph_ids: list[str] = list(payload["scope_paragraph_ids"])
    explain_level: str | None = payload.get("explain_level")
    answer_language: str = payload.get("answer_language", "zh")

    # Secondary backend consent & configuration enforcement (§7.3, §7.4, T-41)
    adapter = ensure_adapter_and_consent(db, settings)

    # Stage 1: Retrieving
    ctx.set_progress("retrieving", "正在检索所选范围内的相关段落")
    with db.read_conn() as conn:
        if scope_paragraph_ids:
            placeholders = ",".join("?" for _ in scope_paragraph_ids)
            candidate_rows = conn.execute(
                f"SELECT * FROM paragraphs WHERE paper_id = ? AND id IN ({placeholders}) ORDER BY ord ASC",
                [paper_id, *scope_paragraph_ids],
            ).fetchall()
        else:
            candidate_rows, scope_label = resolve_scope_paragraphs(
                conn,
                paper_id,
                scope_type,
                anchor=payload.get("anchor"),
                chapter_id=payload.get("chapter_id"),
            )

        retriever = Fts5Bm25Retriever()
        passages: list[Passage] = await retriever.retrieve(
            conn=conn,
            paper_id=paper_id,
            question=question,
            scope_type=scope_type,
            candidates=candidate_rows,
            adapter=adapter,
            before_rewrite=lambda: ctx.mark_provider_call(adapter.name, adapter.is_cloud),
        )

    ctx.check_cancelled()

    # Stage 2: Generating
    if passages:
        glossary = _load_paper_glossary(db, paper_id)
        ctx.set_progress("generating", "正在生成可核验回答")
        ctx.mark_provider_call(adapter.name, adapter.is_cloud)
        ans_result = await adapter.answer(
            question=question,
            passages=passages,
            kind=kind,
            level=explain_level,
            language=answer_language,
            glossary=glossary,
        )
    else:
        ans_result = AnswerResult(
            text=(
                "No relevant text was found in the selected scope to support an answer."
                if answer_language == "en"
                else "所选范围内未找到足以支持回答的相关原文。"
            ),
            evidence=[],
        )

    ctx.check_cancelled()

    # Stage 3: Validating evidence strictly against candidate passages sent to model (§6.4)
    ctx.set_progress("validating", "正在逐字核验原文证据")
    verified_ev, support_status, dropped = verify_evidence(ans_result.evidence, passages)

    ctx.check_cancelled()

    # Persist atomically ONLY if job is still `running` (§7.1, T-34, T-36)
    answer_id = new_id()
    ts = now()
    with db.write_tx() as conn:
        jrow = conn.execute("SELECT status FROM jobs WHERE id = ?", (ctx.job_id,)).fetchone()
        if not jrow or jrow["status"] != "running":
            raise AppError("JOB_CANCELLED", "任务已取消或被新请求取代。", status_code=409)

        conn.execute(
            """
            INSERT INTO answers(
              id, paper_id, kind, question, scope_type, scope_label, scope_paragraph_ids,
              explain_level, answer_language, answer_text, support_status, dropped_evidence,
              provider, model, job_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                answer_id,
                paper_id,
                kind,
                question,
                scope_type,
                scope_label,
                json.dumps([p.paragraph_id for p in passages], ensure_ascii=False),
                explain_level if kind == "explain" else None,
                answer_language,
                ans_result.text,
                support_status,
                dropped,
                adapter.name,
                adapter.model,
                ctx.job_id,
                ts,
            ),
        )
        if verified_ev:
            conn.executemany(
                """
                INSERT INTO evidence(
                  id, answer_id, paragraph_id, page, quote, start_offset, end_offset, ord
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        new_id(),
                        answer_id,
                        ev.paragraph_id,
                        ev.page,
                        ev.quote,
                        ev.start_offset,
                        ev.end_offset,
                        ev.ord,
                    )
                    for ev in verified_ev
                ],
            )

    logger.info(
        "event=qa_completed kind=%s status=%s evidence_count=%d dropped=%d",
        kind,
        support_status,
        len(verified_ev),
        dropped,
    )
    return {"answer_id": answer_id}


async def run_selection_translate_job(
    ctx: JobContext, db: Database, settings: Settings
) -> dict[str, Any]:
    """Execute a selection-level translate job (supports default MT system or AI model)."""
    ctx.check_cancelled()
    paper_id = ctx.paper_id
    assert paper_id is not None

    anchor = ctx.payload["anchor"]
    quote_text = str(anchor.get("quote") or "")
    page_num = int(anchor.get("page") or 1)
    engine = str(ctx.payload.get("engine") or "default")
    if engine == "ai":
        settings = apply_job_model_override(settings, ctx.payload)

    ctx.set_progress("generating", "正在翻译所选文本")

    # Default translation system: direct non-AI MT for non-mock providers; NEVER fall back to LLM.
    if engine == "default" and settings.provider.strip().lower() != "mock":
        if not bool(ctx.payload.get("mt_consent")):
            raise AppError(
                "MT_CONSENT_REQUIRED",
                "使用默认机器翻译需要将文本外发至第三方公开翻译服务，请确认后再试。",
                status_code=403,
            )
        from app.qa.default_mt import translate_with_default_system

        ctx.mark_provider_call("default_mt", True)
        mt_text = await translate_with_default_system(quote_text)
        ctx.check_cancelled()
        if not mt_text:
            raise AppError(
                "DEFAULT_MT_UNAVAILABLE",
                "默认机器翻译服务暂时不可用，未自动回退至大模型。请稍后重试或手动切换 AI 翻译。",
                status_code=502,
            )
        return {
            "text": mt_text,
            "demo": False,
            "provider": "default_mt",
            "engine": "default",
            "scope_label": f"选中文本 · 第 {page_num} 页",
            "page": page_num,
            "anchor": anchor,
        }

    adapter = ensure_adapter_and_consent(db, settings)
    glossary = _load_paper_glossary(db, paper_id)

    ctx.mark_provider_call(adapter.name, adapter.is_cloud)
    translated = await adapter.translate(quote_text, glossary)
    ctx.check_cancelled()

    return {
        "text": translated,
        "demo": adapter.name == "mock",
        "provider": adapter.name,
        "model": adapter.model,
        "engine": "ai" if engine == "ai" else "default",
        "scope_label": f"选中文本 · 第 {page_num} 页",
        "page": page_num,
        "anchor": anchor,
    }
