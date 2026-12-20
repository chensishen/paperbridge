"""Independent admin authentication, token management, and shared-password reset endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StrictInt

from app.config import Settings
from app.security import LlmAccessManager

router = APIRouter(prefix="/api/admin", tags=["admin"])

NO_STORE_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}


class AdminLoginRequest(BaseModel):
    username: str = Field(default="", max_length=128)
    password: str = Field(default="", max_length=512)


class IssueTokenRequest(BaseModel):
    name: str = Field(max_length=64)
    ttl_seconds: StrictInt


class AdminResetPasswordRequest(BaseModel):
    new_password: str = Field(max_length=512)


@router.post("/login")
async def admin_login(payload: AdminLoginRequest, request: Request) -> JSONResponse:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    client_key = llm_access.client_key_from_request(request)
    token, expires_in, username = llm_access.admin_login(
        payload.username,
        payload.password,
        settings,
        client_key,
    )
    return JSONResponse(
        status_code=200,
        content={"token": token, "expires_in": expires_in, "username": username},
        headers=NO_STORE_HEADERS,
    )


@router.post("/logout", status_code=204)
async def admin_logout(request: Request) -> Response:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    llm_access.admin_logout(request, settings)
    return Response(status_code=204, headers=NO_STORE_HEADERS)


@router.get("/tokens")
async def list_tokens(request: Request) -> JSONResponse:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    items = llm_access.list_active_tokens(request, settings)
    return JSONResponse(
        status_code=200,
        content={"items": items},
        headers=NO_STORE_HEADERS,
    )


@router.post("/tokens")
async def issue_token(payload: IssueTokenRequest, request: Request) -> JSONResponse:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    token, expires_in = llm_access.issue_llm_token(
        payload.name,
        payload.ttl_seconds,
        request,
        settings,
    )
    return JSONResponse(
        status_code=200,
        content={"token": token, "expires_in": expires_in},
        headers=NO_STORE_HEADERS,
    )


@router.delete("/tokens/{token_id}", status_code=204)
async def revoke_single_token(token_id: str, request: Request) -> Response:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    llm_access.revoke_token_by_id(token_id, request, settings)
    return Response(status_code=204, headers=NO_STORE_HEADERS)


@router.delete("/tokens", status_code=204)
async def revoke_other_tokens(request: Request) -> Response:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    llm_access.revoke_all_except(request, settings)
    return Response(status_code=204, headers=NO_STORE_HEADERS)


@router.put("/password", status_code=204)
async def reset_shared_password(
    payload: AdminResetPasswordRequest,
    request: Request,
) -> Response:
    settings: Settings = request.app.state.settings
    llm_access: LlmAccessManager = request.app.state.llm_access
    llm_access.admin_reset_password(payload.new_password, request, settings)
    return Response(status_code=204, headers=NO_STORE_HEADERS)
