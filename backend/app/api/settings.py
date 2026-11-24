from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict

from ..clock import iso_now
from ..db import execute, fetch_one

router = APIRouter()
session_consents: set[str] = set()


class ConsentBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str
    mode: Literal["session", "always"]


@router.get("/settings/provider")
def provider_settings(request: Request) -> dict:
    settings = request.app.state.settings
    consent = fetch_one(
        "SELECT mode FROM provider_consents WHERE provider=?",
        (settings.provider,),
    )
    if settings.provider in session_consents:
        mode = "session"
    elif consent:
        mode = consent["mode"]
    else:
        mode = None
    configured = settings.provider_configured
    if settings.provider == "fake_cloud" and not settings.test_hooks:
        configured = False
    return {
        "name": settings.provider,
        "is_cloud": settings.provider in {"openai_compat", "fake_cloud"},
        "model": settings.openai_model or None,
        "configured": configured,
        "consent": mode,
    }


@router.post("/settings/consent", status_code=204)
def set_consent(body: ConsentBody) -> Response:
    if body.mode == "session":
        session_consents.add(body.provider)
        return Response(status_code=204)
    execute(
        "INSERT INTO provider_consents(provider,mode,granted_at) VALUES(?,?,?) "
        "ON CONFLICT(provider) DO UPDATE SET mode=excluded.mode,granted_at=excluded.granted_at",
        (body.provider, body.mode, iso_now()),
    )
    session_consents.discard(body.provider)
    return Response(status_code=204)


@router.delete("/settings/consent/{provider}", status_code=204)
def revoke_consent(provider: str) -> Response:
    session_consents.discard(provider)
    execute("DELETE FROM provider_consents WHERE provider=?", (provider,))
    return Response(status_code=204)


@router.get("/settings")
def full_settings(request: Request) -> dict:
    provider = provider_settings(request)
    return {
        "provider": provider,
        "single_key_shortcuts": True,
        "data_dir": str(request.app.state.settings.data_dir),
    }
