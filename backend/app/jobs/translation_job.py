from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any

from ..clock import iso_now
from ..db import connect, fetch_all, fetch_one
from ..errors import ERROR_MESSAGES, AppError
from ..models import build_adapter

if False:  # pragma: no cover
    from .manager import JobManager


def _consent_ok(provider: str) -> bool:
    if provider == "mock":
        return True
    row = fetch_one("SELECT mode FROM provider_consents WHERE provider=?", (provider,))
    return bool(row and row["mode"] == "always")


def _session_consent(provider: str) -> bool:
    from ..api.settings import session_consents

    return provider in session_consents


async def run_translation_job(
    manager: JobManager,
    job_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    adapter = build_adapter(manager.settings)
    if adapter.is_cloud and not _consent_ok(adapter.name) and not _session_consent(adapter.name):
        raise AppError("CONSENT_DENIED", ERROR_MESSAGES["CONSENT_DENIED"], 403)
    if adapter.is_cloud:
        from ..db import execute

        execute(
            "UPDATE jobs SET provider=?,sent_to_cloud=1 WHERE id=?",
            (adapter.name, job_id),
        )
    glossary_rows = fetch_all(
        "SELECT term_en, term_zh FROM glossary_terms WHERE paper_id=?",
        (payload["paper_id"],),
    )
    glossary = [(row["term_en"], row["term_zh"]) for row in glossary_rows]
    warnings: list[str] = []
    manager.set_stage(job_id, "generating", "翻译选中文本", None, None)
    if payload.get("mode") == "selection":
        text = await asyncio.wait_for(
            adapter.translate(payload["text"], glossary),
            timeout=60,
        )
        if manager.status(job_id) != "running":
            return {}
        return {
            "text": text,
            "demo": adapter.name == "mock",
            "provider": adapter.name,
            "scope_label": payload["scope_label"],
        }

    paper_id = payload["paper_id"]
    paragraph_ids = payload["paragraph_ids"]
    total = len(paragraph_ids)
    translated_count = 0
    skipped = 0
    existing = {
        row["paragraph_id"]
        for row in fetch_all(
            "SELECT paragraph_id FROM translations WHERE paper_id=? AND target='zh' AND provider=?",
            (paper_id, adapter.name),
        )
    }
    manager.set_stage(job_id, "translating", f"正在翻译段落 0 / {total}", 0, total)
    for index, paragraph_id in enumerate(paragraph_ids, start=1):
        if manager.status(job_id) != "running":
            break
        if paragraph_id in existing and not payload.get("force"):
            skipped += 1
            manager.set_stage(
                job_id,
                "translating",
                f"正在翻译段落 {index} / {total}",
                index,
                total,
            )
            continue
        paragraph = fetch_one(
            "SELECT * FROM paragraphs WHERE id=? AND paper_id=?",
            (paragraph_id, paper_id),
        )
        if not paragraph:
            continue
        translated = await asyncio.wait_for(
            adapter.translate(paragraph["text"], glossary),
            timeout=60,
        )
        translated = translated.strip()
        suspicious = (
            not translated
            or translated.startswith("```")
            or "**原文**" in translated
            or "**简体中文译文**" in translated
            or len(translated) > max(400, len(paragraph["text"]) * 4)
        )
        if suspicious:
            warnings.append(paragraph["id"])
            translated = paragraph["text"]
        if manager.status(job_id) != "running":
            break
        issues = []
        for term_en, term_zh in glossary:
            if term_en.lower() in paragraph["text"].lower() and term_zh not in translated:
                issues.append({"term_en": term_en, "term_zh": term_zh})
        warning = (
            "；".join(
                [
                    *(
                        f"术语未统一：{item['term_en']} → {item['term_zh']}"
                        for item in issues
                    ),
                    *(["翻译响应异常，已保留原文"] if paragraph["id"] in warnings else []),
                ]
            )
            if issues or paragraph["id"] in warnings
            else None
        )
        with connect() as conn:
            conn.execute(
                "INSERT INTO translations(id,paper_id,paragraph_id,target,text,status,warning,"
                "term_issues,provider,model,job_id,created_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?) "
                "ON CONFLICT(paragraph_id,target,provider) DO UPDATE SET "
                "text=excluded.text,status=excluded.status,warning=excluded.warning,"
                "term_issues=excluded.term_issues,model=excluded.model,job_id=excluded.job_id,"
                "created_at=excluded.created_at",
                (
                    uuid.uuid4().hex,
                    paper_id,
                    paragraph_id,
                    "zh",
                    translated,
                    "low_confidence" if issues or paragraph["id"] in warnings else "ok",
                    warning,
                    json.dumps(issues, ensure_ascii=False),
                    adapter.name,
                    adapter.model,
                    job_id,
                    iso_now(),
                ),
            )
            conn.commit()
        translated_count += 1
        manager.set_stage(
            job_id,
            "translating",
            f"正在翻译段落 {index} / {total}",
            index,
            total,
        )
    return {
        "translated": translated_count,
        "skipped": skipped,
        "fallback_to_source": len(warnings),
        "preserved_on_cancel": translated_count if manager.status(job_id) == "cancelled" else 0,
    }
