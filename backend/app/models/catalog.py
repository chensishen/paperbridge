"""Gateway model catalog fetching, caching, safe-ID validation, and per-job overrides."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, replace
from typing import Any

from fastapi import Request

from app.config import Settings
from app.errors import AppError
from app.models.base import ModelAdapter, is_safe_model_id
from app.models.mock import get_adapter
from app.models.openai_compat import MultiFormatCloudAdapter

MODEL_HEADER_NAME = "X-PB-Model"
_MODELS_CACHE_TTL_SEC = 60.0
_MODELS_CACHE_MAX_ENTRIES = 64
_MODELS_FETCH_MAX_TIMEOUT_SEC = 5.0


@dataclass(frozen=True)
class ModelCatalog:
    models: list[str]
    current: str
    supports_dynamic: bool


_cache_lock = threading.Lock()
_models_cache: dict[tuple[str, str, str, str], tuple[float, tuple[str, ...]]] = {}


def clear_models_cache() -> None:
    """Clear cached /models gateway responses (used by tests)."""
    with _cache_lock:
        _models_cache.clear()


def supports_dynamic_models(adapter: ModelAdapter) -> bool:
    """Return True only for OpenAI-compatible chat_completions/responses adapters."""
    return isinstance(adapter, MultiFormatCloudAdapter) and adapter.api_format in (
        "chat_completions",
        "responses",
    )


def _get_cached_models(cache_key: tuple[str, str, str, str], now_ts: float) -> list[str] | None:
    with _cache_lock:
        entry = _models_cache.get(cache_key)
        if entry is None:
            return None
        expires_at, items = entry
        if expires_at <= now_ts:
            _models_cache.pop(cache_key, None)
            return None
        return list(items)


def _set_cached_models(
    cache_key: tuple[str, str, str, str],
    items: list[str],
    now_ts: float,
) -> None:
    with _cache_lock:
        expired = [k for k, (exp, _) in _models_cache.items() if exp <= now_ts]
        for k in expired:
            _models_cache.pop(k, None)
        while len(_models_cache) >= _MODELS_CACHE_MAX_ENTRIES:
            oldest_key = min(_models_cache.items(), key=lambda kv: kv[1][0])[0]
            _models_cache.pop(oldest_key, None)
        _models_cache[cache_key] = (now_ts + _MODELS_CACHE_TTL_SEC, tuple(items))


async def get_model_catalog(settings: Settings) -> ModelCatalog:
    """Return safe available model IDs and configured default model for the active provider."""
    adapter = get_adapter(settings)
    current = adapter.model if adapter.model and is_safe_model_id(adapter.model) else ""
    if not supports_dynamic_models(adapter):
        models = [current] if current else []
        return ModelCatalog(models=models, current=current, supports_dynamic=False)

    assert isinstance(adapter, MultiFormatCloudAdapter)
    if not adapter.configured:
        raise AppError(
            "PROVIDER_NOT_CONFIGURED",
            "尚未配置模型连接参数，请检查环境变量中的地址、密钥与模型名称。",
            status_code=422,
        )

    cache_key = adapter.gateway_cache_key()
    now_ts = time.monotonic()
    fetched = _get_cached_models(cache_key, now_ts)
    if fetched is None:
        timeout = min(max(0.1, float(settings.model_timeout_sec)), _MODELS_FETCH_MAX_TIMEOUT_SEC)
        fetched = await adapter.list_models(timeout_sec=timeout)
        _set_cached_models(cache_key, fetched, time.monotonic())

    models = list(fetched)
    if current and current not in models:
        models.insert(0, current)
    return ModelCatalog(models=models, current=current, supports_dynamic=True)


def extract_requested_model_header(request: Request) -> str | None:
    """Extract and syntax-validate optional X-PB-Model request header without network I/O."""
    raw_values = request.headers.getlist(MODEL_HEADER_NAME)
    if not raw_values:
        return None
    if len(raw_values) > 1:
        raise AppError(
            "INVALID_MODEL",
            "请求包含重复的模型选择头。",
            status_code=422,
        )
    raw_model = raw_values[0]
    if not is_safe_model_id(raw_model):
        raise AppError(
            "INVALID_MODEL",
            "指定的模型名称不合法，请重新选择模型。",
            status_code=422,
        )
    return raw_model


async def resolve_requested_model(request: Request, settings: Settings) -> str | None:
    """Validate optional X-PB-Model header against the server-side provider whitelist."""
    requested = extract_requested_model_header(request)
    if requested is None:
        return None

    catalog = await get_model_catalog(settings)
    if requested not in catalog.models:
        if not catalog.supports_dynamic:
            raise AppError(
                "INVALID_MODEL",
                "当前模型提供方不支持切换模型。",
                status_code=422,
            )
        raise AppError(
            "INVALID_MODEL",
            "所选模型不在当前可用模型列表中。",
            status_code=422,
        )
    return requested


def apply_job_model_override(settings: Settings, payload: dict[str, Any]) -> Settings:
    """Return a per-job Settings copy with payload['model'] applied locally via dataclasses.replace."""
    raw_model = payload.get("model")
    if raw_model is None:
        return settings
    if not is_safe_model_id(raw_model):
        raise AppError(
            "INVALID_MODEL",
            "任务中的模型参数不合法。",
            status_code=422,
        )
    adapter = get_adapter(settings)
    if supports_dynamic_models(adapter):
        return replace(settings, openai_model=raw_model)
    if adapter.model != raw_model:
        raise AppError(
            "INVALID_MODEL",
            "当前模型提供方不支持切换模型。",
            status_code=422,
        )
    return settings
