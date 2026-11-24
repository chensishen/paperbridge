from __future__ import annotations

from dataclasses import dataclass

from ..models.base import RemoteDeletionResult
from ..models.mock import MockAdapter


@dataclass
class FakeCloudState:
    request_status: str = "pending"
    check_status: str = "confirmed"
    error: str | None = None
    reference: str = "fake-delete-1"


class FakeCloudAdapter(MockAdapter):
    name = "fake_cloud"
    is_cloud = True
    supports_remote_deletion = True

    def __init__(self) -> None:
        self.state = FakeCloudState()
        self.calls = 0

    async def answer(self, *args, **kwargs):
        self.calls += 1
        return await super().answer(*args, **kwargs)

    async def translate(self, *args, **kwargs):
        self.calls += 1
        return await super().translate(*args, **kwargs)

    async def request_remote_deletion(self, paper_label: str) -> RemoteDeletionResult:
        return RemoteDeletionResult(
            self.state.request_status,
            self.state.reference if self.state.request_status != "failed" else None,
            self.state.error,
        )

    async def check_remote_deletion(self, reference: str) -> RemoteDeletionResult:
        return RemoteDeletionResult(self.state.check_status, reference, self.state.error)
