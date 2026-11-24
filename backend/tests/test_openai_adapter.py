from __future__ import annotations

import json

import pytest

from app.models.base import Passage
from app.models.openai_compat import OpenAICompatibleAdapter


@pytest.mark.asyncio
async def test_openai_adapter_parses_json_and_prompt(monkeypatch) -> None:
    adapter = OpenAICompatibleAdapter("http://stub/v1", "secret", "stub-model")
    captured: list[list[dict[str, str]]] = []

    async def fake_post(messages, *, max_tokens=1200):
        del max_tokens
        captured.append(messages)
        return json.dumps(
            {
                "answer": "The encoder uses twelve layers.",
                "evidence": [
                    {
                        "paragraph_id": "p1",
                        "quote": "The encoder stacks twelve identical layers.",
                    }
                ],
            }
        )

    monkeypatch.setattr(adapter, "_post", fake_post)
    result = await adapter.answer(
        "How many layers?",
        [Passage("p1", 5, "The encoder stacks twelve identical layers.")],
        "explain",
        "academic",
        "en",
    )
    assert result.text == "The encoder uses twelve layers."
    assert result.evidence[0].paragraph_id == "p1"
    prompt = captured[0][0]["content"]
    assert "English" in prompt
    assert "domain researcher" in prompt
    assert "引文必须是原文逐字摘录，与回答语言无关" in prompt
    assert "secret" not in str(captured)


@pytest.mark.asyncio
async def test_openai_adapter_invalid_json_retries_once(monkeypatch) -> None:
    adapter = OpenAICompatibleAdapter("http://stub/v1", "secret", "stub-model")
    calls = 0

    async def invalid_post(messages, *, max_tokens=1200):
        del messages, max_tokens
        nonlocal calls
        calls += 1
        return "not-json"

    monkeypatch.setattr(adapter, "_post", invalid_post)
    result = await adapter.answer(
        "Question",
        [Passage("p1", 1, "A sufficiently long source sentence for evidence.")],
        "ask",
        None,
        "zh",
    )
    assert calls == 2
    assert result.text == ""
    assert result.evidence == []


def test_openai_adapter_cleans_decorated_paragraph_id() -> None:
    from app.models.openai_compat import _clean_paragraph_id

    assert _clean_paragraph_id("abc123 | p.5") == "abc123"


@pytest.mark.asyncio
async def test_openai_adapter_translation_prompt_requires_plain_output(monkeypatch) -> None:
    adapter = OpenAICompatibleAdapter("http://stub/v1", "secret", "stub-model")
    captured: list[list[dict[str, str]]] = []

    async def fake_post(messages, *, max_tokens=1200):
        del max_tokens
        captured.append(messages)
        return "编码器由十二层组成。"

    monkeypatch.setattr(adapter, "_post", fake_post)
    result = await adapter.translate("The encoder has twelve layers.", [])
    assert result == "编码器由十二层组成。"
    prompt = captured[0][0]["content"]
    assert "Output only the translation itself" in prompt
    assert "Do not explain" in prompt
