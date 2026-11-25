"""FastAPI application entry point."""

from __future__ import annotations

import logging
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.clock import now
from app.config import Settings, load_settings
from app.db import Database, check_fts5_support
from app.errors import register_error_handlers

logger = logging.getLogger("paperbridge")

ALLOWED_ORIGINS = [
    "http://127.0.0.1:8765",
    "http://localhost:8765",
    "http://127.0.0.1:5173",
    "http://localhost:5173",
]


def cleanup_startup_state(db: Database, settings: Settings) -> None:
    """Clean leftover session consents, trash dirs, and unfinished jobs on startup."""
    settings.papers_dir.mkdir(parents=True, exist_ok=True)
    for item in settings.papers_dir.iterdir():
        if item.name.startswith(".trash-") or item.name.startswith(".tmp-"):
            shutil.rmtree(item, ignore_errors=True)

    ts = now()
    with db.write_tx() as conn:
        # Session consents expire on backend restart (§7.4)
        conn.execute("DELETE FROM provider_consents WHERE mode = 'session'")
        # Leftover queued/running jobs become failed SERVER_RESTARTED (§7.2)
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

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        db.initialize()
        cleanup_startup_state(db, settings)
        logger.info("event=startup provider=%s", settings.provider)
        yield
        job_manager = getattr(app.state, "job_manager", None)
        if job_manager is not None:
            await job_manager.shutdown()

    app = FastAPI(title="PaperBridge", version="1.3.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.db = db

    app.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
    )

    register_error_handlers(app)

    @app.get("/api/health")
    async def health() -> dict[str, object]:
        return {
            "ok": True,
            "fts5": check_fts5_support(),
            "provider": app.state.settings.provider,
        }

    # Test hooks mounted ONLY when PB_TEST_HOOKS=1 (§12.1)
    if settings.test_hooks:
        from app.testing.hooks import router as test_hooks_router

        app.include_router(test_hooks_router)

    # Serve static frontend dist when built and PB_SERVE_STATIC=1 or dist exists in run mode
    frontend_dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
    if settings.serve_static and frontend_dist.is_dir():
        assets_dir = frontend_dist / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")
        pdfjs_dir = frontend_dist / "pdfjs"
        if pdfjs_dir.is_dir():
            app.mount("/pdfjs", StaticFiles(directory=str(pdfjs_dir)), name="pdfjs")

        @app.get("/{full_path:path}")
        async def serve_spa(full_path: str) -> FileResponse:
            candidate = (frontend_dist / full_path).resolve()
            if (
                full_path
                and candidate.is_file()
                and frontend_dist.resolve() in candidate.parents
            ):
                return FileResponse(str(candidate))
            return FileResponse(str(frontend_dist / "index.html"))

    return app


app = create_app()
