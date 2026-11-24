from __future__ import annotations

import uuid

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field

from ..clock import iso_now
from ..db import execute, fetch_all, fetch_one
from ..errors import AppError

router = APIRouter()


class GlossaryCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    term_en: str = Field(min_length=1, max_length=200)
    term_zh: str = Field(min_length=1, max_length=200)
    note: str | None = Field(default=None, max_length=1000)


class GlossaryPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    term_en: str | None = Field(default=None, min_length=1, max_length=200)
    term_zh: str | None = Field(default=None, min_length=1, max_length=200)
    note: str | None = Field(default=None, max_length=1000)


@router.get("/papers/{paper_id}/glossary")
def list_terms(paper_id: str) -> list[dict]:
    return fetch_all(
        "SELECT * FROM glossary_terms WHERE paper_id=? ORDER BY term_en",
        (paper_id,),
    )


@router.post("/papers/{paper_id}/glossary", status_code=201)
def create_term(paper_id: str, body: GlossaryCreate) -> dict:
    term_id = uuid.uuid4().hex
    try:
        execute(
            "INSERT INTO glossary_terms(id,paper_id,term_en,term_zh,note,created_at)"
            " VALUES(?,?,?,?,?,?)",
            (term_id, paper_id, body.term_en, body.term_zh, body.note, iso_now()),
        )
    except Exception as exc:
        raise AppError("VALIDATION", "该英文术语已存在。", 422) from exc
    return fetch_one("SELECT * FROM glossary_terms WHERE id=?", (term_id,))


@router.patch("/glossary/{term_id}")
def update_term(term_id: str, body: GlossaryPatch) -> dict:
    row = fetch_one("SELECT * FROM glossary_terms WHERE id=?", (term_id,))
    if not row:
        raise AppError("GLOSSARY_NOT_FOUND", "术语不存在。", 404)
    values = body.model_dump(exclude_unset=True)
    for key, value in values.items():
        row[key] = value
    execute(
        "UPDATE glossary_terms SET term_en=?,term_zh=?,note=? WHERE id=?",
        (row["term_en"], row["term_zh"], row["note"], term_id),
    )
    return fetch_one("SELECT * FROM glossary_terms WHERE id=?", (term_id,))


@router.delete("/glossary/{term_id}", status_code=204)
def delete_term(term_id: str):
    execute("DELETE FROM glossary_terms WHERE id=?", (term_id,))
    return Response(status_code=204)
