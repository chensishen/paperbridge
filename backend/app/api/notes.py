from __future__ import annotations

import json
import uuid

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field

from ..clock import iso_now
from ..db import execute, fetch_all, fetch_one, transaction
from ..errors import AppError
from ..export.markdown import anchor_is_valid, build_markdown
from ..pdf.anchors import validate_anchor

router = APIRouter()


class AssistMeta(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope_type: str
    scope_label: str
    level: str | None = None
    language: str | None = None
    provider: str | None = None
    demo: bool = False


class NoteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    anchor: dict
    assist_text: str | None = None
    assist_kind: str | None = None
    assist_ref: str | None = None
    assist_meta: AssistMeta | None = None
    annotation: str = Field(default="", max_length=5000)


class NotePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    annotation: str = Field(max_length=5000)


def _serialize_note(row: dict) -> dict:
    return {
        **row,
        "anchor": json.loads(row["anchor"]),
        "assist_demo": bool(row["assist_demo"]),
        "anchor_valid": anchor_is_valid(row),
    }


@router.get("/papers/{paper_id}/notes")
def notes(paper_id: str) -> list[dict]:
    rows = fetch_all(
        "SELECT * FROM notes WHERE paper_id=? ORDER BY page,created_at",
        (paper_id,),
    )
    return [_serialize_note(row) for row in rows]


@router.post("/papers/{paper_id}/notes", status_code=201)
def create_note(paper_id: str, body: NoteCreate) -> dict:
    anchor = validate_anchor(body.anchor, paper_id)
    assist_text = body.assist_text
    scope_type = body.assist_meta.scope_type if body.assist_meta else None
    scope_label = body.assist_meta.scope_label if body.assist_meta else None
    level = body.assist_meta.level if body.assist_meta else None
    language = body.assist_meta.language if body.assist_meta else None
    provider = body.assist_meta.provider if body.assist_meta else None
    demo = body.assist_meta.demo if body.assist_meta else False
    if body.assist_ref:
        answer = fetch_one(
            "SELECT * FROM answers WHERE id=? AND paper_id=?",
            (body.assist_ref, paper_id),
        )
        if not answer:
            raise AppError("ANSWER_NOT_FOUND", "来源回答不存在。", 404)
        body.assist_kind = "answer" if answer["kind"] == "ask" else "explain"
        assist_text = answer["answer_text"]
        scope_type = answer["scope_type"]
        scope_label = answer["scope_label"]
        level = answer["explain_level"]
        language = answer["answer_language"]
        provider = answer["provider"]
        demo = answer["provider"] == "mock"
    elif assist_text and not body.assist_meta:
        raise AppError("VALIDATION", "辅助内容缺少使用范围。", 422)
    note_id = uuid.uuid4().hex
    now = iso_now()
    with transaction() as conn:
        conn.execute(
            "INSERT INTO notes(id,paper_id,page,paragraph_id,anchor,quote,assist_text,"
            "assist_kind,assist_ref,assist_scope_type,assist_scope_label,assist_level,"
            "assist_language,assist_provider,assist_demo,annotation,created_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                note_id,
                paper_id,
                anchor["page"],
                anchor["paragraph_id"],
                json.dumps(anchor, ensure_ascii=False),
                anchor["quote"],
                assist_text,
                body.assist_kind,
                body.assist_ref,
                scope_type,
                scope_label,
                level,
                language,
                provider,
                int(demo),
                body.annotation,
                now,
                now,
            ),
        )
    return _serialize_note(fetch_one("SELECT * FROM notes WHERE id=?", (note_id,)))


@router.patch("/notes/{note_id}")
def patch_note(note_id: str, body: NotePatch) -> dict:
    row = fetch_one("SELECT * FROM notes WHERE id=?", (note_id,))
    if not row:
        raise AppError("NOTE_NOT_FOUND", "笔记不存在。", 404)
    execute(
        "UPDATE notes SET annotation=?,updated_at=? WHERE id=?",
        (body.annotation, iso_now(), note_id),
    )
    return _serialize_note(fetch_one("SELECT * FROM notes WHERE id=?", (note_id,)))


@router.delete("/notes/{note_id}", status_code=204)
def delete_note(note_id: str):
    execute("DELETE FROM notes WHERE id=?", (note_id,))
    return Response(status_code=204)


@router.get("/papers/{paper_id}/notes/export.md")
def export_notes(paper_id: str):
    paper = fetch_one("SELECT * FROM papers WHERE id=?", (paper_id,))
    if not paper:
        raise AppError("PAPER_NOT_FOUND", "论文不存在。", 404)
    rows = fetch_all(
        "SELECT * FROM notes WHERE paper_id=? ORDER BY page,created_at",
        (paper_id,),
    )
    content = build_markdown(paper, rows)
    safe = "".join(char for char in paper["title"] if char not in '\\/:*?"<>|')[:60]
    return Response(
        content=content.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe}-notes.md"},
    )
