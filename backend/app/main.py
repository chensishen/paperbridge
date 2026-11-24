from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .api import answers, deletions, glossary, jobs, notes, papers, test_hooks, translations
from .api import settings as settings_api
from .config import Settings
from .db import check_fts5, init_db
from .errors import AppError
from .jobs.manager import JobManager

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
settings = Settings.from_env()
init_db(settings)
manager = JobManager(settings)


@asynccontextmanager
async def lifespan(app: FastAPI):
    manager.recover_stale()
    yield


app = FastAPI(title="PaperBridge", version="1.0.0", lifespan=lifespan)
app.state.settings = settings
app.state.jobs = manager
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:8765",
        "http://localhost:8765",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(AppError)
async def app_error_handler(request: Request, exc: AppError):
    del request
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": {"code": exc.code, "message": exc.message, "details": exc.details}},
    )


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    del request
    return JSONResponse(
        status_code=422,
        content={
            "error": {
                "code": "VALIDATION",
                "message": "请求参数不合法。",
                "details": exc.errors(),
            }
        },
    )


@app.get("/api/health")
def health() -> dict:
    return {
        "ok": True,
        "fts5": check_fts5(),
        "provider": settings.provider,
    }


for router in [
    papers.router,
    answers.router,
    jobs.router,
    notes.router,
    settings_api.router,
    glossary.router,
    translations.router,
    deletions.router,
    test_hooks.router,
]:
    app.include_router(router, prefix="/api")

dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if dist.exists():
    app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
