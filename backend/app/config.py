from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(override=False)


def _flag(name: str) -> bool:
    return os.getenv(name, "").strip() == "1"


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    provider: str
    openai_base_url: str
    openai_api_key: str
    openai_model: str
    max_pdf_mb: int
    max_pages: int
    fixed_now: str | None
    test_hooks: bool
    confirm_chars: int

    @classmethod
    def from_env(cls) -> Settings:
        data_dir = Path(os.getenv("PB_DATA_DIR", "./data")).expanduser().resolve()
        return cls(
            data_dir=data_dir,
            provider=os.getenv("PB_PROVIDER", "mock").strip().lower(),
            openai_base_url=os.getenv("PB_OPENAI_BASE_URL", "").strip(),
            openai_api_key=os.getenv("PB_OPENAI_API_KEY", "").strip(),
            openai_model=os.getenv("PB_OPENAI_MODEL", "").strip(),
            max_pdf_mb=int(os.getenv("PB_MAX_PDF_MB", "20")),
            max_pages=int(os.getenv("PB_MAX_PAGES", "200")),
            fixed_now=os.getenv("PB_FIXED_NOW") or None,
            test_hooks=_flag("PB_TEST_HOOKS"),
            confirm_chars=int(os.getenv("PB_CONFIRM_CHARS", "50000")),
        )

    @property
    def db_path(self) -> Path:
        return self.data_dir / "paperbridge.db"

    @property
    def papers_dir(self) -> Path:
        return self.data_dir / "papers"

    @property
    def temp_dir(self) -> Path:
        return self.data_dir / "tmp"

    @property
    def provider_configured(self) -> bool:
        return self.provider == "mock" or (
            self.provider == "fake_cloud" and self.test_hooks
        ) or (
            self.provider == "openai_compat"
            and bool(self.openai_base_url and self.openai_api_key and self.openai_model)
        )
