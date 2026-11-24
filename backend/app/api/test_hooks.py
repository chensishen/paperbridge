from __future__ import annotations

import json
import os

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict

from ..db import connect, fetch_one
from ..errors import AppError
from ..models.factory import build_adapter, fake_cloud_adapter

router = APIRouter()


def ensure_test_hooks(request: Request) -> None:
    if not request.app.state.settings.test_hooks:
        raise AppError("NOT_FOUND", "接口不存在。", 404)


class FakeCloudBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_status: str = "pending"
    check_status: str = "confirmed"
    error: str | None = None
    reference: str = "fake-delete-1"


@router.post("/_test/fake-cloud")
def configure_fake_cloud(request: Request, body: FakeCloudBody) -> dict:
    ensure_test_hooks(request)
    adapter = fake_cloud_adapter()
    if adapter is None:
        build_adapter(request.app.state.settings)
        adapter = fake_cloud_adapter()
    if adapter is None:
        raise AppError("FAKE_CLOUD_NOT_ACTIVE", "FakeCloud 未启用。", 409)
    adapter.state.request_status = body.request_status
    adapter.state.check_status = body.check_status
    adapter.state.error = body.error
    adapter.state.reference = body.reference
    return {"ok": True}


@router.post("/_test/break-anchor/{note_id}")
def break_anchor(request: Request, note_id: str) -> dict:
    ensure_test_hooks(request)
    row = fetch_one("SELECT * FROM notes WHERE id=?", (note_id,))
    if not row:
        raise AppError("NOTE_NOT_FOUND", "笔记不存在。", 404)
    anchor = json.loads(row["anchor"])
    anchor["text_hash"] = "invalidated"
    with connect() as conn:
        conn.execute(
            "UPDATE notes SET anchor=? WHERE id=?",
            (json.dumps(anchor, ensure_ascii=False), note_id),
        )
        conn.commit()
    return {"ok": True}


@router.post("/_test/set-clock")
def set_clock(request: Request, value: str) -> dict:
    ensure_test_hooks(request)
    os.environ["PB_FIXED_NOW"] = value
    return {"ok": True, "now": value}
