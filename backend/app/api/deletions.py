from __future__ import annotations

from fastapi import APIRouter, Request

from ..db import fetch_all, fetch_one
from ..deletion.service import delete_paper, refresh_pending
from ..errors import AppError

router = APIRouter()


@router.delete("/papers/{paper_id}")
async def remove_paper(request: Request, paper_id: str) -> dict:
    return await delete_paper(
        request.app.state.jobs,
        request.app.state.settings,
        paper_id,
    )


@router.get("/deletions")
async def list_deletions(request: Request) -> list[dict]:
    rows = fetch_all("SELECT * FROM deletion_requests ORDER BY created_at DESC")
    for index, row in enumerate(rows):
        rows[index] = await refresh_pending(request.app.state.settings, row)
    return rows


@router.get("/deletions/{deletion_id}")
async def get_deletion(request: Request, deletion_id: str) -> dict:
    row = fetch_one("SELECT * FROM deletion_requests WHERE id=?", (deletion_id,))
    if not row:
        raise AppError("DELETION_NOT_FOUND", "删除记录不存在。", 404)
    return await refresh_pending(request.app.state.settings, row)


@router.post("/deletions/{deletion_id}/retry")
async def retry_deletion(request: Request, deletion_id: str) -> dict:
    row = fetch_one("SELECT * FROM deletion_requests WHERE id=?", (deletion_id,))
    if not row:
        raise AppError("DELETION_NOT_FOUND", "删除记录不存在。", 404)
    if row["remote_status"] != "failed":
        raise AppError("DELETION_NOT_RETRYABLE", "该删除请求不可重试。", 409)
    from ..models import build_adapter

    adapter = build_adapter(request.app.state.settings)
    result = await adapter.request_remote_deletion(row["target_label"])
    from ..clock import iso_now
    from ..db import execute

    execute(
        "UPDATE deletion_requests SET remote_status=?,remote_reference=?,error_code=?,"
        "error_message=?,attempt=attempt+1,updated_at=? WHERE id=?",
        (
            result.status,
            result.reference,
            "REMOTE_DELETE_FAILED" if result.status == "failed" else None,
            result.error,
            iso_now(),
            deletion_id,
        ),
    )
    return fetch_one("SELECT * FROM deletion_requests WHERE id=?", (deletion_id,))
