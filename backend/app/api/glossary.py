"""Paper terminology glossary CRUD endpoints (§8, §9.7, T-P1-05, T-P1-08)."""

from __future__ import annotations

import sqlite3
from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.clock import now
from app.db import Database, new_id
from app.errors import AppError

router = APIRouter(prefix="/api", tags=["glossary"])


class CreateGlossaryRequest(BaseModel):
    term_en: str = Field(min_length=1, max_length=200)
    term_zh: str = Field(min_length=1, max_length=200)
    note: str | None = Field(default=None, max_length=500)


class UpdateGlossaryRequest(BaseModel):
    term_en: str | None = Field(default=None, min_length=1, max_length=200)
    term_zh: str | None = Field(default=None, min_length=1, max_length=200)
    note: str | None = Field(default=None, max_length=500)


def _serialize_term(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "paper_id": row["paper_id"],
        "term_en": row["term_en"],
        "term_zh": row["term_zh"],
        "note": row["note"],
        "created_at": row["created_at"],
    }


@router.get("/papers/{paper_id}/glossary")
async def list_glossary(paper_id: str, request: Request) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        rows = conn.execute(
            "SELECT * FROM glossary_terms WHERE paper_id = ? ORDER BY created_at ASC, rowid ASC",
            (paper_id,),
        ).fetchall()
    return {"terms": [_serialize_term(r) for r in rows]}


@router.post("/papers/{paper_id}/glossary", status_code=201)
async def create_glossary_term(
    paper_id: str, payload: CreateGlossaryRequest, request: Request
) -> dict[str, Any]:
    db: Database = request.app.state.db
    term_en = payload.term_en.strip()
    term_zh = payload.term_zh.strip()
    note = payload.note.strip() if payload.note else None
    if not term_en or not term_zh:
        raise AppError("VALIDATION", "英文术语与中文译名均不能为空。", status_code=422)

    term_id = new_id()
    ts = now()
    try:
        with db.write_tx() as conn:
            paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
            if not paper:
                raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
            conn.execute(
                """
                INSERT INTO glossary_terms(id, paper_id, term_en, term_zh, note, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (term_id, paper_id, term_en, term_zh, note, ts),
            )
            row = conn.execute("SELECT * FROM glossary_terms WHERE id = ?", (term_id,)).fetchone()
    except sqlite3.IntegrityError as exc:
        raise AppError(
            "TERM_EXISTS",
            f"术语“{term_en}”已存在于当前论文术语表中，请直接编辑原条目。",
            status_code=409,
        ) from exc

    assert row is not None
    return {"term": _serialize_term(row)}


@router.patch("/glossary/{term_id}")
async def update_glossary_term(
    term_id: str, payload: UpdateGlossaryRequest, request: Request
) -> dict[str, Any]:
    db: Database = request.app.state.db
    try:
        with db.write_tx() as conn:
            existing = conn.execute(
                "SELECT * FROM glossary_terms WHERE id = ?", (term_id,)
            ).fetchone()
            if not existing:
                raise AppError("TERM_NOT_FOUND", "未找到指定的术语条目。", status_code=404)
            new_en = payload.term_en.strip() if payload.term_en is not None else existing["term_en"]
            new_zh = payload.term_zh.strip() if payload.term_zh is not None else existing["term_zh"]
            new_note = payload.note.strip() if payload.note is not None else existing["note"]
            if not new_en or not new_zh:
                raise AppError("VALIDATION", "英文术语与中文译名均不能为空。", status_code=422)
            conn.execute(
                "UPDATE glossary_terms SET term_en = ?, term_zh = ?, note = ? WHERE id = ?",
                (new_en, new_zh, new_note, term_id),
            )
            row = conn.execute("SELECT * FROM glossary_terms WHERE id = ?", (term_id,)).fetchone()
    except sqlite3.IntegrityError as exc:
        raise AppError(
            "TERM_EXISTS",
            "该英文术语已存在于术语表中。",
            status_code=409,
        ) from exc
    assert row is not None
    return {"term": _serialize_term(row)}


@router.delete("/glossary/{term_id}")
async def delete_glossary_term(term_id: str, request: Request) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.write_tx() as conn:
        cur = conn.execute("DELETE FROM glossary_terms WHERE id = ?", (term_id,))
        if cur.rowcount == 0:
            raise AppError("TERM_NOT_FOUND", "未找到指定的术语条目。", status_code=404)
    return {"deleted": True, "id": term_id}
