"""Job status polling, cancellation, and retry endpoints (§8, §8.1)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.errors import AppError
from app.jobs.manager import job_requires_llm_access, job_requires_mt_consent
from app.models.catalog import resolve_requested_model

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
    settings = request.app.state.settings
    kind, job_payload = job_manager.get_retry_meta(job_id)
    extra: dict[str, Any] = {}
    if job_requires_llm_access(kind, job_payload):
        request.app.state.llm_access.authorize_request(request, settings)
        selected_model = await resolve_requested_model(request, settings)
        if selected_model is not None or "model" in job_payload:
            # Retry merges into the old payload. Clear its override when the tab uses the default.
            extra["model"] = selected_model
    elif job_requires_mt_consent(kind, job_payload, settings.provider) and not bool(
        job_payload.get("mt_consent")
    ):
        raise AppError(
            "MT_CONSENT_REQUIRED",
            "使用默认机器翻译需要将文本外发至第三方公开翻译服务，原任务未记录外发确认，请重新提交并确认外发。",
            status_code=403,
        )
    if payload and payload.force:
        extra["force"] = True
    new_job_id = job_manager.retry(job_id, extra_payload=extra or None)
    return {"job_id": new_job_id}
