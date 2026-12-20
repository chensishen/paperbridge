"""FastAPI application entry point."""

from __future__ import annotations

import logging
import mimetypes
import shutil
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.api.admin import router as admin_router
from app.api.deletions import router as deletions_router
from app.api.glossary import router as glossary_router
from app.api.jobs import router as jobs_router
from app.api.notes import router as notes_router
from app.api.papers import router as papers_router
from app.api.papers import run_import_job
from app.api.qa import router as qa_router
from app.api.scopes import router as scopes_router
from app.api.search import router as search_router
from app.api.settings import router as settings_router
from app.clock import now
from app.config import Settings, load_settings
from app.db import Database, check_fts5_support
from app.deletion.service import DeletionService
from app.errors import register_error_handlers
from app.jobs.manager import JobContext, JobManager
from app.qa.pipeline import run_qa_job, run_selection_translate_job
from app.security import LlmAccessManager

mimetypes.add_type("text/javascript", ".mjs")
logger = logging.getLogger("paperbridge")

CORS_EXPOSE_HEADERS = [
    "Accept-Ranges",
    "Content-Range",
    "Content-Length",
    "Content-Disposition",
    "X-PB-Export-Filename",
    "Retry-After",
]


def cleanup_startup_state(db: Database, settings: Settings) -> None:
    """Clean leftover session consents, trash dirs, and unfinished jobs on startup."""
    settings.papers_dir.mkdir(parents=True, exist_ok=True)
    for item in settings.papers_dir.iterdir():
        if item.name.startswith(".trash-") or item.name.startswith(".tmp-"):
            shutil.rmtree(item, ignore_errors=True)

    ts = now()
    with db.write_tx() as conn:
        conn.execute("DELETE FROM provider_consents WHERE mode = 'session'")
        conn.execute(
            """
            UPDATE jobs
               SET status = 'failed',
                   error_code = 'SERVER_RESTARTED',
                   error_message = '本地服务曾重启，未完成的任务已中止，请重试。',
                   updated_at = ?
             WHERE status IN ('queued', 'running')
            """,
            (ts,),
        )


def create_app(custom_settings: Settings | None = None) -> FastAPI:
    settings = custom_settings or load_settings()
    if not check_fts5_support():
        raise RuntimeError(
            "当前 Python 的 sqlite3 未启用 FTS5 扩展，PaperBridge 需要 SQLite FTS5 支持才能启动。"
        )
    db = Database(settings.db_path)
    job_manager = JobManager(db=db, max_concurrency=2)
    deletion_service = DeletionService(db=db, settings=settings, job_manager=job_manager)

    async def _handle_import(ctx: JobContext) -> dict[str, object]:
        return await run_import_job(ctx, db, app.state.settings)

    async def _handle_qa(ctx: JobContext) -> dict[str, object]:
        return await run_qa_job(ctx, db, app.state.settings)

    async def _handle_translate(ctx: JobContext) -> dict[str, object]:
        if ctx.payload.get("mode") == "selection":
            return await run_selection_translate_job(ctx, db, app.state.settings)
        from app.qa.translator import run_batch_translate_job

        return await run_batch_translate_job(ctx, db, app.state.settings)

    job_manager.register_handler("import", _handle_import)
    job_manager.register_handler("ask", _handle_qa)
    job_manager.register_handler("explain", _handle_qa)
    job_manager.register_handler("translate", _handle_translate)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        db.initialize()
        cleanup_startup_state(db, settings)
        await deletion_service.poll_pending_once()
        logger.info("event=startup provider=%s", settings.provider)
        yield
        await job_manager.shutdown()

    app = FastAPI(title="PaperBridge", version="1.3.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.initial_llm_password = settings.llm_password
    app.state.initial_password_management = settings.password_management
    app.state.initial_admin_username = settings.admin_username
    app.state.initial_admin_password = settings.admin_password
    app.state.initial_admin_token_ttl_sec = settings.admin_token_ttl_sec
    app.state.db = db
    app.state.job_manager = job_manager
    app.state.deletion_service = deletion_service
    app.state.llm_access = LlmAccessManager(
        token_ttl_sec=settings.llm_token_ttl_sec,
        admin_token_ttl_sec=settings.admin_token_ttl_sec,
        trust_proxy=settings.trust_proxy,
    )

    @app.middleware("http")
    async def add_sensitive_cache_headers(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        response = await call_next(request)
        path = request.url.path
        if (
            path == "/api/admin"
            or path.startswith("/api/admin/")
            or path in ("/api/settings/unlock", "/api/settings/lock", "/api/settings/password")
        ):
            response.headers.setdefault("Cache-Control", "no-store")
            response.headers.setdefault("Pragma", "no-cache")
        return response

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.allowed_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=CORS_EXPOSE_HEADERS,
    )

    frontend_dist = settings.static_dir or (Path(__file__).resolve().parents[2] / "frontend" / "dist")
    spa_dist = frontend_dist if (settings.serve_static and frontend_dist.is_dir()) else None
    register_error_handlers(app, spa_dist=spa_dist)

    @app.get("/api/health")
    async def health() -> dict[str, object]:
        return {
            "ok": True,
            "fts5": check_fts5_support(),
            "provider": app.state.settings.provider,
        }

    app.include_router(papers_router)
    app.include_router(search_router)
    app.include_router(jobs_router)
    app.include_router(notes_router)
    app.include_router(scopes_router)
    app.include_router(qa_router)
    app.include_router(glossary_router)
    app.include_router(settings_router)
    app.include_router(admin_router)
    app.include_router(deletions_router)

    if settings.test_hooks:
        from app.testing.hooks import router as test_hooks_router

        app.include_router(test_hooks_router)

    if spa_dist is not None:
        assets_dir = spa_dist / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")
        pdfjs_dir = spa_dist / "pdfjs"
        if pdfjs_dir.is_dir():
            app.mount("/pdfjs", StaticFiles(directory=str(pdfjs_dir)), name="pdfjs")

    return app


app = create_app()
