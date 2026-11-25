"""Environment-driven application configuration."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    provider: str
    api_format: str
    openai_base_url: str
    openai_api_key: str
    openai_model: str
    anthropic_base_url: str
    anthropic_api_key: str
    anthropic_model: str
    gemini_base_url: str
    gemini_api_key: str
    gemini_model: str
    max_pdf_mb: int
    max_pages: int
    confirm_chars: int
    test_hooks: bool
    serve_static: bool
    model_timeout_sec: float = 55.0

    @property
    def db_path(self) -> Path:
        return self.data_dir / "paperbridge.db"

    @property
    def papers_dir(self) -> Path:
        return self.data_dir / "papers"

    @property
    def max_pdf_bytes(self) -> int:
        return self.max_pdf_mb * 1024 * 1024


def load_settings() -> Settings:
    data_dir = Path(os.environ.get("PB_DATA_DIR", "./data")).resolve()
    provider = os.environ.get("PB_PROVIDER", "mock").strip().lower() or "mock"
    api_format = os.environ.get("PB_API_FORMAT", "auto").strip().lower() or "auto"

    openai_base = (
        os.environ.get("PB_OPENAI_BASE_URL", "").strip()
        or os.environ.get("PB_API_BASE_URL", "").strip()
    )
    openai_key = (
        os.environ.get("PB_OPENAI_API_KEY", "").strip()
        or os.environ.get("PB_API_KEY", "").strip()
    )
    openai_model = (
        os.environ.get("PB_OPENAI_MODEL", "").strip()
        or os.environ.get("PB_MODEL", "").strip()
    )

    anthropic_base = os.environ.get("PB_ANTHROPIC_BASE_URL", "").strip() or openai_base
    anthropic_key = os.environ.get("PB_ANTHROPIC_API_KEY", "").strip() or openai_key
    anthropic_model = os.environ.get("PB_ANTHROPIC_MODEL", "").strip() or openai_model

    gemini_base = os.environ.get("PB_GEMINI_BASE_URL", "").strip() or openai_base
    gemini_key = os.environ.get("PB_GEMINI_API_KEY", "").strip() or openai_key
    gemini_model = os.environ.get("PB_GEMINI_MODEL", "").strip() or openai_model

    max_pdf_mb = int(os.environ.get("PB_MAX_PDF_MB", "20") or "20")
    max_pages = int(os.environ.get("PB_MAX_PAGES", "200") or "200")
    confirm_chars = int(os.environ.get("PB_CONFIRM_CHARS", "50000") or "50000")
    test_hooks = os.environ.get("PB_TEST_HOOKS", "").strip() == "1"
    serve_static = os.environ.get("PB_SERVE_STATIC", "").strip() == "1"
    model_timeout_sec = float(os.environ.get("PB_MODEL_TIMEOUT_SEC", "55") or "55")

    return Settings(
        data_dir=data_dir,
        provider=provider,
        api_format=api_format,
        openai_base_url=openai_base,
        openai_api_key=openai_key,
        openai_model=openai_model,
        anthropic_base_url=anthropic_base,
        anthropic_api_key=anthropic_key,
        anthropic_model=anthropic_model,
        gemini_base_url=gemini_base,
        gemini_api_key=gemini_key,
        gemini_model=gemini_model,
        max_pdf_mb=max_pdf_mb,
        max_pages=max_pages,
        confirm_chars=confirm_chars,
        test_hooks=test_hooks,
        serve_static=serve_static,
        model_timeout_sec=model_timeout_sec,
    )
