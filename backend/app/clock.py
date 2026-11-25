"""Centralized business clock supporting PB_FIXED_NOW and test clock overrides."""

from __future__ import annotations

import os
from datetime import datetime, timezone

_override_now: str | None = None


def set_override_now(iso_value: str | None) -> None:
    """Override clock in test hooks mode."""
    global _override_now
    _override_now = iso_value


def now_dt() -> datetime:
    """Return current UTC datetime, respecting override and PB_FIXED_NOW."""
    fixed = _override_now or os.environ.get("PB_FIXED_NOW", "").strip()
    if fixed:
        if fixed.endswith("Z"):
            fixed = fixed[:-1] + "+00:00"
        dt = datetime.fromisoformat(fixed)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    return datetime.now(timezone.utc)


def now() -> str:
    """Return UTC ISO-8601 timestamp string ending with Z."""
    dt = now_dt()
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
