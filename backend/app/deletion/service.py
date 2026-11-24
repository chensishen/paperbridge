from __future__ import annotations

import asyncio
import shutil
import uuid
from typing import Any

from ..clock import iso_now
from ..config import Settings
from ..db import fetch_all, fetch_one, transaction
from ..errors import AppError
from ..models import build_adapter


def deletion_summary(paper_id: str) -> dict[str, Any]:
    paper = fetch_one("SELECT * FROM papers WHERE id=?", (paper_id,))
    if not paper:
        raise AppError("PAPER_NOT_FOUND", "论文不存在。", 404)
    return {
        "paper": paper,
        "notes": fetch_one("SELECT COUNT(*) AS count FROM notes WHERE paper_id=?", (paper_id,))[
            "count"
        ],
        "answers": fetch_one(
            "SELECT COUNT(*) AS count FROM answers WHERE paper_id=?", (paper_id,)
        )["count"],
        "translations": fetch_one(
            "SELECT COUNT(*) AS count FROM translations WHERE paper_id=?", (paper_id,)
        )["count"],
        "cloud_sent": bool(
            fetch_one(
                "SELECT id FROM jobs WHERE paper_id=? AND sent_to_cloud=1 LIMIT 1",
                (paper_id,),
            )
        ),
    }


async def delete_paper(
    manager,
    settings: Settings,
    paper_id: str,
) -> dict[str, Any]:
    summary = deletion_summary(paper_id)
    paper = summary["paper"]
    jobs = fetch_all(
        "SELECT * FROM jobs WHERE paper_id=? ORDER BY created_at DESC",
        (paper_id,),
    )
    for job in jobs:
        if job["status"] in {"queued", "running"}:
            try:
                manager.cancel(job["id"])
            except AppError:
                pass
    cloud_job = next((job for job in jobs if job["sent_to_cloud"]), None)
    provider = cloud_job["provider"] if cloud_job else None
    source_dir = settings.papers_dir / paper_id
    trash_dir = settings.papers_dir / f".trash-{paper_id}"
    moved = False
    if source_dir.exists():
        source_dir.rename(trash_dir)
        moved = True

    deletion_id = uuid.uuid4().hex
    now = iso_now()
    try:
        with transaction() as conn:
            conn.execute("DELETE FROM jobs WHERE paper_id=?", (paper_id,))
            conn.execute("DELETE FROM papers WHERE id=?", (paper_id,))
            conn.execute(
                "INSERT INTO deletion_requests(id,target_kind,target_id,target_label,provider,"
                "local_status,remote_status,created_at,updated_at) "
                "VALUES(?,'paper',?,?,?,'local_cleared','not_applicable',?,?)",
                (deletion_id, paper_id, paper["title"], provider, now, now),
            )
    except Exception:
        if moved:
            trash_dir.rename(source_dir)
        raise
    shutil.rmtree(trash_dir, ignore_errors=True)

    remote_status = "not_applicable"
    if provider:
        adapter = build_adapter(settings)
        if adapter.supports_remote_deletion:
            try:
                result = await adapter.request_remote_deletion(paper["title"])
                remote_status = result.status
                with transaction() as conn:
                    conn.execute(
                        "UPDATE deletion_requests SET remote_status=?,remote_reference=?,"
                        "error_code=?,error_message=?,updated_at=? WHERE id=?",
                        (
                            result.status,
                            result.reference,
                            "REMOTE_DELETE_FAILED" if result.status == "failed" else None,
                            result.error,
                            iso_now(),
                            deletion_id,
                        ),
                    )
            except Exception as exc:
                remote_status = "failed"
                with transaction() as conn:
                    conn.execute(
                        "UPDATE deletion_requests SET remote_status='failed',error_code=?,"
                        "error_message=?,updated_at=? WHERE id=?",
                        ("REMOTE_DELETE_FAILED", type(exc).__name__, iso_now(), deletion_id),
                    )
    return {"deletion_id": deletion_id, "remote_status": remote_status}


async def refresh_pending(settings: Settings, record: dict[str, Any]) -> dict[str, Any]:
    if record["remote_status"] != "pending" or not record.get("remote_reference"):
        return record
    adapter = build_adapter(settings)
    if not adapter.supports_remote_deletion:
        return record
    try:
        result = await asyncio.wait_for(
            adapter.check_remote_deletion(record["remote_reference"]),
            timeout=15,
        )
        with transaction() as conn:
            conn.execute(
                "UPDATE deletion_requests SET remote_status=?,error_code=?,error_message=?,"
                "updated_at=? WHERE id=?",
                (
                    result.status,
                    "REMOTE_DELETE_FAILED" if result.status == "failed" else None,
                    result.error,
                    iso_now(),
                    record["id"],
                ),
            )
        record.update(remote_status=result.status, error_message=result.error)
    except Exception:
        pass
    return record
