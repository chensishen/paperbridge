from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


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
    status: str
    reference: str | None
    error: str | None = None


class ModelAdapter(Protocol):
    name: str
    is_cloud: bool
    model: str | None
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
