from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from ..clock import iso_now
from ..config import Settings
from ..db import connect, fetch_one
from ..errors import ERROR_MESSAGES, AppError

logger = logging.getLogger(__name__)

TERMINAL = {"succeeded", "failed", "cancelled", "superseded"}


class JobManager:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.semaphore = asyncio.Semaphore(2)
        self.running: dict[str, asyncio.Task] = {}

    def recover_stale(self) -> None:
        now = iso_now()
        with connect() as conn:
            conn.execute(
                "UPDATE jobs SET status='failed', error_code='SERVER_RESTARTED', "
                "error_message=?, updated_at=? WHERE status IN ('queued','running')",
                (ERROR_MESSAGES["SERVER_RESTARTED"], now),
            )
            conn.commit()

    def create(
        self,
        kind: str,
        payload: dict[str, Any],
        *,
        paper_id: str | None = None,
        dedupe_key: str | None = None,
    ) -> dict[str, Any]:
        import uuid

        job_id = uuid.uuid4().hex
        now = iso_now()
        with connect() as conn:
            if dedupe_key:
                rows = conn.execute(
                    "SELECT id FROM jobs WHERE dedupe_key=? AND status IN ('queued','running')",
                    (dedupe_key,),
                ).fetchall()
                for row in rows:
                    conn.execute(
                        "UPDATE jobs SET status='superseded', updated_at=? WHERE id=?",
                        (now, row["id"]),
                    )
                    task = self.running.get(row["id"])
                    if task:
                        task.cancel()
            conn.execute(
                "INSERT INTO jobs(id,paper_id,kind,status,dedupe_key,payload,provider,"
                "created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    job_id,
                    paper_id,
                    kind,
                    "queued",
                    dedupe_key,
                    json.dumps(payload, ensure_ascii=False),
                    self.settings.provider,
                    now,
                    now,
                ),
            )
            conn.commit()
        task = asyncio.create_task(self._run(job_id))
        self.running[job_id] = task
        task.add_done_callback(lambda _: self.running.pop(job_id, None))
        return self.get(job_id) or {"id": job_id, "status": "queued"}

    def retry(self, job_id: str) -> dict[str, Any]:
        old = fetch_one("SELECT * FROM jobs WHERE id=?", (job_id,))
        if not old:
            raise AppError("JOB_NOT_FOUND", "任务不存在。", 404)
        if old["status"] not in {"failed", "cancelled"}:
            raise AppError("JOB_NOT_FINISHED", "只有失败或取消的任务可以重试。", 409)
        payload = json.loads(old["payload"])
        new = self.create(
            old["kind"],
            payload,
            paper_id=old["paper_id"],
            dedupe_key=None if old["kind"] == "ask" else old["dedupe_key"],
        )
        with connect() as conn:
            conn.execute(
                "UPDATE jobs SET parent_job_id=?, attempt=? WHERE id=?",
                (job_id, int(old["attempt"]) + 1, new["id"]),
            )
            conn.commit()
        return self.get(new["id"]) or new

    def cancel(self, job_id: str) -> dict[str, Any]:
        job = self.get(job_id)
        if not job:
            raise AppError("JOB_NOT_FOUND", "任务不存在。", 404)
        if job["status"] in TERMINAL:
            raise AppError("JOB_ALREADY_FINISHED", ERROR_MESSAGES["JOB_ALREADY_FINISHED"], 409)
        now = iso_now()
        with connect() as conn:
            conn.execute(
                "UPDATE jobs SET status='cancelled', stage=NULL, updated_at=? WHERE id=?",
                (now, job_id),
            )
            conn.commit()
        task = self.running.get(job_id)
        if task:
            task.cancel()
        return self.get(job_id) or {**job, "status": "cancelled"}

    def get(self, job_id: str) -> dict[str, Any] | None:
        row = fetch_one("SELECT * FROM jobs WHERE id=?", (job_id,))
        if not row:
            return None
        return serialize_job(row)

    def set_stage(
        self,
        job_id: str,
        stage: str,
        progress_text: str,
        current: int | None = None,
        total: int | None = None,
    ) -> None:
        if self.status(job_id) not in {"queued", "running"}:
            return
        with connect() as conn:
            conn.execute(
                "UPDATE jobs SET status='running', stage=?, progress_text=?, "
                "progress_current=?, progress_total=?, updated_at=? WHERE id=?",
                (stage, progress_text, current, total, iso_now(), job_id),
            )
            conn.commit()

    def status(self, job_id: str) -> str | None:
        row = fetch_one("SELECT status FROM jobs WHERE id=?", (job_id,))
        return row["status"] if row else None

    def succeed(self, job_id: str, result: dict[str, Any]) -> None:
        if self.status(job_id) in {"cancelled", "superseded"}:
            return
        with connect() as conn:
            conn.execute(
                "UPDATE jobs SET status='succeeded', result_json=?, error_code=NULL, "
                "error_message=NULL, updated_at=? WHERE id=?",
                (json.dumps(result, ensure_ascii=False), iso_now(), job_id),
            )
            conn.commit()

    def fail(self, job_id: str, error: AppError | Exception) -> None:
        if self.status(job_id) in {"cancelled", "superseded"}:
            return
        if isinstance(error, AppError):
            code, message = error.code, error.message
        else:
            code, message = "MODEL_ERROR", ERROR_MESSAGES["MODEL_ERROR"]
        with connect() as conn:
            conn.execute(
                "UPDATE jobs SET status='failed', error_code=?, error_message=?, updated_at=? "
                "WHERE id=?",
                (code, message, iso_now(), job_id),
            )
            conn.commit()

    async def _run(self, job_id: str) -> None:
        async with self.semaphore:
            if self.status(job_id) != "queued":
                return
            with connect() as conn:
                conn.execute(
                    "UPDATE jobs SET status='running', updated_at=? WHERE id=?",
                    (iso_now(), job_id),
                )
                conn.commit()
            row = fetch_one("SELECT * FROM jobs WHERE id=?", (job_id,))
            if not row:
                return
            payload = json.loads(row["payload"])
            try:
                if row["kind"] == "import":
                    from .import_job import run_import_job

                    result = await run_import_job(self, job_id, payload)
                elif row["kind"] in {"ask", "explain"}:
                    from ..qa.pipeline import run_answer_job

                    result = await run_answer_job(self, job_id, payload)
                elif row["kind"] == "translate":
                    from .translation_job import run_translation_job

                    result = await run_translation_job(self, job_id, payload)
                else:
                    raise AppError("MODEL_ERROR", "未知任务类型", 500)
                self.succeed(job_id, result)
            except asyncio.CancelledError:
                if self.status(job_id) not in {"superseded", "cancelled"}:
                    with connect() as conn:
                        conn.execute(
                            "UPDATE jobs SET status='cancelled', updated_at=? WHERE id=?",
                            (iso_now(), job_id),
                        )
                        conn.commit()
                raise
            except TimeoutError:
                self.fail(
                    job_id,
                    AppError("MODEL_TIMEOUT", ERROR_MESSAGES["MODEL_TIMEOUT"], 504),
                )
            except Exception as exc:
                logger.warning("job_failed id=%s type=%s", job_id, type(exc).__name__)
                self.fail(job_id, exc)


def serialize_job(row: dict[str, Any]) -> dict[str, Any]:
    result = json.loads(row["result_json"]) if row.get("result_json") else None
    error = None
    if row.get("error_code"):
        error = {"code": row["error_code"], "message": row.get("error_message")}
    return {
        "id": row["id"],
        "kind": row["kind"],
        "status": row["status"],
        "stage": row.get("stage"),
        "progress_text": row.get("progress_text"),
        "progress_current": row.get("progress_current"),
        "progress_total": row.get("progress_total"),
        "result": result,
        "error": error,
        "attempt": row["attempt"],
        "parent_job_id": row.get("parent_job_id"),
        "paper_id": row.get("paper_id"),
    }
