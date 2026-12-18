"""Scope availability probe endpoint (§8.1, §9.7, T-57)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query, Request

from app.config import Settings
from app.db import Database
from app.errors import AppError
from app.qa.scope import compute_scopes_availability

router = APIRouter(prefix="/api/papers", tags=["scopes"])


@router.get("/{paper_id}/scopes")
async def get_paper_scopes(
    paper_id: str,
    request: Request,
    chapter_id: str | None = Query(default=None),
    selection: str = Query(default="none"),
    paragraph_ids: str | None = Query(default=None),
) -> dict[str, Any]:
    db: Database = request.app.state.db
    settings: Settings = request.app.state.settings
    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        return compute_scopes_availability(
            conn=conn,
            settings=settings,
            paper_id=paper_id,
            chapter_id=chapter_id,
            selection_state=selection,
            paragraph_ids_csv=paragraph_ids,
        )
