"""Unified API error definitions and FastAPI exception handlers."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException


class AppError(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        status_code: int = 400,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details or {}
        self.headers = headers or {}


def register_error_handlers(app: FastAPI, spa_dist: Path | None = None) -> None:
    dist_root = spa_dist.resolve() if (spa_dist is not None and spa_dist.is_dir()) else None

    @app.exception_handler(AppError)
    async def handle_app_error(_request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            headers=exc.headers or None,
            content={
                "error": {
                    "code": exc.code,
                    "message": exc.message,
                    "details": exc.details,
                }
            },
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(request: Request, exc: StarletteHTTPException) -> Response:
        path = request.url.path
        is_api_or_asset = (
            path == "/api"
            or path.startswith("/api/")
            or path.startswith("/assets/")
            or path.startswith("/pdfjs/")
        )
        if (
            exc.status_code == 404
            and dist_root is not None
            and request.method in ("GET", "HEAD")
            and not is_api_or_asset
        ):
            rel_path = path.lstrip("/")
            if rel_path:
                candidate = (dist_root / rel_path).resolve()
                if candidate.is_file() and candidate.is_relative_to(dist_root):
                    return FileResponse(str(candidate))
            index_file = dist_root / "index.html"
            if index_file.is_file():
                return FileResponse(str(index_file))

        if exc.status_code == 404:
            return JSONResponse(
                status_code=404,
                content={
                    "error": {
                        "code": "NOT_FOUND",
                        "message": "未找到请求的资源或接口路径。",
                        "details": {},
                    }
                },
            )
        if exc.status_code == 405:
            return JSONResponse(
                status_code=405,
                headers=dict(exc.headers) if exc.headers else None,
                content={
                    "error": {
                        "code": "METHOD_NOT_ALLOWED",
                        "message": "不支持的请求方法。",
                        "details": {},
                    }
                },
            )
        return JSONResponse(
            status_code=exc.status_code,
            headers=dict(exc.headers) if exc.headers else None,
            content={
                "error": {
                    "code": "HTTP_ERROR",
                    "message": str(exc.detail or "请求处理失败。"),
                    "details": {},
                }
            },
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        # Sanitize validation errors so raw input values (questions, keys) are not echoed verbatim
        fields = [
            ".".join(str(loc) for loc in err.get("loc", []))
            for err in exc.errors()
        ]
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "VALIDATION",
                    "message": "请求参数不合法，请检查输入格式后重试。",
                    "details": {"fields": fields},
                }
            },
        )
