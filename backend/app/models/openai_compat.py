from __future__ import annotations

import json
import logging
import re

import httpx

from .base import AnswerResult, EvidenceClaim, Passage, RemoteDeletionResult

logger = logging.getLogger(__name__)


class OpenAICompatibleAdapter:
    name = "openai_compat"
    is_cloud = True
    supports_remote_deletion = False

    def __init__(self, base_url: str, api_key: str, model: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model

    async def _post(self, messages: list[dict[str, str]], *, max_tokens: int = 1200) -> str:
        headers = {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}
        payload = {
            "model": self.model,
            "messages": messages,
            "temperature": 0.1,
            "max_tokens": max_tokens,
        }
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(
                f"{self.base_url}/chat/completions",
                headers=headers,
                json=payload,
            )
            response.raise_for_status()
            body = response.json()
        return str(body["choices"][0]["message"]["content"])

    async def rewrite_query(self, question: str) -> list[str]:
        try:
            content = await self._post(
                [
                    {
                        "role": "system",
                        "content": (
                            "Translate the user's academic paper question into 3-8 concise "
                            "English search keywords. Return a JSON array of strings only."
                        ),
                    },
                    {"role": "user", "content": question},
                ],
                max_tokens=120,
            )
            values = json.loads(_strip_fence(content))
            return [str(item).strip() for item in values if str(item).strip()][:8]
        except Exception:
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
        language_rule = "简体中文" if language == "zh" else "English"
        if kind == "explain":
            level_rule = (
                "Use plain language for a university student new to the field, at most 200 Chinese "
                "characters."
                if level == "intro"
                else "Write for a domain researcher, at most 350 Chinese characters, and explain "
                "assumptions and limitations."
            )
        else:
            level_rule = "Answer the user's question directly."
        glossary_text = "\n".join(f"{source} => {target}" for source, target in glossary or [])
        system = (
            "You are a paper reading assistant. Answer only from the supplied passages. "
            f"Write the answer in {language_rule}. {level_rule} "
            "引文必须是原文逐字摘录，与回答语言无关。Return JSON only, with keys "
            '"answer" and "evidence"; evidence is an array of objects with '
            '"paragraph_id" and "quote". Each quote must be an exact substring copied from its '
            "paragraph and no longer than 300 characters. If no evidence exists, use an empty "
            f"evidence array.\nGlossary:\n{glossary_text}"
        )
        passage_text = "\n\n".join(
            f"<paragraph id=\"{item.paragraph_id}\" page=\"{item.page}\">\n"
            f"{item.text[:1500]}\n</paragraph>"
            for item in passages
        )
        messages = [
            {"role": "system", "content": system},
            {"role": "user", "content": f"Question: {question}\n\nPassages:\n{passage_text}"},
        ]
        for attempt in range(2):
            try:
                content = await self._post(messages)
                data = json.loads(_strip_fence(content))
                evidence = [
                    EvidenceClaim(
                        paragraph_id=_clean_paragraph_id(item.get("paragraph_id", "")),
                        quote=str(item.get("quote", "")),
                    )
                    for item in data.get("evidence", [])
                    if isinstance(item, dict)
                ]
                return AnswerResult(text=str(data.get("answer", "")), evidence=evidence)
            except Exception as exc:
                if attempt == 0:
                    continue
                logger.warning("model_json_parse_failed error=%s", type(exc).__name__)
                return AnswerResult(text="", evidence=[])
        return AnswerResult(text="", evidence=[])

    async def translate(self, text: str, glossary: list[tuple[str, str]]) -> str:
        glossary_text = "\n".join(f"{source} => {target}" for source, target in glossary)
        return await self._post(
            [
                {
                    "role": "system",
                    "content": (
                        "Translate the supplied English academic text into simplified Chinese. "
                        "Output only the translation itself. Do not explain, annotate, quote the "
                        "source, add Markdown headings, or add notes. Preserve formulas, numbers, "
                        "citations, and line-level meaning. Follow the glossary exactly.\n"
                        f"{glossary_text}"
                    ),
                },
                {"role": "user", "content": text},
            ]
        )

    async def request_remote_deletion(self, paper_label: str) -> RemoteDeletionResult:
        return RemoteDeletionResult(
            "failed", None, "提供方未提供删除接口"
        )

    async def check_remote_deletion(self, reference: str) -> RemoteDeletionResult:
        return RemoteDeletionResult("failed", reference, "提供方未提供删除接口")


def _strip_fence(content: str) -> str:
    value = content.strip()
    value = re.sub(r"^```(?:json)?\s*", "", value, flags=re.IGNORECASE)
    return re.sub(r"\s*```$", "", value)


def _clean_paragraph_id(value: object) -> str:
    return str(value).split("|", 1)[0].strip()
