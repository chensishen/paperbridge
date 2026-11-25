"""Paper deletion service handling local atomic clear and 4-state remote deletion (§9.9)."""

from __future__ import annotations

import logging
import shutil
import sqlite3
from typing import Any

from app.clock import now
from app.config import Settings
from app.db import Database, new_id
from app.errors import AppError
from app.jobs.manager import JobManager
from app.models.mock import get_adapter

logger = logging.getLogger("paperbridge.deletion")


def serialize_deletion_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "target_kind": row["target_kind"],
        "target_id": row["target_id"],
        "target_label": row["target_label"],
        "provider": row["provider"],
        "local_status": row["local_status"],
        "remote_status": row["remote_status"],
        "remote_reference": row["remote_reference"],
        "error_code": row["error_code"],
        "error_message": row["error_message"],
        "attempt": row["attempt"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


class DeletionService:
    def __init__(self, db: Database, settings: Settings, job_manager: JobManager) -> None:
        self.db = db
        self.settings = settings
        self.job_manager = job_manager
        self._poll_counts: dict[str, int] = {}

    def get_paper_delete_preview(self, paper_id: str) -> dict[str, Any]:
        with self.db.read_conn() as conn:
            paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
            if not paper:
                raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
            ch_count = conn.execute("SELECT COUNT(*) FROM chapters WHERE paper_id = ?", (paper_id,)).fetchone()[0]
            para_count = conn.execute("SELECT COUNT(*) FROM paragraphs WHERE paper_id = ?", (paper_id,)).fetchone()[0]
            note_count = conn.execute("SELECT COUNT(*) FROM notes WHERE paper_id = ?", (paper_id,)).fetchone()[0]
            ans_count = conn.execute("SELECT COUNT(*) FROM answers WHERE paper_id = ?", (paper_id,)).fetchone()[0]
            tr_count = conn.execute("SELECT COUNT(*) FROM translations WHERE paper_id = ?", (paper_id,)).fetchone()[0]
            cloud_row = conn.execute(
                "SELECT provider FROM jobs WHERE paper_id = ? AND sent_to_cloud = 1 ORDER BY updated_at DESC LIMIT 1",
                (paper_id,),
            ).fetchone()
            sent_to_cloud = cloud_row is not None
            cloud_provider = cloud_row["provider"] if cloud_row else None

        return {
            "paper_id": paper_id,
            "title": paper["title"],
            "chapters_count": ch_count,
            "paragraphs_count": para_count,
            "notes_count": note_count,
            "answers_count": ans_count,
            "translations_count": tr_count,
            "sent_to_cloud": sent_to_cloud,
            "cloud_provider": cloud_provider,
        }

    async def delete_paper(self, paper_id: str) -> dict[str, Any]:
        # 1. Cancel all queued/running jobs for this paper first (§7.1, §9.9)
        await self.job_manager.cancel_paper_jobs(paper_id)

        with self.db.read_conn() as conn:
            paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
            if not paper:
                raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
            paper_title = paper["title"]
            cloud_row = conn.execute(
                "SELECT provider FROM jobs WHERE paper_id = ? AND sent_to_cloud = 1 ORDER BY updated_at DESC LIMIT 1",
                (paper_id,),
            ).fetchone()
            cloud_provider: str | None = cloud_row["provider"] if cloud_row else None

        # 2. Atomically rename papers/{paper_id} -> papers/.trash-{paper_id} BEFORE transaction (§9.9 step 2)
        paper_dir = self.settings.papers_dir / paper_id
        trash_dir = self.settings.papers_dir / f".trash-{paper_id}"
        renamed = False
        if paper_dir.exists():
            if trash_dir.exists():
                shutil.rmtree(trash_dir, ignore_errors=True)
            paper_dir.rename(trash_dir)
            renamed = True

        deletion_id = new_id()
        ts = now()
        initial_remote_status = "not_applicable"
        initial_err_msg: str | None = None
        if not cloud_provider:
            initial_err_msg = "内容从未发送到云端"

        try:
            with self.db.write_tx() as conn:
                conn.execute("DELETE FROM jobs WHERE paper_id = ?", (paper_id,))
                conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))
                conn.execute(
                    """
                    INSERT INTO deletion_requests(
                      id, target_kind, target_id, target_label, provider,
                      local_status, remote_status, error_message, attempt, created_at, updated_at
                    ) VALUES (?, 'paper', ?, ?, ?, 'local_cleared', ?, ?, 1, ?, ?)
                    """,
                    (
                        deletion_id,
                        paper_id,
                        paper_title,
                        cloud_provider,
                        initial_remote_status,
                        initial_err_msg,
                        ts,
                        ts,
                    ),
                )
        except Exception:
            # Roll back file rename if DB tx failed
            if renamed and trash_dir.exists() and not paper_dir.exists():
                trash_dir.rename(paper_dir)
            raise

        # Remove .trash-{paper_id} after transaction commits
        if trash_dir.exists():
            shutil.rmtree(trash_dir, ignore_errors=True)

        # 3. Handle remote deletion if content was ever sent to cloud (§9.9 step 3)
        final_remote_status = "not_applicable"
        if cloud_provider:
            try:
                adapter = get_adapter(self.settings, override_provider=cloud_provider)
            except Exception:
                adapter = None

            if adapter is None or not adapter.supports_remote_deletion:
                with self.db.write_tx() as conn:
                    conn.execute(
                        "UPDATE deletion_requests SET remote_status = 'not_applicable', error_message = ?, updated_at = ? WHERE id = ?",
                        ("提供方未提供删除接口", now(), deletion_id),
                    )
                final_remote_status = "not_applicable"
            else:
                res = await adapter.request_remote_deletion(paper_title)
                final_remote_status = res.status
                err_code = "REMOTE_DELETE_FAILED" if res.status == "failed" else None
                with self.db.write_tx() as conn:
                    conn.execute(
                        """
                        UPDATE deletion_requests
                           SET remote_status = ?,
                               remote_reference = ?,
                               error_code = ?,
                               error_message = ?,
                               updated_at = ?
                         WHERE id = ?
                        """,
                        (res.status, res.reference, err_code, res.error, now(), deletion_id),
                    )

        logger.info(
            "event=paper_deleted paper_id=%s deletion_id=%s remote_status=%s",
            paper_id,
            deletion_id,
            final_remote_status,
        )
        return {"deletion_id": deletion_id, "remote_status": final_remote_status}

    async def refresh_pending_record(self, row: sqlite3.Row) -> dict[str, Any]:
        if row["remote_status"] != "pending" or not row["provider"] or not row["remote_reference"]:
            return serialize_deletion_row(row)

        rec_id = row["id"]
        count = self._poll_counts.get(rec_id, 0)
        if count >= 20:
            return serialize_deletion_row(row)
        self._poll_counts[rec_id] = count + 1

        try:
            adapter = get_adapter(self.settings, override_provider=row["provider"])
            if adapter.supports_remote_deletion:
                res = await adapter.check_remote_deletion(row["remote_reference"])
                err_code = "REMOTE_DELETE_FAILED" if res.status == "failed" else None
                with self.db.write_tx() as conn:
                    conn.execute(
                        """
                        UPDATE deletion_requests
                           SET remote_status = ?,
                               error_code = ?,
                               error_message = ?,
                               updated_at = ?
                         WHERE id = ?
                        """,
                        (res.status, err_code, res.error, now(), rec_id),
                    )
                    updated = conn.execute(
                        "SELECT * FROM deletion_requests WHERE id = ?", (rec_id,)
                    ).fetchone()
                    if updated:
                        return serialize_deletion_row(updated)
        except Exception as exc:
            logger.warning("event=deletion_check_failed id=%s err=%s", rec_id, type(exc).__name__)
        return serialize_deletion_row(row)

    async def poll_pending_once(self) -> int:
        with self.db.read_conn() as conn:
            rows = conn.execute(
                "SELECT * FROM deletion_requests WHERE remote_status = 'pending' ORDER BY created_at DESC"
            ).fetchall()
        for r in rows:
            await self.refresh_pending_record(r)
        return len(rows)

    async def list_deletions(self) -> list[dict[str, Any]]:
        with self.db.read_conn() as conn:
            rows = conn.execute(
                "SELECT * FROM deletion_requests ORDER BY created_at DESC"
            ).fetchall()
        out: list[dict[str, Any]] = []
        for r in rows:
            if r["remote_status"] == "pending":
                out.append(await self.refresh_pending_record(r))
            else:
                out.append(serialize_deletion_row(r))
        return out

    async def get_deletion(self, deletion_id: str) -> dict[str, Any]:
        with self.db.read_conn() as conn:
            row = conn.execute(
                "SELECT * FROM deletion_requests WHERE id = ?", (deletion_id,)
            ).fetchone()
            if not row:
                raise AppError("DELETION_NOT_FOUND", "未找到该删除记录。", status_code=404)
        if row["remote_status"] == "pending":
            return await self.refresh_pending_record(row)
        return serialize_deletion_row(row)

    async def retry_deletion(self, deletion_id: str) -> dict[str, Any]:
        with self.db.read_conn() as conn:
            row = conn.execute(
                "SELECT * FROM deletion_requests WHERE id = ?", (deletion_id,)
            ).fetchone()
            if not row:
                raise AppError("DELETION_NOT_FOUND", "未找到该删除记录。", status_code=404)
            if row["remote_status"] != "failed":
                raise AppError(
                    "DELETION_NOT_RETRYABLE",
                    "仅远端删除失败的记录允许重试。",
                    status_code=409,
                )

        provider = row["provider"]
        new_attempt = int(row["attempt"]) + 1
        adapter = get_adapter(self.settings, override_provider=provider)
        res = await adapter.request_remote_deletion(row["target_label"])
        err_code = "REMOTE_DELETE_FAILED" if res.status == "failed" else None
        with self.db.write_tx() as conn:
            conn.execute(
                """
                UPDATE deletion_requests
                   SET remote_status = ?,
                       remote_reference = ?,
                       error_code = ?,
                       error_message = ?,
                       attempt = ?,
                       updated_at = ?
                 WHERE id = ?
                """,
                (res.status, res.reference, err_code, res.error, new_attempt, now(), deletion_id),
            )
            updated = conn.execute(
                "SELECT * FROM deletion_requests WHERE id = ?", (deletion_id,)
            ).fetchone()
            assert updated is not None
            return serialize_deletion_row(updated)
