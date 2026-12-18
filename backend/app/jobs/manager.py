"""In-process asyncio job manager enforcing state machine, dedupe/supersede, cancel, and retry."""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import threading
from typing import Any, Awaitable, Callable

from app.clock import now
from app.db import Database, new_id
from app.errors import AppError

logger = logging.getLogger("paperbridge.jobs")

JobHandler = Callable[["JobContext"], Awaitable[dict[str, Any]]]


class JobContext:
    def __init__(
        self,
        manager: "JobManager",
        job_id: str,
        kind: str,
        paper_id: str | None,
        payload: dict[str, Any],
        attempt: int,
        cancel_flag: threading.Event,
    ) -> None:
        self.manager = manager
        self.job_id = job_id
        self.kind = kind
        self.paper_id = paper_id
        self.payload = payload
        self.attempt = attempt
        self._cancel_flag = cancel_flag

    def is_cancelled(self) -> bool:
        if self._cancel_flag.is_set():
            return True
        with self.manager.db.read_conn() as conn:
            row = conn.execute("SELECT status FROM jobs WHERE id = ?", (self.job_id,)).fetchone()
            if not row or row["status"] not in ("queued", "running"):
                return True
        return False

    def check_cancelled(self) -> None:
        if self.is_cancelled():
            raise asyncio.CancelledError(f"Job {self.job_id} was cancelled or superseded")

    def set_progress(
        self,
        stage: str,
        progress_text: str,
        current: int | None = None,
        total: int | None = None,
    ) -> None:
        if self._cancel_flag.is_set():
            return
        self.manager.update_progress(self.job_id, stage, progress_text, current, total)

    def mark_provider_call(self, provider_name: str, is_cloud: bool) -> None:
        with self.manager.db.write_tx() as conn:
            conn.execute(
                """
                UPDATE jobs
                   SET provider = ?,
                       sent_to_cloud = CASE WHEN ? THEN 1 ELSE sent_to_cloud END,
                       updated_at = ?
                 WHERE id = ? AND status IN ('queued', 'running')
                """,
                (provider_name, 1 if is_cloud else 0, now(), self.job_id),
            )


