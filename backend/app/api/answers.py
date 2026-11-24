from __future__ import annotations

from fastapi import APIRouter

from ..db import fetch_all, fetch_one
from ..errors import AppError

router = APIRouter()


def _serialize_answer(row: dict) -> dict:
    evidence = fetch_all(
        "SELECT id,paragraph_id,page,quote,start_offset,end_offset,ord FROM evidence "
        "WHERE answer_id=? ORDER BY ord",
        (row["id"],),
    )
    return {
        "id": row["id"],
        "kind": row["kind"],
        "question": row["question"],
        "scope_type": row["scope_type"],
        "scope_label": row["scope_label"],
        "explain_level": row["explain_level"],
        "answer_language": row["answer_language"],
        "answer_text": row["answer_text"],
        "support_status": row["support_status"],
        "dropped_evidence": row["dropped_evidence"],
        "provider": row["provider"],
        "model": row["model"],
        "created_at": row["created_at"],
        "evidence": evidence,
    }


@router.get("/papers/{paper_id}/answers")
def list_answers(paper_id: str) -> list[dict]:
    rows = fetch_all(
        "SELECT * FROM answers WHERE paper_id=? ORDER BY created_at DESC",
        (paper_id,),
    )
    return [_serialize_answer(row) for row in rows]


@router.get("/answers/{answer_id}")
def get_answer(answer_id: str) -> dict:
    row = fetch_one("SELECT * FROM answers WHERE id=?", (answer_id,))
    if not row:
        raise AppError("ANSWER_NOT_FOUND", "回答不存在。", 404)
    return _serialize_answer(row)
