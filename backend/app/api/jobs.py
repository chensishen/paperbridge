"""Job status polling, cancellation, and retry endpoints (§8, §8.1)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel

router = APIRouter(prefix="/api/jobs", tags=["jobs"])


class RetryJobPayload(BaseModel):
    force: bool = False


@router.get("/{job_id}")
async def get_job_status(job_id: str, request: Request) -> dict[str, Any]:
    job_manager = request.app.state.job_manager
    return job_manager.get_job(job_id)


@router.post("/{job_id}/cancel")
async def cancel_job_endpoint(job_id: str, request: Request) -> dict[str, Any]:
    job_manager = request.app.state.job_manager
    return await job_manager.cancel(job_id)


@router.post("/{job_id}/retry", status_code=202)
async def retry_job_endpoint(
    job_id: str,
    request: Request,
    payload: RetryJobPayload | None = None,
) -> dict[str, Any]:
    job_manager = request.app.state.job_manager
    extra = {"force": True} if (payload and payload.force) else None
    new_job_id = job_manager.retry(job_id, extra_payload=extra)
    return {"job_id": new_job_id}
