"""Multi-format cloud model adapter (Chat Completions, Responses, Anthropic, Gemini).

Full implementation completed in M6; M1 provides configuration & stub-safe skeleton.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from typing import Any
from urllib.parse import urlparse

import httpx

from app.config import Settings
from app.errors import AppError
from app.models.base import (
    AnswerResult,
    EvidenceClaim,
    ModelAdapter,
    Passage,
    RemoteDeletionResult,
    is_safe_model_id,
)

logger = logging.getLogger("paperbridge.models")

_MODELS_MAX_ITEMS = 500
_MODELS_MAX_RESPONSE_BYTES = 1024 * 1024


def _silence_httpx_info_logs() -> None:
    for name in ("httpx", "httpcore"):
        ext_logger = logging.getLogger(name)
        if ext_logger.level == logging.NOTSET or ext_logger.level < logging.WARNING:
            ext_logger.setLevel(logging.WARNING)


def validate_gateway_base_url(base_url: str) -> str:
    """Validate that a configured model gateway base URL uses http(s) without embedded credentials."""
    cleaned = base_url.strip().rstrip("/")
    try:
        parsed = urlparse(cleaned)
        valid = (
            parsed.scheme in ("http", "https")
            and bool(parsed.hostname)
            and (parsed.port is None or parsed.port > 0)
            and parsed.username is None
            and parsed.password is None
            and not parsed.params
            and "?" not in cleaned
            and "#" not in cleaned
        )
    except ValueError:
        valid = False
    if not valid:
        raise AppError(
            "PROVIDER_NOT_CONFIGURED",
            "模型网关地址配置不合法，请检查服务端环境变量配置。",
            status_code=422,
        )
    return cleaned


def _extract_json_object(raw: str) -> dict[str, Any]:
    cleaned = raw.strip()
    fence_match = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, re.DOTALL)
    if fence_match:
        cleaned = fence_match.group(1)
    else:
        first_brace = cleaned.find("{")
        last_brace = cleaned.rfind("}")
        if first_brace != -1 and last_brace != -1 and last_brace > first_brace:
            cleaned = cleaned[first_brace : last_brace + 1]
    obj = json.loads(cleaned)
    if not isinstance(obj, dict):
        raise ValueError("Expected JSON object from model")
    return obj


class MultiFormatCloudAdapter:
    is_cloud: bool = True
    supports_remote_deletion: bool = False

    def __init__(
        self,
        name: str,
        api_format: str,
        base_url: str,
        api_key: str,
        model: str,
        timeout_sec: float = 55.0,
    ) -> None:
        self.name = name
        self.api_format = api_format  # 'chat_completions' | 'responses' | 'anthropic' | 'gemini'
        self._base_url = base_url.rstrip("/")
        self._api_key = api_key
        self.model = model or None
        self.configured = bool(self._base_url and self._api_key and self.model)
        self._timeout = timeout_sec

    def _ensure_configured(self) -> None:
        if not self.configured:
            raise AppError(
                "PROVIDER_NOT_CONFIGURED",
                "尚未配置模型连接参数，请检查环境变量中的地址、密钥与模型名称。",
                status_code=422,
            )

    def gateway_cache_key(self) -> tuple[str, str, str, str]:
        """Return a credential-safe cache key bound to provider, format, gateway URL, and API key hash."""
        base_url = validate_gateway_base_url(self._base_url)
        key_hash = hashlib.sha256(self._api_key.encode("utf-8")).hexdigest()
        return (self.name, self.api_format, base_url, key_hash)

    async def list_models(self, timeout_sec: float = 5.0) -> list[str]:
        """Fetch and filter safe printable ASCII model IDs from an OpenAI-compatible /models endpoint."""
        self._ensure_configured()
        base_url = validate_gateway_base_url(self._base_url)
        _silence_httpx_info_logs()
        url = f"{base_url}/models"
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Accept": "application/json",
        }
        try:
            body = bytearray()
            async with (
                asyncio.timeout(timeout_sec),
                httpx.AsyncClient(timeout=timeout_sec, follow_redirects=False) as client,
                client.stream("GET", url, headers=headers) as resp,
            ):
                if resp.is_success:
                    async for chunk in resp.aiter_bytes():
                        if len(body) + len(chunk) > _MODELS_MAX_RESPONSE_BYTES:
                            raise AppError("MODEL_ERROR", "模型网关返回的列表过大。", status_code=502)
                        body.extend(chunk)

            if 300 <= resp.status_code < 400:
                logger.warning(
                    "event=models_list_redirect_rejected provider=%s format=%s status=%d",
                    self.name,
                    self.api_format,
                    resp.status_code,
                )
                raise AppError(
                    "MODEL_ERROR",
                    "模型网关返回了重定向响应，已拒绝访问。",
                    status_code=502,
                )

            if resp.status_code >= 400:
                logger.warning(
                    "event=models_list_http_error provider=%s format=%s status=%d",
                    self.name,
                    self.api_format,
                    resp.status_code,
                )
                raise AppError(
                    "MODEL_ERROR",
                    f"获取模型列表失败（HTTP {resp.status_code}），请检查模型配置或网关状态。",
                    status_code=502,
                )

            try:
                payload = json.loads(body)
            except (ValueError, RecursionError) as exc:
                logger.warning(
                    "event=models_list_parse_error provider=%s format=%s err_type=%s",
                    self.name,
                    self.api_format,
                    type(exc).__name__,
                )
                raise AppError(
                    "MODEL_ERROR",
                    "获取模型列表失败，网关返回格式异常。",
                    status_code=502,
                ) from exc

            if not isinstance(payload, dict) or not isinstance(payload.get("data"), list):
                logger.warning(
                    "event=models_list_invalid_schema provider=%s format=%s",
                    self.name,
                    self.api_format,
                )
                raise AppError(
                    "MODEL_ERROR",
                    "获取模型列表失败，网关返回格式异常。",
                    status_code=502,
                )

            models: list[str] = []
            seen: set[str] = set()
            for item in payload["data"]:
                if not isinstance(item, dict):
                    continue
                raw_id = item.get("id")
                if not is_safe_model_id(raw_id):
                    continue
                if raw_id not in seen:
                    seen.add(raw_id)
                    models.append(raw_id)
                    if len(models) >= _MODELS_MAX_ITEMS:
                        break
            return models
        except (TimeoutError, httpx.TimeoutException) as exc:
            logger.warning(
                "event=models_list_timeout provider=%s format=%s",
                self.name,
                self.api_format,
            )
            raise AppError(
                "MODEL_TIMEOUT",
                "获取模型列表超时，请稍后重试。",
                status_code=504,
            ) from exc
        except AppError:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "event=models_list_transport_error provider=%s format=%s err_type=%s",
                self.name,
                self.api_format,
                type(exc).__name__,
            )
            raise AppError(
                "MODEL_ERROR",
                "连接模型网关失败，无法获取模型列表。",
                status_code=502,
            ) from exc

    async def _send_prompt(self, system_prompt: str, user_prompt: str) -> str:
        self._ensure_configured()
        assert self.model is not None

        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                if self.api_format == "responses":
                    url = f"{self._base_url}/responses"
                    headers = {
                        "Authorization": f"Bearer {self._api_key}",
                        "Content-Type": "application/json",
                    }
                    body = {
                        "model": self.model,
                        "instructions": system_prompt,
                        "input": user_prompt,
                    }
                    resp = await client.post(url, headers=headers, json=body)
                elif self.api_format == "anthropic":
                    if self._base_url.endswith("/v1"):
                        url = f"{self._base_url}/messages"
                    else:
                        url = f"{self._base_url}/v1/messages"
                    headers = {
                        "x-api-key": self._api_key,
                        "anthropic-version": "2023-06-01",
                        "Content-Type": "application/json",
                    }
                    body = {
                        "model": self.model,
                        "max_tokens": 2048,
                        "system": system_prompt,
                        "messages": [{"role": "user", "content": user_prompt}],
                    }
                    resp = await client.post(url, headers=headers, json=body)
                elif self.api_format == "gemini":
                    if "/models" in self._base_url:
                        url = f"{self._base_url}/{self.model}:generateContent"
                    elif self._base_url.endswith("/v1beta") or self._base_url.endswith("/v1"):
                        url = f"{self._base_url}/models/{self.model}:generateContent"
                    else:
                        url = f"{self._base_url}/v1beta/models/{self.model}:generateContent"
                    headers = {
                        "x-goog-api-key": self._api_key,
                        "Authorization": f"Bearer {self._api_key}",
                        "Content-Type": "application/json",
                    }
                    body = {
                        "systemInstruction": {"parts": [{"text": system_prompt}]},
                        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                    }
                    resp = await client.post(url, headers=headers, json=body)
                else:
                    # Default: OpenAI Chat Completions
                    url = f"{self._base_url}/chat/completions"
                    headers = {
                        "Authorization": f"Bearer {self._api_key}",
                        "Content-Type": "application/json",
                    }
                    body = {
                        "model": self.model,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                    }
                    resp = await client.post(url, headers=headers, json=body)

                if resp.status_code >= 400:
                    logger.warning(
                        "event=model_http_error provider=%s format=%s status=%d",
                        self.name,
                        self.api_format,
                        resp.status_code,
                    )
                    raise AppError(
                        "MODEL_ERROR",
                        f"模型服务返回错误（HTTP {resp.status_code}），请检查模型配置或网关状态。",
                        status_code=502,
                    )

                data = resp.json()
                return self._parse_response_text(data)
        except httpx.TimeoutException as exc:
            logger.warning("event=model_timeout provider=%s format=%s", self.name, self.api_format)
            raise AppError(
                "MODEL_TIMEOUT",
                "模型响应超时，请稍后重试或缩小所选上下文范围。",
                status_code=504,
            ) from exc
        except AppError:
            raise
        except Exception as exc:
            logger.warning(
                "event=model_transport_error provider=%s format=%s err_type=%s",
                self.name,
                self.api_format,
                type(exc).__name__,
            )
            raise AppError(
                "MODEL_ERROR",
                "连接模型服务失败，请确认模型网关正常运行。",
                status_code=502,
            ) from exc

    def _parse_response_text(self, data: dict[str, Any]) -> str:
        if self.api_format == "responses":
            if isinstance(data.get("output_text"), str) and data["output_text"].strip():
                return data["output_text"]
            parts: list[str] = []
            for item in data.get("output", []) or []:
                if item.get("type") == "message":
                    for c in item.get("content", []) or []:
                        if c.get("type") in ("output_text", "text") and isinstance(c.get("text"), str):
                            parts.append(c["text"])
            if parts:
                return "\n".join(parts)
        elif self.api_format == "anthropic":
            parts = []
            for block in data.get("content", []) or []:
                if block.get("type") == "text" and isinstance(block.get("text"), str):
                    parts.append(block["text"])
            if parts:
                return "\n".join(parts)
        elif self.api_format == "gemini":
            parts = []
            for cand in data.get("candidates", []) or []:
                content = cand.get("content") or {}
                for pt in content.get("parts", []) or []:
                    if not pt.get("thought") and isinstance(pt.get("text"), str):
                        parts.append(pt["text"])
            if parts:
                return "\n".join(parts)
        else:
            choices = data.get("choices") or []
            if choices:
                msg = choices[0].get("message") or {}
                content = msg.get("content")
                if isinstance(content, str):
                    return content
                if isinstance(content, list):
                    return "\n".join(
                        c.get("text", "") for c in content if isinstance(c, dict) and c.get("text")
                    )
        raise ValueError("Unable to extract text from model API response")

    async def rewrite_query(self, question: str) -> list[str]:
        sys_prompt = (
            "You extract English search keywords for academic paper retrieval. "
            'Output strictly JSON: {"keywords": ["term1", "term2", ...]}. '
            "Provide 3 to 8 concise English technical keywords without punctuation."
        )
        user_prompt = f"Question: {question}"
        try:
            raw = await self._send_prompt(sys_prompt, user_prompt)
            obj = _extract_json_object(raw)
            kws = obj.get("keywords", [])
            if isinstance(kws, list):
                cleaned = [str(k).strip() for k in kws if str(k).strip()]
                return cleaned[:8]
        except AppError:
            raise
        except Exception as exc:
            logger.warning("event=rewrite_parse_failed err_type=%s", type(exc).__name__)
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
        lang_desc = "简体中文 (Simplified Chinese)" if language == "zh" else "English"
        level_rule = ""
        if kind == "explain":
            if level == "academic":
                level_rule = (
                    "Explanation level: academic (for domain researchers; preserve technical terms, "
                    "explain role, assumptions, context relationships, and limitations; <= 350 words/chars). "
                )
            else:
                level_rule = (
                    "Explanation level: intro (for undergraduates new to the field; use plain accessible language, "
                    "briefly define technical terms on first mention, do not introduce conclusions outside the paper; <= 200 words/chars). "
                )

        glossary_rule = ""
        if glossary and language == "zh":
            pairs = "; ".join(f"{en} -> {zh}" for en, zh in glossary)
            glossary_rule = f"Follow this terminology glossary when writing Chinese: {pairs}. "

        sys_prompt = (
            "You are PaperBridge's verifiable paper reading assistant. "
            "Answer ONLY based on the provided passages; never use external assumptions. "
            "If the passages only support part of the requested answer, state what is missing. "
            f"Answer language: {lang_desc} (language={language}). "
            f"{level_rule}"
            f"{glossary_rule}"
            "CRITICAL RULE: 引文必须是原文逐字摘录，与回答语言无关 (Every `quote` in `evidence` MUST be a verbatim contiguous English substring copied directly from the corresponding passage's text, 20 to 300 characters long, regardless of answer language). "
            'Output ONLY valid JSON with schema: {"answer": "...", "evidence": [{"paragraph_id": "...", "quote": "..."}]}.'
        )

        passage_blocks = "\n\n".join(
            f"[paragraph_id={p.paragraph_id} | page={p.page}]\n{p.text}" for p in passages
        )
        user_prompt = f"Task kind: {kind}\nQuestion: {question}\n\nPassages:\n{passage_blocks}"

        for attempt_idx in range(2):
            raw = await self._send_prompt(sys_prompt, user_prompt)
            try:
                obj = _extract_json_object(raw)
                ans_text = str(obj.get("answer") or "").strip()
                raw_ev = obj.get("evidence") or []
                claims: list[EvidenceClaim] = []
                if isinstance(raw_ev, list):
                    for item in raw_ev:
                        if isinstance(item, dict):
                            pid = str(item.get("paragraph_id") or "").strip()
                            qt = str(item.get("quote") or "").strip()
                            if pid and qt:
                                claims.append(EvidenceClaim(paragraph_id=pid, quote=qt))
                if ans_text:
                    return AnswerResult(text=ans_text, evidence=claims)
                raise ValueError("Empty answer field in JSON")
            except Exception as exc:
                logger.warning(
                    "event=answer_json_parse_failed attempt=%d reason=%s",
                    attempt_idx + 1,
                    type(exc).__name__,
                )
                if attempt_idx == 1:
                    return AnswerResult(
                        text="模型返回格式解析失败，未能提取结构化证据。",
                        evidence=[],
                    )

        return AnswerResult(text="未能生成有效回答。", evidence=[])

    async def translate(self, text: str, glossary: list[tuple[str, str]]) -> str:
        glossary_block = ""
        if glossary:
            lines = "\n".join(f'- "{en}" MUST be translated as "{zh}"' for en, zh in glossary)
            glossary_block = (
                "\nMandatory Terminology Glossary (must use exact Chinese target terms whenever the English term appears):\n"
                f"{lines}\n"
            )
        sys_prompt = (
            "Translate the following academic English paragraph (or section heading / caption) directly into Simplified Chinese (简体中文). "
            "Preserve mathematical symbols, variable names, URLs, emails, proper nouns, and citation numbers. "
            "Output ONLY the concise Chinese translation text. "
            "NEVER add commentary, explanations, apologies, markdown fences, or parenthetical notes such as （说明：...） or （注：...）, even for short headings or phrases. "
            "If the text needs no translation, return it verbatim without any note."
            f"{glossary_block}"
        )
        out = await self._send_prompt(sys_prompt, text)
        return out.strip()

    async def request_remote_deletion(self, paper_label: str) -> RemoteDeletionResult:
        _ = paper_label
        return RemoteDeletionResult(status="not_applicable", reference=None)

    async def check_remote_deletion(self, reference: str) -> RemoteDeletionResult:
        _ = reference
        return RemoteDeletionResult(status="not_applicable", reference=None)


def build_cloud_adapter(settings: Settings, provider_name: str) -> ModelAdapter:
    fmt = settings.api_format
    if provider_name in ("responses", "openai_responses"):
        resolved_fmt = "responses"
        base_url, api_key, model = (
            settings.openai_base_url,
            settings.openai_api_key,
            settings.openai_model,
        )
    elif provider_name == "anthropic":
        resolved_fmt = "anthropic"
        base_url = settings.anthropic_base_url or settings.openai_base_url
        api_key = settings.anthropic_api_key or settings.openai_api_key
        model = settings.anthropic_model or settings.openai_model
    elif provider_name == "gemini":
        resolved_fmt = "gemini"
        base_url = settings.gemini_base_url or settings.openai_base_url
        api_key = settings.gemini_api_key or settings.openai_api_key
        model = settings.gemini_model or settings.openai_model
    elif provider_name in ("openai_compat", "openai", "chat_completions"):
        if fmt in ("responses", "anthropic", "gemini", "chat_completions"):
            resolved_fmt = fmt
        else:
            resolved_fmt = "chat_completions"
        if resolved_fmt == "anthropic":
            base_url = settings.anthropic_base_url or settings.openai_base_url
            api_key = settings.anthropic_api_key or settings.openai_api_key
            model = settings.anthropic_model or settings.openai_model
        elif resolved_fmt == "gemini":
            base_url = settings.gemini_base_url or settings.openai_base_url
            api_key = settings.gemini_api_key or settings.openai_api_key
            model = settings.gemini_model or settings.openai_model
        else:
            base_url, api_key, model = (
                settings.openai_base_url,
                settings.openai_api_key,
                settings.openai_model,
            )
    else:
        raise AppError(
            "PROVIDER_NOT_CONFIGURED",
            f"未知的模型提供方配置：{provider_name}。",
            status_code=422,
        )

    return MultiFormatCloudAdapter(
        name=provider_name,
        api_format=resolved_fmt,
        base_url=base_url,
        api_key=api_key,
        model=model,
        timeout_sec=settings.model_timeout_sec,
    )
