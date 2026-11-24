from __future__ import annotations

from typing import Any

from ..config import Settings
from .mock import MockAdapter
from .openai_compat import OpenAICompatibleAdapter

_fake_cloud: Any = None


def build_adapter(settings: Settings):
    global _fake_cloud
    if settings.provider == "openai_compat":
        return OpenAICompatibleAdapter(
            settings.openai_base_url,
            settings.openai_api_key,
            settings.openai_model,
        )
    if settings.provider == "fake_cloud" and settings.test_hooks:
        if _fake_cloud is None:
            from ..testing.fake_cloud import FakeCloudAdapter

            _fake_cloud = FakeCloudAdapter()
        return _fake_cloud
    return MockAdapter()


def fake_cloud_adapter():
    return _fake_cloud
