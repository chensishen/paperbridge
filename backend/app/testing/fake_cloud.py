"""Configurable FakeCloudAdapter for cloud consent & remote deletion tests (§6.5, §12.1)."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class FakeCloudState:
    request_status: str = "confirmed"  # 'pending' | 'confirmed' | 'failed'
    request_reference: str | None = "del-ref-001"
    request_error: str | None = None
    check_status: str = "confirmed"
    check_error: str | None = None
    supports_remote_deletion: bool = True
    call_count: int = 0
    check_count: int = 0

    def reset(self) -> None:
        self.request_status = "confirmed"
        self.request_reference = "del-ref-001"
        self.request_error = None
        self.check_status = "confirmed"
        self.check_error = None
        self.supports_remote_deletion = True
        self.call_count = 0
        self.check_count = 0


fake_cloud_state = FakeCloudState()
