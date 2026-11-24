from __future__ import annotations

import os
from datetime import UTC, datetime


def now() -> datetime:
    fixed = os.getenv("PB_FIXED_NOW", "").strip()
    if fixed:
        value = fixed.replace("Z", "+00:00")
        parsed = datetime.fromisoformat(value)
        return parsed.astimezone(UTC) if parsed.tzinfo else parsed.replace(tzinfo=UTC)
    return datetime.now(UTC)


def iso_now() -> str:
    return now().isoformat().replace("+00:00", "Z")
