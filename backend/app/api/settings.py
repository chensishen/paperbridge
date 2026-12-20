"""Provider status, unlock/lock, and cloud consent management endpoints (§7.3, §7.4, §8)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.clock import now
from app.config import Settings
from app.db import Database
from app.errors import AppError
from app.models.mock import get_adapter
from app.security import (
    LlmAccessManager,
    can_manage_password,
    is_admin_enabled,
    is_password_store_corrupted,
    resolve_llm_access_mode,
)

router = APIRouter(prefix="/api/settings", tags=["settings"])

NO_STORE_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}


class ConsentRequest(BaseModel):
    provider: str
    mode: Literal["session", "always"]


class UnlockRequest(BaseModel):
    password: str = Field(default="", max_length=512)
    token: str = Field(default="", max_length=2048)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(max_length=512)
    new_password: str = Field(max_length=512)


@router.get("/provider")
async def get_provider_settings(request: Request) -> dict[str, Any]:
    settings: Settings = request.app.state.settings
    db: Database = request.app.state.db
    try:
        adapter = get_adapter(settings)
        name = adapter.name
        api_format = adapter.api_format
        is_cloud = adapter.is_cloud
        model = adapter.model
        configured = adapter.configured
    except AppError:
        name = settings.provider
        api_format = settings.api_format
        is_cloud = name != "mock"
        model = None
        configured = False

    consent_mode: str | None = None
    with db.read_conn() as conn:
        row = conn.execute(
            "SELECT mode FROM provider_consents WHERE provider = ?", (name,)
        ).fetchone()
        if row:
            consent_mode = row["mode"]

    # NEVER expose API keys or passwords in this or any other API response (§0 rule 6, §7.3, T-49)
    return {
        "name": name,
        "api_format": api_format,
        "is_cloud": is_cloud,
        "model": model,
        "configured": configured,
        "consent": consent_mode,
        "confirm_chars": settings.confirm_chars,
        "model_timeout_sec": settings.model_timeout_sec,
        "llm_access": resolve_llm_access_mode(settings),
        "password_store_corrupted": is_password_store_corrupted(settings),
        "password_management": can_manage_password(settings),
        "admin_enabled": is_admin_enabled(settings),
    }


@router.post("/unlock")
async def unlock_llm_access(payload: UnlockRequest, request: Request) -> JSONResponse:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    client_key = llm_access.client_key_from_request(request)

    fields = payload.model_fields_set
    if "password" in fields and "token" in fields:
        raise AppError("VALIDATION", "不能同时提交密码和访问令牌。", status_code=422)

    if "token" in fields:
        token, expires_in = llm_access.unlock_with_token(payload.token, settings, client_key)
    else:
        token, expires_in = llm_access.unlock(payload.password, settings, client_key)

    return JSONResponse(
        status_code=200,
        content={"token": token, "expires_in": expires_in},
        headers=NO_STORE_HEADERS,
    )


@router.post("/lock", status_code=204)
async def lock_llm_access(request: Request) -> Response:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    llm_access.lock_request(request, settings)
    return Response(status_code=204, headers=NO_STORE_HEADERS)


@router.put("/password", status_code=204)
async def update_llm_password(payload: ChangePasswordRequest, request: Request) -> Response:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    client_key = llm_access.client_key_from_request(request)
    llm_access.change_password(
        payload.current_password,
        payload.new_password,
        settings,
        client_key,
    )
    return Response(status_code=204, headers=NO_STORE_HEADERS)


@router.post("/consent", status_code=204)
async def grant_consent(payload: ConsentRequest, request: Request) -> Response:
    db: Database = request.app.state.db
    with db.write_tx() as conn:
        conn.execute(
            """
            INSERT INTO provider_consents(provider, mode, granted_at)
            VALUES (?, ?, ?)
            ON CONFLICT(provider) DO UPDATE SET
              mode = excluded.mode,
              granted_at = excluded.granted_at
            """,
            (payload.provider.strip(), payload.mode, now()),
        )
    return Response(status_code=204)


@router.delete("/consent/{provider}", status_code=204)
async def revoke_consent(provider: str, request: Request) -> Response:
    db: Database = request.app.state.db
    with db.write_tx() as conn:
        conn.execute("DELETE FROM provider_consents WHERE provider = ?", (provider.strip(),))
    return Response(status_code=204)
