from __future__ import annotations

import hashlib
from typing import Any

from ..errors import ERROR_MESSAGES, AppError
from .normalize import normalize_text


def text_hash(norm_text: str) -> str:
    return hashlib.sha256(norm_text.encode("utf-8")).hexdigest()


def resolve_on_page(
    page: int,
    text: str,
    prefix: str,
    suffix: str,
    paragraphs: list[dict[str, Any]],
) -> dict[str, Any]:
    query = normalize_text(text)
    if not query:
        raise AppError("ANCHOR_NOT_FOUND", ERROR_MESSAGES["ANCHOR_NOT_FOUND"], 404)

    for paragraph in paragraphs:
        if query in paragraph["norm_text"]:
            start = paragraph["norm_text"].find(query)
            first_start, _ = _map_span(paragraph["text"], start, start + len(query))
            return {
                "paragraph_id": paragraph["id"],
                "paragraph_ids": [paragraph["id"]],
                "page": page,
                "char_start": first_start,
                "char_end": first_start + len(text.strip()),
                "text_hash": paragraph["text_hash"],
                "prefix": prefix[-32:],
                "suffix": suffix[:32],
                "quote": text.strip(),
            }

    combined = ""
    spans: list[tuple[int, dict[str, Any]]] = []
    for paragraph in paragraphs:
        if combined:
            combined += " "
        start = len(combined)
        combined += paragraph["norm_text"]
        spans.append((start, paragraph))
    location = combined.find(query)
    if location < 0:
        raise AppError("ANCHOR_NOT_FOUND", ERROR_MESSAGES["ANCHOR_NOT_FOUND"], 404)
    involved = []
    for offset, paragraph in spans:
        paragraph_end = offset + len(paragraph["norm_text"])
        if paragraph_end > location and offset < location + len(query):
            involved.append((offset, paragraph))
    if not involved:
        raise AppError("ANCHOR_NOT_FOUND", ERROR_MESSAGES["ANCHOR_NOT_FOUND"], 404)
    first_offset, first = involved[0]
    last_offset, last = involved[-1]
    first_char = max(0, location - first_offset)
    last_char = min(len(last["text"]), location + len(query) - last_offset)
    first_char, _ = _map_span(
        first["text"],
        first_char,
        min(len(first["norm_text"]), first_char + 1),
    )
    last_char, _ = _map_span(last["text"], max(0, last_char - 1), max(1, last_char))
    return {
        "paragraph_id": first["id"],
        "paragraph_ids": [item["id"] for _, item in involved],
        "page": page,
        "char_start": first_char,
        "char_end": last_char,
        "text_hash": first["text_hash"],
        "prefix": prefix[-32:],
        "suffix": suffix[:32],
        "quote": text.strip(),
    }


def _map_span(text: str, start: int, end: int) -> tuple[int, int]:
    from .normalize import map_normalized_span

    mapped = map_normalized_span(text, start, end)
    return mapped or (0, min(len(text), end))


def validate_anchor(anchor: dict[str, Any], paper_id: str) -> dict[str, Any]:
    from ..db import fetch_all

    paragraph_ids = anchor.get("paragraph_ids") or [anchor.get("paragraph_id")]
    placeholders = ",".join("?" for _ in paragraph_ids)
    rows = fetch_all(
        f"SELECT * FROM paragraphs WHERE paper_id = ? AND id IN ({placeholders})",
        (paper_id, *paragraph_ids),
    )
    by_id = {row["id"]: row for row in rows}
    if not by_id or anchor.get("paragraph_id") not in by_id:
        raise AppError("ANCHOR_NOT_FOUND", ERROR_MESSAGES["ANCHOR_NOT_FOUND"], 404)
    first = by_id[anchor["paragraph_id"]]
    quote = anchor.get("quote", "").strip()
    if not quote:
        raise AppError("ANCHOR_NOT_FOUND", ERROR_MESSAGES["ANCHOR_NOT_FOUND"], 404)
    start = int(anchor.get("char_start", 0))
    if first["text_hash"] == anchor.get("text_hash") and start < len(first["text"]):
        candidate = first["text"][start:]
        if normalize_text(quote) in normalize_text(candidate):
            return {**anchor, "paragraph_ids": paragraph_ids}
    page_rows = fetch_all(
        "SELECT * FROM paragraphs WHERE paper_id = ? AND page = ? ORDER BY ord",
        (paper_id, int(anchor.get("page", first["page"]))),
    )
    try:
        return resolve_on_page(
            int(anchor.get("page", first["page"])),
            quote,
            anchor.get("prefix", ""),
            anchor.get("suffix", ""),
            page_rows,
        )
    except AppError as exc:
        raise AppError(
            "ANCHOR_NOT_FOUND",
            ERROR_MESSAGES["ANCHOR_NOT_FOUND"],
            404,
        ) from exc
