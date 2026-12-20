"""Chapter, full-paper, and single-paragraph translation pipeline with terminology consistency checks (§9.7, §9.9, T-P1-03..08)."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

from app.clock import now
from app.config import Settings
from app.db import Database, new_id
from app.errors import AppError
from app.jobs.manager import JobContext
from app.models.catalog import apply_job_model_override
from app.qa.pipeline import ensure_adapter_and_consent
from app.qa.scope import get_chapter_subtree_ids
from app.qa.translatable import clean_translation_output, should_skip_translation

logger = logging.getLogger("paperbridge.translator")


def check_terminology_and_quality(
    source_text: str,
    translated_text: str,
    glossary: list[tuple[str, str]],
    has_formula: bool,
) -> tuple[str, str | None, list[dict[str, str]]]:
    """Check translated text against paper glossary and formula/quality heuristics (§9.7).

    Returns (status, warning_str, term_issues).
    """
    term_issues: list[dict[str, str]] = []
    warnings: list[str] = []

    for term_en, term_zh in glossary:
        en_clean = term_en.strip()
        zh_clean = term_zh.strip()
        if not en_clean or not zh_clean:
            continue
        # Word-boundary case-insensitive match supporting hyphenated and multi-word terms
        pattern = re.compile(rf"(?<![A-Za-z0-9]){re.escape(en_clean)}(?![A-Za-z0-9])", re.IGNORECASE)
        if pattern.search(source_text) and zh_clean not in translated_text:
            msg = f"术语未统一：{en_clean} → {zh_clean}"
            term_issues.append(
                {
                    "term_en": en_clean,
                    "term_zh": zh_clean,
                    "message": msg,
                }
            )
            warnings.append(msg)

    status = "ok"
    if term_issues:
        status = "low_confidence"
    if has_formula:
        status = "low_confidence"
        warnings.append("包含公式，译文可能不准确")
    if len(source_text.strip()) >= 30 and len(translated_text.strip()) < 4:
        status = "low_confidence"
        warnings.append("译文内容偏短，请核对原文")

    warning_str = "；".join(warnings) if warnings else None
    return status, warning_str, term_issues


def select_preferred_translations(
    tr_rows: list[Any], active_provider: str
) -> dict[str, Any]:
    """Pick each paragraph's translation, preferring `active_provider` and falling back to most recent."""
    tr_by_pid: dict[str, Any] = {}
    for tr in tr_rows:
        pid = tr["paragraph_id"]
        if pid not in tr_by_pid or (
            tr["provider"] == active_provider and tr_by_pid[pid]["provider"] != active_provider
        ):
            tr_by_pid[pid] = tr
    return tr_by_pid


def _record_cancelled_preserved(
    db: Database,
    job_id: str,
    preserved_count: int,
    translated_count: int,
    skipped_count: int,
    total: int,
) -> None:
    """Persist preserved-paragraph count & message on a cancelled batch translate job (T-P1-07)."""
    msg = f"已取消，已保留 {preserved_count} 段已完成的译文"
    result_payload = {
        "preserved_count": preserved_count,
        "translated_count": translated_count,
        "skipped_count": skipped_count,
        "total": total,
        "message": msg,
    }
    with db.write_tx() as conn:
        conn.execute(
            """
            UPDATE jobs
               SET progress_text = ?,
                   result_json = ?,
                   updated_at = ?
             WHERE id = ? AND status = 'cancelled'
            """,
            (msg, json.dumps(result_payload, ensure_ascii=False), now(), job_id),
        )


