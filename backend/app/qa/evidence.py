from __future__ import annotations

from dataclasses import dataclass

from ..db import fetch_all
from ..models.base import EvidenceClaim
from ..pdf.normalize import map_normalized_span, normalize_text


@dataclass
class ValidEvidence:
    paragraph_id: str
    page: int
    quote: str
    start_offset: int
    end_offset: int
    ord: int


def validate_evidence(
    claims: list[EvidenceClaim],
    candidate_paragraph_ids: list[str],
) -> tuple[list[ValidEvidence], int]:
    if not candidate_paragraph_ids:
        return [], len(claims)
    rows = fetch_all(
        f"SELECT * FROM paragraphs WHERE id IN ({','.join('?' for _ in candidate_paragraph_ids)})",
        tuple(candidate_paragraph_ids),
    )
    lookup = {row["id"]: row for row in rows}
    valid: list[ValidEvidence] = []
    dropped = 0
    for claim in claims:
        paragraph = lookup.get(claim.paragraph_id)
        quote = normalize_text(claim.quote)
        if not paragraph or not (12 <= len(quote) <= 400):
            dropped += 1
            continue
        start = paragraph["norm_text"].find(quote)
        if start < 0:
            dropped += 1
            continue
        mapped = map_normalized_span(paragraph["text"], start, start + len(quote))
        if not mapped:
            dropped += 1
            continue
        original_start, original_end = mapped
        while original_start < original_end and paragraph["text"][original_start].isspace():
            original_start += 1
        while original_end > original_start and paragraph["text"][original_end - 1].isspace():
            original_end -= 1
        original_quote = paragraph["text"][original_start:original_end]
        if len(normalize_text(original_quote)) < 12:
            dropped += 1
            continue
        if any(
            item.paragraph_id == paragraph["id"]
            and not (original_end <= item.start_offset or original_start >= item.end_offset)
            for item in valid
        ):
            continue
        valid.append(
            ValidEvidence(
                paragraph_id=paragraph["id"],
                page=paragraph["page"],
                quote=original_quote,
                start_offset=original_start,
                end_offset=original_end,
                ord=paragraph["ord"],
            )
        )
    valid.sort(key=lambda item: item.ord)
    if len(valid) > 5:
        dropped += len(valid) - 5
        valid = valid[:5]
    return valid, dropped
