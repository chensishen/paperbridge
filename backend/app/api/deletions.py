"""Deletion request audit list, status check, and remote retry endpoints (§8.1, §9.9)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request

router = APIRouter(prefix="/api/deletions", tags=["deletions"])


@router.get("")
async def list_deletions_endpoint(request: Request) -> dict[str, Any]:
    deletion_service = request.app.state.deletion_service
    items = await deletion_service.list_deletions()
    return {"deletions": items}


@router.get("/{deletion_id}")
async def get_deletion_endpoint(deletion_id: str, request: Request) -> dict[str, Any]:
    deletion_service = request.app.state.deletion_service
    deletion = await deletion_service.get_deletion(deletion_id)
    return {"deletion": deletion}


@router.post("/{deletion_id}/retry")
async def retry_deletion_endpoint(deletion_id: str, request: Request) -> dict[str, Any]:
    deletion_service = request.app.state.deletion_service
    deletion = await deletion_service.retry_deletion(deletion_id)
    return {"deletion": deletion}
