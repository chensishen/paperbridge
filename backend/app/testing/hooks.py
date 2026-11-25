"""Test-only HTTP endpoints mounted solely when PB_TEST_HOOKS=1 (§12.1)."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.clock import now, set_override_now
from app.errors import AppError
from app.testing.fake_cloud import fake_cloud_state

router = APIRouter(prefix="/api/_test", tags=["test-hooks"])


class FakeCloudConfigPayload(BaseModel):
    request_status: str | None = None
    request_reference: str | None = "del-ref-001"
    request_error: str | None = None
    check_status: str | None = None
    check_error: str | None = None
    supports_remote_deletion: bool | None = None
    reset: bool = False


class SetClockPayload(BaseModel):
    now: str | None = None
    poll_pending_deletions: bool = False


@router.post("/fake-cloud")
async def configure_fake_cloud(payload: FakeCloudConfigPayload) -> dict[str, Any]:
    if payload.reset:
        fake_cloud_state.reset()
    if payload.request_status is not None:
        fake_cloud_state.request_status = payload.request_status
    if payload.request_reference is not None:
        fake_cloud_state.request_reference = payload.request_reference
    if payload.request_error is not None:
        fake_cloud_state.request_error = payload.request_error
    if payload.check_status is not None:
        fake_cloud_state.check_status = payload.check_status
    if payload.check_error is not None:
        fake_cloud_state.check_error = payload.check_error
    if payload.supports_remote_deletion is not None:
        fake_cloud_state.supports_remote_deletion = payload.supports_remote_deletion
    return {
        "ok": True,
        "request_status": fake_cloud_state.request_status,
        "check_status": fake_cloud_state.check_status,
        "supports_remote_deletion": fake_cloud_state.supports_remote_deletion,
    }


@router.post("/break-anchor/{note_id}")
async def break_note_anchor(note_id: str, request: Request) -> dict[str, Any]:
    db = request.app.state.db
    with db.write_tx() as conn:
        row = conn.execute("SELECT id, anchor FROM notes WHERE id = ?", (note_id,)).fetchone()
        if not row:
            raise AppError("NOTE_NOT_FOUND", "未找到指定笔记。", status_code=404)
        anchor = json.loads(row["anchor"])
        anchor["paragraph_id"] = "deadbeef_missing_para"
        anchor["paragraph_ids"] = ["deadbeef_missing_para"]
        anchor["text_hash"] = "0" * 64
        anchor["quote"] = "zzzxxyy_nonexistent_quote_token_99887766"
        anchor["prefix"] = "zzzxxyy_prefix"
        anchor["suffix"] = "zzzxxyy_suffix"
        conn.execute(
            "UPDATE notes SET paragraph_id = ?, anchor = ?, updated_at = ? WHERE id = ?",
            ("deadbeef_missing_para", json.dumps(anchor, ensure_ascii=False), now(), note_id),
        )
    return {"ok": True, "note_id": note_id}


@router.post("/set-clock")
async def set_test_clock(payload: SetClockPayload, request: Request) -> dict[str, Any]:
    set_override_now(payload.now)
    deletion_service = getattr(request.app.state, "deletion_service", None)
    polled = 0
    if payload.poll_pending_deletions and deletion_service is not None:
        polled = await deletion_service.poll_pending_once()
    return {"ok": True, "now": now(), "polled": polled}
