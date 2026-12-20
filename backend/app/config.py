"""Environment-driven application configuration."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

logger = logging.getLogger("paperbridge.config")

DEFAULT_ALLOWED_ORIGINS: tuple[str, ...] = (
    "http://127.0.0.1:8765",
    "http://localhost:8765",
    "http://127.0.0.1:8766",
    "http://localhost:8766",
    "http://127.0.0.1:5173",
    "http://localhost:5173",
)


def parse_allowed_origins(raw: str) -> tuple[str, ...]:
    """Parse comma-separated exact origins (scheme://host[:port]), rejecting wildcards and paths."""
    cleaned = raw.strip()
    if not cleaned:
        return DEFAULT_ALLOWED_ORIGINS

    origins: list[str] = []
    seen: set[str] = set()
    for part in cleaned.split(","):
        candidate = part.strip().rstrip("/")
        if not candidate:
            continue
        if "*" in candidate:
            logger.warning("Ignoring wildcard CORS origin entry in PB_ALLOWED_ORIGINS")
            continue
        parsed = urlparse(candidate)
        if (
            parsed.scheme.lower() not in ("http", "https")
            or not parsed.netloc
            or parsed.path
            or parsed.params
            or parsed.query
            or parsed.fragment
            or parsed.username is not None
            or parsed.password is not None
        ):
            logger.warning("Ignoring malformed CORS origin entry in PB_ALLOWED_ORIGINS")
            continue
        exact = f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"
        if exact not in seen:
            seen.add(exact)
            origins.append(exact)
    return tuple(origins)


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    provider: str
    api_format: str
    openai_base_url: str
    openai_api_key: str = field(repr=False)
    openai_model: str
    anthropic_base_url: str
    anthropic_api_key: str = field(repr=False)
    anthropic_model: str
    gemini_base_url: str
    gemini_api_key: str = field(repr=False)
    gemini_model: str
    max_pdf_mb: int
    max_pages: int
    confirm_chars: int
    test_hooks: bool
    serve_static: bool
    model_timeout_sec: float = 55.0
    allowed_origins: tuple[str, ...] = DEFAULT_ALLOWED_ORIGINS
    llm_password: str = field(default="", repr=False)
    password_management: bool = False
    llm_token_ttl_sec: int = 1800
    admin_username: str = "admin"
    admin_password: str = field(default="", repr=False)
    admin_token_ttl_sec: int = 1800
    trust_proxy: bool = False
    static_dir: Path | None = None

    @property
    def db_path(self) -> Path:
        return self.data_dir / "paperbridge.db"

    @property
    def papers_dir(self) -> Path:
        return self.data_dir / "papers"

    @property
    def llm_password_file(self) -> Path:
        return self.data_dir / "llm_password.json"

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
    allowed_origins = parse_allowed_origins(os.environ.get("PB_ALLOWED_ORIGINS", ""))
    llm_password = os.environ.get("PB_LLM_PASSWORD", "").strip()
    password_management = os.environ.get("PB_PASSWORD_MANAGEMENT", "").strip() == "1"
    raw_ttl = os.environ.get("PB_LLM_TOKEN_TTL_SEC", "1800").strip() or "1800"
    llm_token_ttl_sec = max(1, int(raw_ttl))
    admin_username = os.environ.get("PB_ADMIN_USERNAME", "admin").strip() or "admin"
    admin_password = os.environ.get("PB_ADMIN_PASSWORD", "").strip()
    raw_admin_ttl = os.environ.get("PB_ADMIN_TOKEN_TTL_SEC", "1800").strip() or "1800"
    admin_token_ttl_sec = max(1, int(raw_admin_ttl))
    trust_proxy = os.environ.get("PB_TRUST_PROXY", "").strip() == "1"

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
        allowed_origins=allowed_origins,
        llm_password=llm_password,
        password_management=password_management,
        llm_token_ttl_sec=llm_token_ttl_sec,
        admin_username=admin_username,
        admin_password=admin_password,
        admin_token_ttl_sec=admin_token_ttl_sec,
        trust_proxy=trust_proxy,
    )
