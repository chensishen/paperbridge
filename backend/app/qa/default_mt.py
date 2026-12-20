"""Fast direct machine translation helper for the default (non-AI) translation system."""

from __future__ import annotations

import asyncio
import logging
import re
import time

import httpx

logger = logging.getLogger("paperbridge.default_mt")

_QUERY_PARAM_RE = re.compile(r"\?[^\s\"']+")


class _QueryRedactFilter(logging.Filter):
    """Ensure external MT query parameters are never emitted into logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            rendered = record.getMessage()
        except Exception:  # noqa: BLE001
            return False
        if "?" in rendered:
            record.msg = _QUERY_PARAM_RE.sub("?[REDACTED]", rendered)
            record.args = ()
        return True


def _ensure_http_client_log_guard() -> None:
    for name in ("httpx", "httpcore"):
        ext_logger = logging.getLogger(name)
        if ext_logger.level == logging.NOTSET or ext_logger.level < logging.WARNING:
            ext_logger.setLevel(logging.WARNING)
        if not any(isinstance(f, _QueryRedactFilter) for f in ext_logger.filters):
            ext_logger.addFilter(_QueryRedactFilter())


_ensure_http_client_log_guard()

# Short-circuit cooldown when external MT endpoints are unreachable so offline/LAN environments never stall
_mt_unavailable_until: float = 0.0


def reset_default_mt_cooldown() -> None:
    """Clear the short-circuit cooldown timer (used by tests and reset hooks)."""
    global _mt_unavailable_until
    _mt_unavailable_until = 0.0


async def _try_google(client: httpx.AsyncClient, cleaned: str) -> str | None:
    try:
        resp = await client.get(
            "https://translate.googleapis.com/translate_a/single",
            params={
                "client": "gtx",
                "sl": "en",
                "tl": "zh-CN",
                "dt": "t",
                "q": cleaned,
            },
        )
        if resp.status_code == 200:
            data = resp.json()
            if isinstance(data, list) and data and isinstance(data[0], list):
                joined = "".join(
                    str(seg[0])
                    for seg in data[0]
                    if isinstance(seg, list) and seg and seg[0]
                ).strip()
                if joined:
                    return joined
    except Exception as exc:  # noqa: BLE001
        logger.debug("default_mt google endpoint unavailable err_type=%s", type(exc).__name__)
    return None


async def _try_mymemory(client: httpx.AsyncClient, cleaned: str) -> str | None:
    if len(cleaned) > 500:
        return None
    try:
        resp = await client.get(
            "https://api.mymemory.translated.net/get",
            params={"q": cleaned, "langpair": "en|zh-CN"},
        )
        if resp.status_code == 200:
            data = resp.json()
            txt = str((data.get("responseData") or {}).get("translatedText") or "").strip()
            if txt and "MYMEMORY WARNING" not in txt.upper():
                return txt
    except Exception as exc:  # noqa: BLE001
        logger.debug("default_mt mymemory endpoint unavailable err_type=%s", type(exc).__name__)
    return None


async def _race_providers(client: httpx.AsyncClient, cleaned: str) -> str | None:
    """Race MT endpoints and return immediately on the first non-empty translation."""
    tasks: set[asyncio.Task[str | None]] = {
        asyncio.create_task(_try_google(client, cleaned)),
    }
    if len(cleaned) <= 500:
        tasks.add(asyncio.create_task(_try_mymemory(client, cleaned)))

    pending = tasks
    try:
        while pending:
            done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                res = t.result()
                if res:
                    for p in pending:
                        p.cancel()
                    return res
    finally:
        for p in pending:
            p.cancel()
    return None


async def translate_with_default_system(
    text: str,
    timeout_s: float = 1.6,
    client: httpx.AsyncClient | None = None,
) -> str | None:
    """Attempt fast direct EN->ZH machine translation via lightweight public MT endpoints.

    Races providers and returns on the first successful response; supports sharing a pooled
    httpx.AsyncClient during batch translation to eliminate per-paragraph TLS handshakes.
    """
    global _mt_unavailable_until
    _ensure_http_client_log_guard()
    cleaned = text.strip()
    if not cleaned:
        return ""
    if time.monotonic() < _mt_unavailable_until:
        return None

    if client is not None:
        result = await _race_providers(client, cleaned)
    else:
        async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as own_client:
            result = await _race_providers(own_client, cleaned)

    if result:
        return result

    _mt_unavailable_until = time.monotonic() + 60.0
    return None
