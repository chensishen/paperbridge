from __future__ import annotations

import asyncio
import re

from .base import AnswerResult, EvidenceClaim, Passage, RemoteDeletionResult

_SENTENCE_RE = re.compile(r"[^.!?]+[.!?]")


def _qualified_sentences(text: str) -> list[str]:
    values = []
    for match in _SENTENCE_RE.finditer(text):
        sentence = match.group(0).strip()
        if 20 <= len(sentence) <= 300:
            values.append(sentence)
    return values


class MockAdapter:
    name = "mock"
    is_cloud = False
    model = None
    supports_remote_deletion = False

    async def rewrite_query(self, question: str) -> list[str]:
        return []

    async def answer(
        self,
        question: str,
        passages: list[Passage],
        kind: str,
        level: str | None,
        language: str,
        glossary: list[tuple[str, str]] | None = None,
    ) -> AnswerResult:
        if "[[mock:slow]]" in question:
            await asyncio.sleep(5)
        if "[[mock:error]]" in question:
            raise RuntimeError("mock failure")

        evidence: list[EvidenceClaim] = []
        for passage in passages:
            for sentence in _qualified_sentences(passage.text)[:2]:
                evidence.append(EvidenceClaim(passage.paragraph_id, sentence))
                if len(evidence) >= 3:
                    break
            if len(evidence) >= 3:
                break

        if "[[mock:invalid_evidence]]" in question:
            evidence = [
                EvidenceClaim(
                    passages[0].paragraph_id if passages else "missing",
                    "This sentence is deliberately absent from the paper.",
                )
            ]
        elif "[[mock:partial]]" in question and evidence:
            evidence = [
                evidence[0],
                EvidenceClaim(
                    evidence[0].paragraph_id,
                    "This second sentence is deliberately absent from the paper.",
                ),
            ]

        if language == "en":
            prefixes = {
                ("ask", None): "[Demo mode]",
                ("explain", "intro"): "[Demo mode · Intro]",
                ("explain", "academic"): "[Demo mode · Academic]",
            }
            intro = "The following are the most relevant excerpts from the selected scope:"
        else:
            prefixes = {
                ("ask", None): "【演示模式】",
                ("explain", "intro"): "【演示模式·入门】",
                ("explain", "academic"): "【演示模式·学术】",
            }
            intro = (
                "所选文本的要点："
                if kind == "explain"
                else "以下为所选范围内最相关的原文摘录："
            )
        prefix = prefixes.get((kind, level), "【演示模式】")
        excerpts = "\n".join(f"- {item.quote}" for item in evidence)
        return AnswerResult(text=f"{prefix}\n{intro}\n{excerpts}".strip(), evidence=evidence)

    async def translate(self, text: str, glossary: list[tuple[str, str]]) -> str:
        if "[[mock:slow]]" in text:
            await asyncio.sleep(5)
        if "[[mock:error]]" in text:
            raise RuntimeError("mock failure")
        translated = f"【演示译文】{text[:200]}"
        for term_en, term_zh in glossary:
            translated = re.sub(re.escape(term_en), term_zh, translated, flags=re.IGNORECASE)
        return translated

    async def request_remote_deletion(self, paper_label: str) -> RemoteDeletionResult:
        return RemoteDeletionResult("failed", None, "当前提供方不支持远端删除")

    async def check_remote_deletion(self, reference: str) -> RemoteDeletionResult:
        return RemoteDeletionResult("failed", reference, "当前提供方不支持远端删除")
