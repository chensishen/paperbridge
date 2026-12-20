"""Test-only HTTP endpoints mounted solely when PB_TEST_HOOKS=1 (§12.1)."""

from __future__ import annotations

import json
import shutil
from dataclasses import replace
from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.clock import now, set_override_now
from app.errors import AppError
from app.qa.default_mt import reset_default_mt_cooldown
from app.testing.fake_cloud import fake_cloud_state

router = APIRouter(prefix="/api/_test", tags=["test-hooks"])


class SetProviderPayload(BaseModel):
    provider: str = "mock"
    api_format: str = "auto"
    openai_base_url: str = ""
    openai_api_key: str = ""
    openai_model: str = ""
    anthropic_base_url: str = ""
    anthropic_api_key: str = ""
    anthropic_model: str = ""
    gemini_base_url: str = ""
    gemini_api_key: str = ""
    gemini_model: str = ""
    confirm_chars: int | None = None
    model_timeout_sec: float | None = None
    llm_password: str | None = None
    password_management: bool | None = None
    llm_token_ttl_sec: int | None = None
    admin_username: str | None = None
    admin_password: str | None = None
    admin_token_ttl_sec: int | None = None


@router.post("/set-provider")
async def set_test_provider(payload: SetProviderPayload, request: Request) -> dict[str, Any]:
    cur = request.app.state.settings
    new_password = cur.llm_password if payload.llm_password is None else payload.llm_password.strip()
    new_password_management = (
        cur.password_management
        if payload.password_management is None
        else payload.password_management
    )
    new_ttl = (
        max(1, int(payload.llm_token_ttl_sec))
        if payload.llm_token_ttl_sec is not None
        else cur.llm_token_ttl_sec
    )
    new_admin_username = (
        cur.admin_username
        if payload.admin_username is None
        else (payload.admin_username.strip() or "admin")
    )
    new_admin_password = (
        cur.admin_password
        if payload.admin_password is None
        else payload.admin_password.strip()
    )
    new_admin_ttl = (
        max(1, int(payload.admin_token_ttl_sec))
        if payload.admin_token_ttl_sec is not None
        else cur.admin_token_ttl_sec
    )
    updated = replace(
        cur,
        provider=payload.provider,
        api_format=payload.api_format,
        openai_base_url=payload.openai_base_url,
        openai_api_key=payload.openai_api_key,
        openai_model=payload.openai_model,
        anthropic_base_url=payload.anthropic_base_url,
        anthropic_api_key=payload.anthropic_api_key,
        anthropic_model=payload.anthropic_model,
        gemini_base_url=payload.gemini_base_url,
        gemini_api_key=payload.gemini_api_key,
        gemini_model=payload.gemini_model,
        confirm_chars=payload.confirm_chars if payload.confirm_chars is not None else cur.confirm_chars,
        model_timeout_sec=(
            payload.model_timeout_sec
            if payload.model_timeout_sec is not None
            else cur.model_timeout_sec
        ),
        llm_password=new_password,
        password_management=new_password_management,
        llm_token_ttl_sec=new_ttl,
        admin_username=new_admin_username,
        admin_password=new_admin_password,
        admin_token_ttl_sec=new_admin_ttl,
    )
    request.app.state.settings = updated
    request.app.state.deletion_service.settings = updated
    if payload.llm_password is not None and new_password != cur.llm_password:
        request.app.state.llm_access.invalidate_llm_tokens()
    if (
        (payload.admin_password is not None and new_admin_password != cur.admin_password)
        or (payload.admin_username is not None and new_admin_username != cur.admin_username)
    ):
        request.app.state.llm_access.invalidate_admin_tokens()
    return {
        "ok": True,
        "provider": updated.provider,
        "api_format": updated.api_format,
        "confirm_chars": updated.confirm_chars,
    }


@router.post("/reset-db")
async def reset_test_db(request: Request) -> dict[str, Any]:
    db = request.app.state.db
    settings = request.app.state.settings
    job_manager = request.app.state.job_manager
    await job_manager.shutdown()
    set_override_now(None)
    reset_default_mt_cooldown()
    fake_cloud_state.reset()
    request.app.state.llm_access.reset()
    # Reset provider back to mock cleanly between E2E tests
    reset_settings = replace(
        settings,
        provider="mock",
        api_format="auto",
        openai_base_url="",
        openai_api_key="",
        openai_model="",
        anthropic_base_url="",
        anthropic_api_key="",
        anthropic_model="",
        gemini_base_url="",
        gemini_api_key="",
        gemini_model="",
        confirm_chars=50000,
        model_timeout_sec=55.0,
        llm_password=getattr(request.app.state, "initial_llm_password", ""),
        password_management=getattr(request.app.state, "initial_password_management", False),
        admin_username=getattr(request.app.state, "initial_admin_username", "admin"),
        admin_password=getattr(request.app.state, "initial_admin_password", ""),
        admin_token_ttl_sec=getattr(request.app.state, "initial_admin_token_ttl_sec", 1800),
    )
    request.app.state.settings = reset_settings
    request.app.state.deletion_service.settings = reset_settings
    settings.llm_password_file.unlink(missing_ok=True)
    with db.write_tx() as conn:
        for tbl in (
            "deletion_requests",
            "provider_consents",
            "glossary_terms",
            "translations",
            "jobs",
            "notes",
            "evidence",
            "answers",
            "reading_sessions",
            "paragraphs",
            "chapters",
            "papers",
        ):
            conn.execute(f"DELETE FROM {tbl}")
    if settings.papers_dir.exists():
        shutil.rmtree(settings.papers_dir, ignore_errors=True)
    settings.papers_dir.mkdir(parents=True, exist_ok=True)
    return {"ok": True}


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