def serialize_job_row(row: sqlite3.Row) -> dict[str, Any]:
    result = json.loads(row["result_json"]) if row["result_json"] else None
    error = None
    if row["error_code"] or row["error_message"]:
        error = {
            "code": row["error_code"] or "JOB_ERROR",
            "message": row["error_message"] or "任务执行失败。",
        }
    return {
        "id": row["id"],
        "paper_id": row["paper_id"],
        "kind": row["kind"],
        "status": row["status"],
        "stage": row["stage"],
        "progress_text": row["progress_text"],
        "progress_current": row["progress_current"],
        "progress_total": row["progress_total"],
        "result": result,
        "error": error,
        "attempt": row["attempt"],
        "parent_job_id": row["parent_job_id"],
        "provider": row["provider"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def job_requires_llm_access(kind: str, payload: dict[str, Any]) -> bool:
    """Return True if the job invokes an LLM (ask, explain, or AI translate)."""
    if kind in ("ask", "explain"):
        return True
    if kind == "translate":
        return str(payload.get("engine") or "default") == "ai"
    return False


def job_requires_mt_consent(kind: str, payload: dict[str, Any], provider: str) -> bool:
    """Return True if retrying the job requires explicit external MT consent."""
    if kind != "translate":
        return False
    if provider.strip().lower() == "mock":
        return False
    return str(payload.get("engine") or "default") == "default"


class JobManager:
    def __init__(self, db: Database, max_concurrency: int = 2) -> None:
        self.db = db
        self._sem = asyncio.Semaphore(max_concurrency)
        self._handlers: dict[str, JobHandler] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._cancel_flags: dict[str, threading.Event] = {}

    def register_handler(self, kind: str, handler: JobHandler) -> None:
        self._handlers[kind] = handler

    def get_job(self, job_id: str) -> dict[str, Any]:
        with self.db.read_conn() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if not row:
                raise AppError("JOB_NOT_FOUND", "未找到对应的任务。", status_code=404)
            return serialize_job_row(row)

    def submit(
        self,
        kind: str,
        paper_id: str | None,
        payload: dict[str, Any],
        dedupe_key: str | None = None,
        parent_job_id: str | None = None,
        attempt: int = 1,
        provider: str | None = None,
    ) -> str:
        if kind not in self._handlers:
            raise RuntimeError(f"No handler registered for job kind={kind}")

        job_id = new_id()
        ts = now()
        superseded_ids: list[str] = []

        with self.db.write_tx() as conn:
            if dedupe_key:
                old_rows = conn.execute(
                    "SELECT id FROM jobs WHERE dedupe_key = ? AND status IN ('queued', 'running')",
                    (dedupe_key,),
                ).fetchall()
                superseded_ids = [r["id"] for r in old_rows]
                if superseded_ids:
                    placeholders = ",".join("?" for _ in superseded_ids)
                    conn.execute(
                        f"UPDATE jobs SET status = 'superseded', updated_at = ? WHERE id IN ({placeholders})",
                        [ts, *superseded_ids],
                    )

            conn.execute(
                """
                INSERT INTO jobs(
                  id, paper_id, kind, status, dedupe_key, payload,
                  stage, progress_text, provider, attempt, parent_job_id, created_at, updated_at
                ) VALUES (?, ?, ?, 'queued', ?, ?, 'queued', '排队中', ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    paper_id,
                    kind,
                    dedupe_key,
                    json.dumps(payload, ensure_ascii=False),
                    provider,
                    attempt,
                    parent_job_id,
                    ts,
                    ts,
                ),
            )

        for old_id in superseded_ids:
            self._signal_cancel(old_id)

        cancel_flag = threading.Event()
        self._cancel_flags[job_id] = cancel_flag
        ctx = JobContext(self, job_id, kind, paper_id, payload, attempt, cancel_flag)
        task = asyncio.create_task(self._run_job(ctx))
        self._tasks[job_id] = task
        return job_id

    def _signal_cancel(self, job_id: str) -> None:
        flag = self._cancel_flags.get(job_id)
        if flag is not None:
            flag.set()
        task = self._tasks.get(job_id)
        if task is not None and not task.done():
            task.cancel()

    def update_progress(
        self,
        job_id: str,
        stage: str,
        progress_text: str,
        current: int | None = None,
        total: int | None = None,
    ) -> None:
        with self.db.write_tx() as conn:
            conn.execute(
                """
                UPDATE jobs
                   SET stage = ?,
                       progress_text = ?,
                       progress_current = ?,
                       progress_total = ?,
                       updated_at = ?
                 WHERE id = ? AND status = 'running'
                """,
                (stage, progress_text, current, total, now(), job_id),
            )

    async def _run_job(self, ctx: JobContext) -> None:
        job_id = ctx.job_id
        try:
            async with self._sem:
                if ctx.is_cancelled():
                    return
                with self.db.write_tx() as conn:
                    cur = conn.execute(
                        "UPDATE jobs SET status = 'running', updated_at = ? WHERE id = ? AND status = 'queued'",
                        (now(), job_id),
                    )
                    if cur.rowcount == 0:
                        return

                handler = self._handlers[ctx.kind]
                job_timeout = (
                    300.0
                    if ctx.kind == "translate" and ctx.payload.get("mode") in ("chapter", "paper")
                    else 65.0
                )
                result = await asyncio.wait_for(handler(ctx), timeout=job_timeout)

                if ctx.is_cancelled():
                    return

                with self.db.write_tx() as conn:
                    row = conn.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
                    if not row or row["status"] != "running":
                        return
                    conn.execute(
                        """
                        UPDATE jobs
                           SET status = 'succeeded',
                               result_json = ?,
                               progress_text = '已完成',
                               updated_at = ?
                         WHERE id = ? AND status = 'running'
                        """,
                        (json.dumps(result, ensure_ascii=False), now(), job_id),
                    )
                logger.info("event=job_succeeded kind=%s job_id=%s", ctx.kind, job_id)

        except asyncio.CancelledError:
            logger.info("event=job_cancelled kind=%s job_id=%s", ctx.kind, job_id)
        except asyncio.TimeoutError:
            self._fail_job(
                job_id,
                "MODEL_TIMEOUT",
                "任务处理超时（超过 60 秒），请稍后重试或缩小所选范围。",
            )
        except AppError as exc:
            self._fail_job(job_id, exc.code, exc.message)
        except Exception:
            logger.warning("event=job_failed_unexpected kind=%s job_id=%s", ctx.kind, job_id)
            self._fail_job(
                job_id,
                "MODEL_ERROR",
                "任务执行遇到异常，请检查模型或本地服务状态后重试。",
            )
        finally:
            self._tasks.pop(job_id, None)
            self._cancel_flags.pop(job_id, None)

    def _fail_job(self, job_id: str, error_code: str, error_message: str) -> None:
        with self.db.write_tx() as conn:
            conn.execute(
                """
                UPDATE jobs
                   SET status = 'failed',
                       error_code = ?,
                       error_message = ?,
                       updated_at = ?
                 WHERE id = ? AND status IN ('queued', 'running')
                """,
                (error_code, error_message, now(), job_id),
            )
        logger.info("event=job_failed job_id=%s code=%s", job_id, error_code)

    async def cancel(self, job_id: str) -> dict[str, Any]:
        with self.db.write_tx() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if not row:
                raise AppError("JOB_NOT_FOUND", "未找到对应的任务。", status_code=404)
            if row["status"] not in ("queued", "running"):
                raise AppError(
                    "JOB_ALREADY_FINISHED",
                    "该任务已结束，无法取消。",
                    status_code=409,
                )
            conn.execute(
                "UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ?",
                (now(), job_id),
            )

        task = self._tasks.get(job_id)
        self._signal_cancel(job_id)
        if task is not None and not task.done():
            try:
                await asyncio.wait_for(asyncio.shield(task), timeout=2.0)
            except (asyncio.CancelledError, asyncio.TimeoutError, Exception):
                pass
        return self.get_job(job_id)

    async def cancel_paper_jobs(self, paper_id: str) -> None:
        with self.db.write_tx() as conn:
            rows = conn.execute(
                "SELECT id FROM jobs WHERE paper_id = ? AND status IN ('queued', 'running')",
                (paper_id,),
            ).fetchall()
            active_ids = [r["id"] for r in rows]
            if active_ids:
                placeholders = ",".join("?" for _ in active_ids)
                conn.execute(
                    f"UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id IN ({placeholders})",
                    [now(), *active_ids],
                )

        tasks_to_wait = []
        for jid in active_ids:
            t = self._tasks.get(jid)
            self._signal_cancel(jid)
            if t is not None and not t.done():
                tasks_to_wait.append(t)
        if tasks_to_wait:
            await asyncio.gather(*tasks_to_wait, return_exceptions=True)

    def get_retry_meta(self, job_id: str) -> tuple[str, dict[str, Any]]:
        with self.db.read_conn() as conn:
            row = conn.execute("SELECT kind, payload FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if not row:
                raise AppError("JOB_NOT_FOUND", "未找到对应的任务。", status_code=404)
            payload = json.loads(row["payload"]) if row["payload"] else {}
            return str(row["kind"]), payload

    def requires_llm_access(self, job_id: str) -> bool:
        kind, payload = self.get_retry_meta(job_id)
        return job_requires_llm_access(kind, payload)

    def retry(self, job_id: str, extra_payload: dict[str, Any] | None = None) -> str:
        with self.db.read_conn() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if not row:
                raise AppError("JOB_NOT_FOUND", "未找到对应的任务。", status_code=404)
            if row["status"] not in ("failed", "cancelled"):
                raise AppError(
                    "JOB_NOT_RETRYABLE",
                    "仅失败或已取消的任务支持重试。",
                    status_code=409,
                )
            payload = json.loads(row["payload"])
            if extra_payload:
                payload.update(extra_payload)
            return self.submit(
                kind=row["kind"],
                paper_id=row["paper_id"],
                payload=payload,
                dedupe_key=row["dedupe_key"],
                parent_job_id=row["id"],
                attempt=int(row["attempt"]) + 1,
                provider=row["provider"],
            )

    async def shutdown(self) -> None:
        for jid in list(self._tasks.keys()):
            self._signal_cancel(jid)
        if self._tasks:
            await asyncio.gather(*self._tasks.values(), return_exceptions=True)
