"""Ask, Explain, Selection Translate, and Answers endpoints (§8, §8.1)."""

from __future__ import annotations

import json
import sqlite3
from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.db import Database
from app.errors import AppError
from app.pdf.normalize import normalize_text, text_sha256
from app.qa.scope import resolve_scope_paragraphs

router = APIRouter(prefix="/api", tags=["qa"])


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    scope_type: Literal["selection", "chapter", "paper"]
    anchor: dict[str, Any] | None = None
    chapter_id: str | None = None
    answer_language: Literal["zh", "en"] = "zh"


class ExplainRequest(BaseModel):
    anchor: dict[str, Any]
    level: Literal["intro", "academic"] = "intro"
    answer_language: Literal["zh", "en"] = "zh"


class TranslateRequest(BaseModel):
    anchor: dict[str, Any] | None = None
    chapter_id: str | None = None
    scope: Literal["paper"] | None = None
    force: bool = False


def _serialize_answer(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    ev_rows = conn.execute(
        """
        SELECT e.id, e.paragraph_id, e.page, e.quote, e.start_offset, e.end_offset, e.ord, p.bboxes
          FROM evidence e
          JOIN paragraphs p ON p.id = e.paragraph_id
         WHERE e.answer_id = ?
         ORDER BY e.ord ASC
        """,
        (row["id"],),
    ).fetchall()
    return {
        "id": row["id"],
        "paper_id": row["paper_id"],
        "kind": row["kind"],
        "question": row["question"],
        "scope_type": row["scope_type"],
        "scope_label": row["scope_label"],
        "scope_paragraph_ids": json.loads(row["scope_paragraph_ids"]),
        "explain_level": row["explain_level"],
        "answer_language": row["answer_language"],
        "answer_text": row["answer_text"],
        "support_status": row["support_status"],
        "dropped_evidence": int(row["dropped_evidence"]),
        "provider": row["provider"],
        "model": row["model"],
        "demo": row["provider"] == "mock",
        "job_id": row["job_id"],
        "created_at": row["created_at"],
        "evidence": [
            {
                "id": er["id"],
                "paragraph_id": er["paragraph_id"],
                "page": int(er["page"]),
                "quote": er["quote"],
                "start_offset": int(er["start_offset"]),
                "end_offset": int(er["end_offset"]),
                "ord": int(er["ord"]),
                "bboxes": json.loads(er["bboxes"]),
            }
            for er in ev_rows
        ],
    }


@router.post("/papers/{paper_id}/ask", status_code=202)
async def ask_question(
    paper_id: str,
    payload: AskRequest,
    request: Request,
) -> dict[str, Any]:
    db: Database = request.app.state.db
    job_manager = request.app.state.job_manager

    if payload.scope_type == "selection" and not payload.anchor:
        raise AppError(
            "SCOPE_UNAVAILABLE",
            "请先在原文中选择文本。",
            status_code=422,
            details={"reason": "请先在原文中选择文本"},
        )
    if payload.scope_type == "chapter" and not payload.chapter_id:
        raise AppError(
            "SCOPE_UNAVAILABLE",
            "当前章节没有可用正文。",
            status_code=422,
            details={"reason": "当前章节没有可用正文"},
        )

    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        cand_rows, scope_label = resolve_scope_paragraphs(
            conn,
            paper_id=paper_id,
            scope_type=payload.scope_type,
            anchor=payload.anchor,
            chapter_id=payload.chapter_id,
        )
        scope_pids = [r["id"] for r in cand_rows]

    # Ask has NO dedupe_key so consecutive asks never supersede each other (§7.1, T-37)
    job_id = job_manager.submit(
        kind="ask",
        paper_id=paper_id,
        payload={
            "kind": "ask",
            "question": payload.question.strip(),
            "scope_type": payload.scope_type,
            "scope_label": scope_label,
            "scope_paragraph_ids": scope_pids,
            "anchor": payload.anchor,
            "chapter_id": payload.chapter_id,
            "answer_language": payload.answer_language,
        },
        dedupe_key=None,
    )
    return {"job_id": job_id}


@router.post("/papers/{paper_id}/explain", status_code=202)
async def explain_selection(
    paper_id: str,
    payload: ExplainRequest,
    request: Request,
) -> dict[str, Any]:
    db: Database = request.app.state.db
    job_manager = request.app.state.job_manager

    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        cand_rows, scope_label = resolve_scope_paragraphs(
            conn,
            paper_id=paper_id,
            scope_type="selection",
            anchor=payload.anchor,
        )
        scope_pids = [r["id"] for r in cand_rows]

    anchor_hash = payload.anchor.get("text_hash") or text_sha256(
        normalize_text(str(payload.anchor.get("quote") or ""))
    )
    # §7.1: dedupe_key distinguishes level & language so intro vs academic do NOT supersede each other!
    dedupe_key = f"explain:{paper_id}:{anchor_hash}:{payload.level}:{payload.answer_language}"
    job_id = job_manager.submit(
        kind="explain",
        paper_id=paper_id,
        payload={
            "kind": "explain",
            "question": "解释所选文本",
            "scope_type": "selection",
            "scope_label": scope_label,
            "scope_paragraph_ids": scope_pids,
            "anchor": payload.anchor,
            "explain_level": payload.level,
            "answer_language": payload.answer_language,
        },
        dedupe_key=dedupe_key,
    )
    return {"job_id": job_id}


@router.post("/papers/{paper_id}/translate", status_code=202)
async def translate_endpoint(
    paper_id: str,
    payload: TranslateRequest,
    request: Request,
) -> dict[str, Any]:
    db: Database = request.app.state.db
    job_manager = request.app.state.job_manager

    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)

    modes = sum(
        1 for x in (payload.anchor is not None, payload.chapter_id is not None, payload.scope == "paper") if x
    )
    if modes != 1:
        raise AppError(
            "VALIDATION",
            "翻译请求须在 anchor、chapter_id、scope='paper' 中三选一。",
            status_code=422,
        )

    if payload.anchor is not None:
        quote_str = str(payload.anchor.get("quote") or "").strip()
        if not quote_str:
            raise AppError("VALIDATION", "选区翻译缺少原文引文。", status_code=422)
        t_hash = payload.anchor.get("text_hash") or text_sha256(normalize_text(quote_str))
        dedupe_key = f"translate:{paper_id}:{t_hash}"
        job_id = job_manager.submit(
            kind="translate",
            paper_id=paper_id,
            payload={
                "mode": "selection",
                "anchor": payload.anchor,
            },
            dedupe_key=dedupe_key,
        )
        return {"job_id": job_id}

    if payload.chapter_id is not None:
        dedupe_key = f"translate:{paper_id}:{payload.chapter_id}:zh"
        job_id = job_manager.submit(
            kind="translate",
            paper_id=paper_id,
            payload={
                "mode": "chapter",
                "chapter_id": payload.chapter_id,
                "force": payload.force,
            },
            dedupe_key=dedupe_key,
        )
        return {"job_id": job_id}

    dedupe_key = f"translate:{paper_id}:paper:zh"
    job_id = job_manager.submit(
        kind="translate",
        paper_id=paper_id,
        payload={
            "mode": "paper",
            "force": payload.force,
        },
        dedupe_key=dedupe_key,
    )
    return {"job_id": job_id}


@router.get("/papers/{paper_id}/answers")
async def list_answers(paper_id: str, request: Request) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        rows = conn.execute(
            "SELECT * FROM answers WHERE paper_id = ? ORDER BY rowid DESC",
            (paper_id,),
        ).fetchall()
        answers = [_serialize_answer(conn, r) for r in rows]
    return {"answers": answers}


@router.get("/answers/{answer_id}")
async def get_answer(answer_id: str, request: Request) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        row = conn.execute("SELECT * FROM answers WHERE id = ?", (answer_id,)).fetchone()
        if not row:
            raise AppError("ANSWER_NOT_FOUND", "未找到指定的回答记录。", status_code=404)
        return {"answer": _serialize_answer(conn, row)}
