"""Notes CRUD and Markdown export endpoints (§8, §8.1, §9.8, §10, §10.1)."""

from __future__ import annotations

import json
import sqlite3
from typing import Any
from urllib.parse import quote as url_quote

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app.clock import now
from app.db import Database, new_id
from app.errors import AppError
from app.export.markdown import render_notes_markdown
from app.pdf.anchors import relocate_anchor

router = APIRouter(prefix="/api", tags=["notes"])


class AssistMetaInput(BaseModel):
    scope_type: str | None = None
    scope_label: str | None = None
    level: str | None = None
    language: str | None = None
    provider: str | None = None
    demo: bool = False


class CreateNoteRequest(BaseModel):
    anchor: dict[str, Any]
    assist_text: str | None = None
    assist_kind: str | None = None
    assist_ref: str | None = None
    assist_meta: AssistMetaInput | None = None
    annotation: str = Field(default="", max_length=5000)


class PatchNoteRequest(BaseModel):
    # Strictly forbid modifying quote, assist_text, or assist_* fields (§8.1, T-18, T-63)
    model_config = ConfigDict(extra="forbid")

    annotation: str = Field(max_length=5000)


def _serialize_note(
    conn: sqlite3.Connection,
    row: sqlite3.Row,
    chapters_by_id: dict[str, str],
) -> dict[str, Any]:
    anchor = json.loads(row["anchor"]) if row["anchor"] else {}
    rel = relocate_anchor(conn, row["paper_id"], anchor)
    anchor_valid = bool(rel.get("valid"))
    ch_id = rel.get("chapter_id") if anchor_valid else None
    ch_title = chapters_by_id.get(ch_id, "") if ch_id else ""

    return {
        "id": row["id"],
        "paper_id": row["paper_id"],
        "page": int(row["page"]),
        "paragraph_id": row["paragraph_id"],
        "anchor": anchor,
        "anchor_valid": anchor_valid,
        "chapter_title": ch_title,
        "relocated_bboxes": rel.get("bboxes", []) if anchor_valid else [],
        "quote": row["quote"],
        "assist_text": row["assist_text"],
        "assist_kind": row["assist_kind"],
        "assist_ref": row["assist_ref"],
        "assist_scope_type": row["assist_scope_type"],
        "assist_scope_label": row["assist_scope_label"],
        "assist_level": row["assist_level"],
        "assist_language": row["assist_language"],
        "assist_provider": row["assist_provider"],
        "assist_demo": bool(row["assist_demo"]),
        "annotation": row["annotation"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


@router.get("/papers/{paper_id}/notes")
async def list_notes(paper_id: str, request: Request) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        chapters_by_id = {
            r["id"]: r["title"]
            for r in conn.execute("SELECT id, title FROM chapters WHERE paper_id = ?", (paper_id,)).fetchall()
        }
        rows = conn.execute(
            "SELECT * FROM notes WHERE paper_id = ? ORDER BY page ASC, created_at ASC",
            (paper_id,),
        ).fetchall()
        notes = [_serialize_note(conn, r, chapters_by_id) for r in rows]
    return {"notes": notes}


@router.post("/papers/{paper_id}/notes", status_code=201)
async def create_note(
    paper_id: str,
    payload: CreateNoteRequest,
    request: Request,
) -> dict[str, Any]:
    db: Database = request.app.state.db
    anchor = payload.anchor
    quote_str = str(anchor.get("quote") or "").strip()
    if not quote_str:
        raise AppError("VALIDATION", "笔记锚点缺少原文引文。", status_code=422)
    try:
        page_num = int(anchor.get("page") or 0)
    except (TypeError, ValueError) as exc:
        raise AppError("VALIDATION", "笔记锚点页码不合法。", status_code=422) from exc
    if page_num < 1:
        raise AppError("VALIDATION", "笔记锚点页码须为正整数。", status_code=422)

    paragraph_id = anchor.get("paragraph_id")

    with db.write_tx() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)

        assist_text: str | None = None
        assist_kind: str | None = None
        assist_ref: str | None = None
        assist_scope_type: str | None = None
        assist_scope_label: str | None = None
        assist_level: str | None = None
        assist_language: str | None = None
        assist_provider: str | None = None
        assist_demo: int = 0

        if payload.assist_ref:
            # Rule R36 & §8.1: ALWAYS copy assist fields from `answers` table, ignoring client values!
            ans = conn.execute(
                "SELECT * FROM answers WHERE id = ? AND paper_id = ?",
                (payload.assist_ref, paper_id),
            ).fetchone()
            if not ans:
                raise AppError("VALIDATION", "指定的来源回答不存在。", status_code=422)
            assist_ref = ans["id"]
            assist_text = ans["answer_text"]
            assist_kind = "explain" if ans["kind"] == "explain" else "answer"
            assist_scope_type = ans["scope_type"]
            assist_scope_label = ans["scope_label"]
            assist_level = ans["explain_level"] if ans["kind"] == "explain" else None
            assist_language = ans["answer_language"]
            assist_provider = ans["provider"]
            assist_demo = 1 if ans["provider"] == "mock" else 0
        elif payload.assist_text is not None and payload.assist_text.strip():
            # Without assist_ref, only selection translation is permitted (§8.1)
            if payload.assist_kind != "translation":
                raise AppError(
                    "VALIDATION",
                    "无来源回答引用时仅支持保存选区翻译作为辅助内容（assist_kind 须为 translation）。",
                    status_code=422,
                )
            meta = payload.assist_meta or AssistMetaInput()
            assist_text = payload.assist_text
            assist_kind = "translation"
            assist_ref = None
            assist_scope_type = meta.scope_type or "selection"
            assist_scope_label = meta.scope_label or f"选中文本 · 第 {page_num} 页"
            assist_level = None
            assist_language = "zh"
            assist_provider = meta.provider or "mock"
            assist_demo = 1 if (meta.demo or assist_provider == "mock") else 0

        note_id = new_id()
        ts = now()
        conn.execute(
            """
            INSERT INTO notes(
              id, paper_id, page, paragraph_id, anchor, quote,
              assist_text, assist_kind, assist_ref,
              assist_scope_type, assist_scope_label, assist_level, assist_language,
              assist_provider, assist_demo, annotation, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                note_id,
                paper_id,
                page_num,
                paragraph_id,
                json.dumps(anchor, ensure_ascii=False),
                quote_str,
                assist_text,
                assist_kind,
                assist_ref,
                assist_scope_type,
                assist_scope_label,
                assist_level,
                assist_language,
                assist_provider,
                assist_demo,
                payload.annotation,
                ts,
                ts,
            ),
        )
        chapters_by_id = {
            r["id"]: r["title"]
            for r in conn.execute("SELECT id, title FROM chapters WHERE paper_id = ?", (paper_id,)).fetchall()
        }
        row = conn.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
        assert row is not None
        serialized = _serialize_note(conn, row, chapters_by_id)

    return {"note": serialized}


@router.patch("/notes/{note_id}")
async def patch_note(
    note_id: str,
    payload: PatchNoteRequest,
    request: Request,
) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.write_tx() as conn:
        existing = conn.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
        if not existing:
            raise AppError("NOTE_NOT_FOUND", "未找到指定笔记。", status_code=404)
        ts = now()
        conn.execute(
            "UPDATE notes SET annotation = ?, updated_at = ? WHERE id = ?",
            (payload.annotation, ts, note_id),
        )
        chapters_by_id = {
            r["id"]: r["title"]
            for r in conn.execute(
                "SELECT id, title FROM chapters WHERE paper_id = ?",
                (existing["paper_id"],),
            ).fetchall()
        }
        row = conn.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
        assert row is not None
        serialized = _serialize_note(conn, row, chapters_by_id)

    return {"note": serialized}


@router.delete("/notes/{note_id}", status_code=204)
async def delete_note(note_id: str, request: Request) -> Response:
    db: Database = request.app.state.db
    with db.write_tx() as conn:
        cur = conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        if cur.rowcount == 0:
            raise AppError("NOTE_NOT_FOUND", "未找到指定笔记。", status_code=404)
    return Response(status_code=204)


@router.get("/papers/{paper_id}/notes/export.md")
async def export_notes_markdown(paper_id: str, request: Request) -> Response:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        md_text, filename = render_notes_markdown(conn, paper)

    md_bytes = md_text.encode("utf-8")
    ascii_fallback = "".join(ch if ord(ch) < 128 else "_" for ch in filename)
    encoded_utf8 = url_quote(filename)
    return Response(
        content=md_bytes,
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded_utf8}",
            "X-PB-Export-Filename": encoded_utf8,
        },
    )
