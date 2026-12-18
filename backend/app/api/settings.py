"""Provider status and cloud consent management endpoints (§7.3, §7.4, §8)."""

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
from app.security import LlmAccessManager, resolve_llm_access_mode

router = APIRouter(prefix="/api/settings", tags=["settings"])


class ConsentRequest(BaseModel):
    provider: str
    mode: Literal["session", "always"]


class UnlockRequest(BaseModel):
    password: str = Field(default="", max_length=512)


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
        "llm_access": resolve_llm_access_mode(settings),
    }


@router.post("/unlock")
async def unlock_llm_access(payload: UnlockRequest, request: Request) -> JSONResponse:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    client_key = llm_access.client_key_from_request(request)
    token, expires_in = llm_access.unlock(payload.password, settings, client_key)
    return JSONResponse(
        status_code=200,
        content={"token": token, "expires_in": expires_in},
        headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
    )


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
