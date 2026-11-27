"""Fast direct machine translation helper for the default (non-AI) translation system."""

from __future__ import annotations

import asyncio
import logging
import time

import httpx

logger = logging.getLogger("paperbridge.default_mt")

# Short-circuit cooldown when external MT endpoints are unreachable so offline/LAN environments never stall
_mt_unavailable_until: float = 0.0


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
        logger.debug("default_mt google endpoint unavailable: %s", exc)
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
        logger.debug("default_mt mymemory endpoint unavailable: %s", exc)
    return None


async def translate_with_default_system(text: str, timeout_s: float = 1.6) -> str | None:
    """Attempt fast direct EN->ZH machine translation via lightweight public MT endpoints.

    Runs providers concurrently with a short timeout and caches unreachability briefly
    so offline/sandboxed machines fall back cleanly without stalling.
    """
    global _mt_unavailable_until
    cleaned = text.strip()
    if not cleaned:
        return ""
    if time.monotonic() < _mt_unavailable_until:
        return None

    async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as client:
        g_res, m_res = await asyncio.gather(
            _try_google(client, cleaned),
            _try_mymemory(client, cleaned),
        )
        if g_res:
            return g_res
        if m_res:
            return m_res

    _mt_unavailable_until = time.monotonic() + 60.0
    return None
