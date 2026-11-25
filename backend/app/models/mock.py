"""Deterministic offline MockAdapter and test-only FakeCloudAdapter (§6.5)."""

from __future__ import annotations

import asyncio
import re

from app.config import Settings
from app.errors import AppError
from app.models.base import (
    AnswerResult,
    EvidenceClaim,
    ModelAdapter,
    Passage,
    RemoteDeletionResult,
)
from app.testing.fake_cloud import fake_cloud_state

SENTENCE_SPLIT_RE = re.compile(r"(?<=[.?!])\s+")


def extract_qualified_sentences(text: str, max_count: int = 2) -> list[str]:
    """Extract up to `max_count` complete sentences ending with ./?/!, length 20–300 chars (§6.5)."""
    candidates = [s.strip() for s in SENTENCE_SPLIT_RE.split(text.strip()) if s.strip()]
    picked: list[str] = []
    for sent in candidates:
        if sent[-1] in ".?!" and 20 <= len(sent) <= 300:
            picked.append(sent)
            if len(picked) >= max_count:
                break
    return picked


class MockAdapter:
    name: str = "mock"
    api_format: str = "mock"
    is_cloud: bool = False
    model: str | None = "mock-deterministic-v1"
    configured: bool = True
    supports_remote_deletion: bool = False

    def __init__(self, fault_injection_enabled: bool = True) -> None:
        self._faults = fault_injection_enabled

    async def rewrite_query(self, question: str) -> list[str]:
        _ = question
        return []

    async def _apply_faults_if_any(self, text_input: str) -> str | None:
        if not self._faults:
            return None
        if "[[mock:error]]" in text_input:
            raise AppError("MODEL_ERROR", "模型调用失败（演示故障注入）。", status_code=502)
        if "[[mock:slow]]" in text_input:
            await asyncio.sleep(5.0)
        if "[[mock:invalid_evidence]]" in text_input:
            return "invalid_evidence"
        if "[[mock:partial]]" in text_input:
            return "partial"
        return None

    async def answer(
        self,
        question: str,
        passages: list[Passage],
        kind: str,
        level: str | None,
        language: str,
        glossary: list[tuple[str, str]] | None = None,
    ) -> AnswerResult:
        _ = glossary
        fault_mode = await self._apply_faults_if_any(question)

        # Collect up to 2 qualified sentences per passage, total up to 3 claims (§6.5, R28)
        claims: list[EvidenceClaim] = []
        for p in passages:
            sents = extract_qualified_sentences(p.text, max_count=2)
            for s in sents:
                claims.append(EvidenceClaim(paragraph_id=p.paragraph_id, quote=s))
                if len(claims) >= 3:
                    break
            if len(claims) >= 3:
                break

        if fault_mode == "invalid_evidence":
            fake_pid = passages[0].paragraph_id if passages else "nonexistent_para"
            claims = [
                EvidenceClaim(
                    paragraph_id=fake_pid,
                    quote="This fabricated sentence never appears anywhere inside the source manuscript.",
                )
            ]
        elif fault_mode == "partial":
            valid_claim = claims[:1]
            fake_pid = passages[0].paragraph_id if passages else "nonexistent_para"
            claims = valid_claim + [
                EvidenceClaim(
                    paragraph_id=fake_pid,
                    quote="This second fabricated citation does not exist in any paragraph of the paper.",
                )
            ]

        if language == "en":
            if kind == "explain":
                prefix = "[Demo mode · Academic]" if level == "academic" else "[Demo mode · Intro]"
            else:
                prefix = "[Demo mode]"
            intro = "The following are the most relevant excerpts from the selected scope:"
        else:
            if kind == "explain":
                prefix = "【演示模式·学术】" if level == "academic" else "【演示模式·入门】"
                intro = "所选文本的要点："
            else:
                prefix = "【演示模式】"
                intro = "以下为所选范围内最相关的原文摘录："

        bullet_lines = [f"- {c.quote}" for c in claims] if claims else ["- （所选范围内未找到符合长度条件的完整英文句子）"]
        answer_text = f"{prefix} {intro}\n" + "\n".join(bullet_lines)
        return AnswerResult(text=answer_text, evidence=claims)

    async def translate(self, text: str, glossary: list[tuple[str, str]]) -> str:
        await self._apply_faults_if_any(text)
        snippet = text[:200]
        # Replace glossary terms case-insensitively on word boundaries (§6.5)
        for term_en, term_zh in sorted(glossary, key=lambda kv: len(kv[0]), reverse=True):
            t_en = term_en.strip()
            if not t_en:
                continue
            pattern = re.compile(rf"(?<![A-Za-z0-9]){re.escape(t_en)}(?![A-Za-z0-9])", re.IGNORECASE)
            snippet = pattern.sub(term_zh, snippet)
        return f"【演示译文】{snippet}"

    async def request_remote_deletion(self, paper_label: str) -> RemoteDeletionResult:
        _ = paper_label
        return RemoteDeletionResult(status="not_applicable", reference=None)

    async def check_remote_deletion(self, reference: str) -> RemoteDeletionResult:
        _ = reference
        return RemoteDeletionResult(status="not_applicable", reference=None)


class FakeCloudAdapter(MockAdapter):
    name: str = "fake_cloud"
    api_format: str = "fake_cloud"
    is_cloud: bool = True
    model: str | None = "fake-cloud-v1"
    configured: bool = True

    def __init__(self) -> None:
        super().__init__(fault_injection_enabled=True)

    @property
    def supports_remote_deletion(self) -> bool:  # type: ignore[override]
        return fake_cloud_state.supports_remote_deletion

    async def request_remote_deletion(self, paper_label: str) -> RemoteDeletionResult:
        _ = paper_label
        fake_cloud_state.call_count += 1
        return RemoteDeletionResult(
            status=fake_cloud_state.request_status,
            reference=fake_cloud_state.request_reference,
            error=fake_cloud_state.request_error,
        )

    async def check_remote_deletion(self, reference: str) -> RemoteDeletionResult:
        fake_cloud_state.check_count += 1
        return RemoteDeletionResult(
            status=fake_cloud_state.check_status,
            reference=reference,
            error=fake_cloud_state.check_error,
        )


def get_adapter(settings: Settings, override_provider: str | None = None) -> ModelAdapter:
    prov = (override_provider or settings.provider).strip().lower()
    if prov == "mock":
        return MockAdapter(fault_injection_enabled=True)
    if prov == "fake_cloud":
        if not settings.test_hooks:
            raise AppError(
                "PROVIDER_NOT_CONFIGURED",
                "生产模式下禁止启用测试云提供方。",
                status_code=400,
            )
        return FakeCloudAdapter()
    # Real cloud adapters (openai_compat, responses, anthropic, gemini) — imported lazily
    from app.models.openai_compat import build_cloud_adapter

    return build_cloud_adapter(settings, prov)
