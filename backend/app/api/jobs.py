from __future__ import annotations

from fastapi import APIRouter, Request

from ..errors import AppError

router = APIRouter()


@router.get("/jobs/{job_id}")
def get_job(request: Request, job_id: str) -> dict:
    job = request.app.state.jobs.get(job_id)
    if not job:
        raise AppError("JOB_NOT_FOUND", "任务不存在。", 404)
    return job


@router.post("/jobs/{job_id}/cancel")
def cancel_job(request: Request, job_id: str) -> dict:
    return request.app.state.jobs.cancel(job_id)


@router.post("/jobs/{job_id}/retry", status_code=202)
async def retry_job(request: Request, job_id: str) -> dict:
    job = request.app.state.jobs.retry(job_id)
    return {"job_id": job["id"], "job": job}