async def run_batch_translate_job(
    ctx: JobContext, db: Database, settings: Settings
) -> dict[str, Any]:
    """Execute chapter, full-paper, or single-paragraph translation with incremental writes."""
    ctx.check_cancelled()
    paper_id = ctx.paper_id
    assert paper_id is not None

    mode = str(ctx.payload.get("mode") or "chapter")
    chapter_id = ctx.payload.get("chapter_id")
    paragraph_id = ctx.payload.get("paragraph_id")
    force = bool(ctx.payload.get("force", False))
    engine = str(ctx.payload.get("engine") or "default")
    use_default_mt = engine == "default" and settings.provider.strip().lower() != "mock"
    if engine == "ai":
        settings = apply_job_model_override(settings, ctx.payload)
    if use_default_mt:
        if not bool(ctx.payload.get("mt_consent")):
            raise AppError(
                "MT_CONSENT_REQUIRED",
                "使用默认机器翻译需要将文本外发至第三方公开翻译服务，请确认后再试。",
                status_code=403,
            )
        adapter = None
        active_provider = "default_mt"
        default_model: str | None = "default_mt"
        is_cloud_call = False
    else:
        # Secondary backend consent & provider check (only when using AI / mock adapter)
        adapter = ensure_adapter_and_consent(db, settings)
        active_provider = adapter.name
        default_model = adapter.model
        is_cloud_call = adapter.is_cloud

    with db.read_conn() as conn:
        glossary_rows = conn.execute(
            "SELECT term_en, term_zh FROM glossary_terms WHERE paper_id = ? ORDER BY created_at ASC",
            (paper_id,),
        ).fetchall()
        glossary = [(r["term_en"], r["term_zh"]) for r in glossary_rows]

        if mode == "paragraph":
            if not paragraph_id:
                raise AppError("VALIDATION", "单段翻译缺少段落编号。", status_code=422)
            target_rows = conn.execute(
                "SELECT * FROM paragraphs WHERE paper_id = ? AND id = ?",
                (paper_id, paragraph_id),
            ).fetchall()
        elif mode == "chapter":
            if not chapter_id:
                raise AppError("VALIDATION", "章节翻译缺少章节编号。", status_code=422)
            subtree = get_chapter_subtree_ids(conn, paper_id, str(chapter_id))
            if not subtree:
                raise AppError("SCOPE_UNAVAILABLE", "未找到指定章节。", status_code=422)
            placeholders = ",".join("?" for _ in subtree)
            target_rows = conn.execute(
                f"""
                SELECT * FROM paragraphs
                 WHERE paper_id = ? AND chapter_id IN ({placeholders}) AND kind != 'reference'
                 ORDER BY ord ASC
                """,
                [paper_id, *subtree],
            ).fetchall()
        elif mode == "paper":
            # §9.7: translate in chapter order, skipping reference paragraphs
            target_rows = conn.execute(
                """
                SELECT p.*
                  FROM paragraphs p
                  JOIN chapters c ON c.id = p.chapter_id
                 WHERE p.paper_id = ? AND p.kind != 'reference'
                 ORDER BY c.ord ASC, p.ord ASC
                """,
                (paper_id,),
            ).fetchall()
        else:
            raise AppError("VALIDATION", f"不支持的翻译模式：{mode}", status_code=422)

        existing_rows = conn.execute(
            """
            SELECT paragraph_id FROM translations
             WHERE paper_id = ? AND target = 'zh' AND provider = ?
            """,
            (paper_id, active_provider),
        ).fetchall()
        existing_pids = {r["paragraph_id"] for r in existing_rows}

    # Filter out non-translatable blocks (formulas, charts/tables, URLs, emails, author metadata) in batch modes
    if mode in ("chapter", "paper") and not settings.test_hooks:
        filtered_rows = [
            r
            for r in target_rows
            if not should_skip_translation(
                str(r["text"]),
                kind=str(r["kind"]),
                page=int(r["page"]),
                has_formula=bool(r["has_formula"]),
            )
        ]
        if filtered_rows:
            target_rows = filtered_rows

    total = len(target_rows)
    if total == 0:
        raise AppError("SCOPE_UNAVAILABLE", "所选范围内没有可翻译的正文段落。", status_code=422)

    processed = 0
    translated_now = 0
    skipped = 0
    marked_provider = False
    ctx.set_progress("translating", f"正在翻译段落 0 / {total}", 0, total)

    # Use concurrent workers in normal mode (up to 8x faster); keep serial under test_hooks for deterministic cancel timing
    if settings.test_hooks:
        concurrency = 1
    else:
        concurrency = 8

    sem = asyncio.Semaphore(concurrency)
    progress_lock = asyncio.Lock()

    mt_client = None
    if use_default_mt:
        import httpx

        mt_client = httpx.AsyncClient(
            timeout=1.6,
            follow_redirects=True,
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=12),
        )

    async def _translate_one(row: Any) -> None:
        nonlocal processed, translated_now, skipped, marked_provider
        if ctx.is_cancelled():
            raise asyncio.CancelledError(f"Translation job {ctx.job_id} cancelled")

        pid = row["id"]
        if not force and pid in existing_pids:
            async with progress_lock:
                skipped += 1
                processed += 1
                ctx.set_progress(
                    "translating",
                    f"正在翻译段落 {processed} / {total}（已跳过已有译文）",
                    processed,
                    total,
                )
            return

        async with sem:
            if ctx.is_cancelled():
                raise asyncio.CancelledError(f"Translation job {ctx.job_id} cancelled")

            used_model = default_model
            if use_default_mt:
                from app.qa.default_mt import translate_with_default_system

                if not marked_provider:
                    marked_provider = True
                    ctx.mark_provider_call("default_mt", True)
                mt_zh = await translate_with_default_system(str(row["text"]), client=mt_client)
                if mt_zh is None:
                    raise AppError(
                        "DEFAULT_MT_UNAVAILABLE",
                        "默认机器翻译服务暂时不可用，未自动回退至大模型。请稍后重试或手动切换 AI 翻译。",
                        status_code=502,
                    )
                if not mt_zh.strip():
                    async with progress_lock:
                        skipped += 1
                        processed += 1
                        ctx.set_progress(
                            "translating",
                            f"正在翻译段落 {processed} / {total}",
                            processed,
                            total,
                        )
                    return
                zh_text = mt_zh.strip()
                used_model = "default_mt"
            else:
                assert adapter is not None
                if not marked_provider:
                    marked_provider = True
                    ctx.mark_provider_call(active_provider, is_cloud_call)
                raw_zh = await adapter.translate(str(row["text"]), glossary)
                cleaned_zh = clean_translation_output(str(row["text"]), raw_zh)
                # If LLM produced meta-complaint/refusal on a non-prose snippet, skip storing noisy text
                if cleaned_zh is None and not settings.test_hooks:
                    async with progress_lock:
                        skipped += 1
                        processed += 1
                        ctx.set_progress(
                            "translating",
                            f"正在翻译段落 {processed} / {total}",
                            processed,
                            total,
                        )
                    return
                zh_text = cleaned_zh or raw_zh.strip()

            if ctx.is_cancelled():
                raise asyncio.CancelledError(f"Translation job {ctx.job_id} cancelled after model")

            status, warning_str, term_issues = check_terminology_and_quality(
                source_text=str(row["text"]),
                translated_text=zh_text,
                glossary=glossary,
                has_formula=bool(row["has_formula"]),
            )
            ts = now()
            with db.write_tx() as conn:
                # §7.1 / T-P1-06: never write if job was superseded or cancelled!
                jrow = conn.execute(
                    "SELECT status FROM jobs WHERE id = ?", (ctx.job_id,)
                ).fetchone()
                if not jrow or jrow["status"] != "running":
                    raise asyncio.CancelledError(
                        f"Translation job {ctx.job_id} no longer running ({jrow['status'] if jrow else 'gone'})"
                    )

                conn.execute(
                    """
                    INSERT INTO translations(
                      id, paper_id, paragraph_id, target, text, status, warning, term_issues,
                      provider, model, job_id, created_at
                    ) VALUES (?, ?, ?, 'zh', ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(paragraph_id, target, provider) DO UPDATE SET
                      text = excluded.text,
                      status = excluded.status,
                      warning = excluded.warning,
                      term_issues = excluded.term_issues,
                      model = excluded.model,
                      job_id = excluded.job_id,
                      created_at = excluded.created_at
                    """,
                    (
                        new_id(),
                        paper_id,
                        pid,
                        zh_text,
                        status,
                        warning_str,
                        json.dumps(term_issues, ensure_ascii=False),
                        active_provider,
                        used_model,
                        ctx.job_id,
                        ts,
                    ),
                )

            async with progress_lock:
                existing_pids.add(pid)
                translated_now += 1
                processed += 1
                ctx.set_progress(
                    "translating", f"正在翻译段落 {processed} / {total}", processed, total
                )

    try:
        if concurrency == 1:
            for row in target_rows:
                await _translate_one(row)
        else:
            tasks = [asyncio.create_task(_translate_one(row)) for row in target_rows]
            try:
                await asyncio.gather(*tasks)
            except BaseException:
                for t in tasks:
                    if not t.done():
                        t.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                raise
    except asyncio.CancelledError:
        _record_cancelled_preserved(
            db, ctx.job_id, translated_now + skipped, translated_now, skipped, total
        )
        raise
    finally:
        if mt_client is not None:
            await mt_client.aclose()

    logger.info(
        "event=batch_translate_completed mode=%s total=%d translated=%d skipped=%d",
        mode,
        total,
        translated_now,
        skipped,
    )
    return {
        "mode": mode,
        "chapter_id": chapter_id,
        "paragraph_id": paragraph_id,
        "total": total,
        "translated_count": translated_now,
        "skipped_count": skipped,
        "preserved_count": translated_now + skipped,
        "provider": active_provider,
    }
