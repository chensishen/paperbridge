"""Strict backend evidence verification and canonical offset mapping (§6.4)."""

from __future__ import annotations

from dataclasses import dataclass

from app.models.base import EvidenceClaim, Passage
from app.pdf.normalize import normalize_text, normalize_with_offsets

MIN_QUOTE_LEN = 12
MAX_QUOTE_LEN = 400
MAX_EVIDENCE_ITEMS = 5


@dataclass
class VerifiedEvidence:
    paragraph_id: str
    page: int
    quote: str  # Sliced strictly from paragraph.text[start_offset:end_offset]
    start_offset: int
    end_offset: int
    ord: int


def verify_evidence(
    claims: list[EvidenceClaim],
    candidate_passages: list[Passage],
) -> tuple[list[VerifiedEvidence], str, int]:
    """Validate every EvidenceClaim against the exact candidate passages sent to the model.

    Returns (verified_list, support_status, dropped_count).
    """
    by_pid: dict[str, tuple[int, Passage, str, list[tuple[int, int]]]] = {}
    for idx, p in enumerate(candidate_passages):
        norm_p, span_map = normalize_with_offsets(p.text)
        by_pid[p.paragraph_id] = (idx, p, norm_p, span_map)

    per_para_intervals: dict[str, list[tuple[int, int]]] = {}
    dropped = 0

    for claim in claims:
        # 1. paragraph_id MUST belong to candidate_passages passed to the model (T-30)
        entry = by_pid.get(claim.paragraph_id)
        if entry is None:
            dropped += 1
            continue

        _p_ord, passage, norm_p, span_map = entry

        # 2. Canonical normalize quote; length MUST be 12..400 chars
        q = normalize_text(claim.quote)
        if len(q) < MIN_QUOTE_LEN or len(q) > MAX_QUOTE_LEN:
            dropped += 1
            continue

        # 3. `q` MUST be a contiguous substring of `norm_p`
        pos = norm_p.find(q)
        if pos == -1:
            dropped += 1
            continue

        end_pos = pos + len(q)
        # 4. Map back to paragraphs.text exact offsets (NEVER trust model's string)
        orig_start = span_map[pos][0]
        orig_end = span_map[end_pos - 1][1]
        if orig_end <= orig_start or orig_end > len(passage.text):
            dropped += 1
            continue

        per_para_intervals.setdefault(claim.paragraph_id, []).append((orig_start, orig_end))

    # 5. Merge overlapping intervals within same paragraph, order by paragraph order, max 5 items (T-31)
    verified: list[VerifiedEvidence] = []
    ordered_pids = sorted(per_para_intervals.keys(), key=lambda pid: by_pid[pid][0])

    for pid in ordered_pids:
        _p_ord, passage, _norm_p, _span_map = by_pid[pid]
        ivs = sorted(per_para_intervals[pid], key=lambda x: (x[0], x[1]))
        merged: list[tuple[int, int]] = []
        for s, e in ivs:
            if merged and s <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(merged[-1][1], e))
            else:
                merged.append((s, e))
        for s, e in merged:
            exact_slice = passage.text[s:e]
            verified.append(
                VerifiedEvidence(
                    paragraph_id=pid,
                    page=passage.page,
                    quote=exact_slice,
                    start_offset=s,
                    end_offset=e,
                    ord=len(verified),
                )
            )
            if len(verified) >= MAX_EVIDENCE_ITEMS:
                break
        if len(verified) >= MAX_EVIDENCE_ITEMS:
            break

    # Support status (§6.4)
    if len(verified) == 0:
        status = "unsupported"
    elif dropped > 0:
        status = "partial"
    else:
        status = "supported"

    return verified, status, dropped
