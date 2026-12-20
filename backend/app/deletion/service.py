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

_MT_UNDELETABLE_NOTE = "内容曾外发至第三方默认机器翻译，第三方服务未提供删除接口且无法保证从远端删除"


def _merge_mt_note(base_error: str | None, include_mt_note: bool) -> str | None:
    if not include_mt_note:
        return base_error
    if base_error:
        return f"{base_error}；{_MT_UNDELETABLE_NOTE}"
    return _MT_UNDELETABLE_NOTE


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

    def _query_external_providers(
        self, conn: sqlite3.Connection, paper_id: str
    ) -> tuple[str | None, bool]:
        rows = conn.execute(
            """
            SELECT provider, MAX(updated_at) AS last_ts
              FROM jobs
             WHERE paper_id = ? AND sent_to_cloud = 1 AND provider IS NOT NULL
             GROUP BY provider
             ORDER BY last_ts DESC
            """,
            (paper_id,),
        ).fetchall()
        providers = [str(r["provider"]) for r in rows if r["provider"]]
        has_default_mt = "default_mt" in providers
        model_providers = [p for p in providers if p != "default_mt"]
        primary_model = model_providers[0] if model_providers else None
        return primary_model, has_default_mt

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
            primary_model, has_default_mt = self._query_external_providers(conn, paper_id)
            sent_to_cloud = bool(primary_model or has_default_mt)
            cloud_provider = primary_model or ("default_mt" if has_default_mt else None)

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
            "sent_to_default_mt": has_default_mt,
        }

    async def delete_paper(self, paper_id: str) -> dict[str, Any]:
        # 1. Cancel all queued/running jobs for this paper first (§7.1, §9.9)
        await self.job_manager.cancel_paper_jobs(paper_id)

        with self.db.read_conn() as conn:
            paper = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
            if not paper:
                raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
            paper_title = paper["title"]
            primary_model, has_default_mt = self._query_external_providers(conn, paper_id)
            cloud_provider: str | None = primary_model or (
                "default_mt" if has_default_mt else None
            )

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

        # 3. Handle remote deletion if content was ever sent to cloud or external MT (§9.9 step 3)
        final_remote_status = "not_applicable"
        if has_default_mt and not primary_model:
            with self.db.write_tx() as conn:
                conn.execute(
                    "UPDATE deletion_requests SET remote_status = 'not_applicable', error_message = ?, updated_at = ? WHERE id = ?",
                    (_MT_UNDELETABLE_NOTE, now(), deletion_id),
                )
            final_remote_status = "not_applicable"
        elif primary_model:
            try:
                adapter = get_adapter(self.settings, override_provider=primary_model)
            except Exception:
                adapter = None

            if adapter is None or not adapter.supports_remote_deletion:
                err_msg = _merge_mt_note("提供方未提供删除接口", has_default_mt)
                with self.db.write_tx() as conn:
                    conn.execute(
                        "UPDATE deletion_requests SET remote_status = 'not_applicable', error_message = ?, updated_at = ? WHERE id = ?",
                        (err_msg, now(), deletion_id),
                    )
                final_remote_status = "not_applicable"
            else:
                res = await adapter.request_remote_deletion(paper_title)
                final_remote_status = res.status
                err_code = "REMOTE_DELETE_FAILED" if res.status == "failed" else None
                err_msg = _merge_mt_note(res.error, has_default_mt)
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
                        (res.status, res.reference, err_code, err_msg, now(), deletion_id),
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
                has_mt_note = _MT_UNDELETABLE_NOTE in str(row["error_message"] or "")
                err_msg = _merge_mt_note(res.error, has_mt_note)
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
                        (res.status, err_code, err_msg, now(), rec_id),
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
        has_mt_note = _MT_UNDELETABLE_NOTE in str(row["error_message"] or "")
        err_msg = _merge_mt_note(res.error, has_mt_note)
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
                (res.status, res.reference, err_code, err_msg, new_attempt, now(), deletion_id),
            )
            updated = conn.execute(
                "SELECT * FROM deletion_requests WHERE id = ?", (deletion_id,)
            ).fetchone()
            assert updated is not None
            return serialize_deletion_row(updated)
