"""ModelAdapter protocol and shared data structures (§6.3)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Protocol

_SAFE_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$")


def is_safe_model_id(value: Any) -> bool:
    """Return True iff value is a safe printable ASCII model ID without traversal or controls."""
    if not isinstance(value, str):
        return False
    if not value or len(value) > 128 or not value.isascii():
        return False
    if not _SAFE_MODEL_ID_RE.fullmatch(value):
        return False
    if ".." in value or "//" in value or value.endswith("/"):
        return False
    return all(segment not in ("", ".", "..") for segment in value.split("/"))


@dataclass
class Passage:
    paragraph_id: str
    page: int
    text: str


@dataclass
class EvidenceClaim:
    paragraph_id: str
    quote: str


@dataclass
class AnswerResult:
    text: str
    evidence: list[EvidenceClaim]


@dataclass
class RemoteDeletionResult:
    status: str  # 'pending' | 'confirmed' | 'failed'
    reference: str | None
    error: str | None = None


class ModelAdapter(Protocol):
    name: str
    api_format: str
    is_cloud: bool
    model: str | None
    configured: bool
    supports_remote_deletion: bool

    async def rewrite_query(self, question: str) -> list[str]: ...

    async def answer(
        self,
        question: str,
        passages: list[Passage],
        kind: str,
        level: str | None,
        language: str,
        glossary: list[tuple[str, str]] | None = None,
    ) -> AnswerResult: ...

    async def translate(self, text: str, glossary: list[tuple[str, str]]) -> str: ...

    async def request_remote_deletion(self, paper_label: str) -> RemoteDeletionResult: ...

    async def check_remote_deletion(self, reference: str) -> RemoteDeletionResult: ...
