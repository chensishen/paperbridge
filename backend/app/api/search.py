"""Full-text FTS5 search endpoint with safe operator escaping (§8, §12.2 T-13)."""

from __future__ import annotations

import json
import re
from typing import Any

from fastapi import APIRouter, Query, Request

from app.db import Database
from app.errors import AppError
from app.pdf.normalize import normalize_with_offsets

router = APIRouter(prefix="/api/papers", tags=["search"])


def escape_fts5_query(raw_query: str) -> tuple[str, list[str]]:
    """Escape arbitrary user input into safe FTS5 quoted tokens (AND semantics)."""
    cleaned = raw_query.replace('"', " ")
    # Split into word/phrase tokens keeping hyphens inside quoted phrases
    tokens = [tok.strip() for tok in re.split(r"[\s()*:^~+|&<>\\/,;!?\[\]{}]+", cleaned) if tok.strip()]
    safe_tokens = [tok for tok in tokens if re.search(r"[A-Za-z0-9\u4e00-\u9fff]", tok)]
    if not safe_tokens:
        return "", []
    fts_expr = " ".join(f'"{tok}"' for tok in safe_tokens)
    return fts_expr, [tok.lower() for tok in safe_tokens]


def _compute_highlights_and_snippet(
    text: str,
    lower_terms: list[str],
) -> tuple[str, list[list[int]], list[list[int]]]:
    """Return (snippet, snippet_highlights, full_text_highlights)."""
    norm_txt, span_map = normalize_with_offsets(text)
    full_intervals: list[list[int]] = []

    for term in lower_terms:
        t_norm, _ = normalize_with_offsets(term)
        if not t_norm:
            continue
        pos = 0
        while True:
            idx = norm_txt.find(t_norm, pos)
            if idx == -1:
                break
            end_idx = idx + len(t_norm)
            os = span_map[idx][0]
            oe = span_map[end_idx - 1][1]
            full_intervals.append([os, oe])
            pos = idx + 1

    full_intervals.sort(key=lambda iv: (iv[0], iv[1]))
    merged: list[list[int]] = []
    for iv in full_intervals:
        if merged and iv[0] <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], iv[1])
        else:
            merged.append(iv[:])

    if not merged:
        snippet = text[:160] + ("…" if len(text) > 160 else "")
        return snippet, [], []

    first_s = merged[0][0]
    win_start = max(0, first_s - 48)
    win_end = min(len(text), win_start + 180)
    prefix_ellipsis = "…" if win_start > 0 else ""
    suffix_ellipsis = "…" if win_end < len(text) else ""
    shift = len(prefix_ellipsis) - win_start
    snippet = prefix_ellipsis + text[win_start:win_end] + suffix_ellipsis

    snip_highlights: list[list[int]] = []
    for s, e in merged:
        if e <= win_start or s >= win_end:
            continue
        cs = max(s, win_start) + shift
        ce = min(e, win_end) + shift
        snip_highlights.append([cs, ce])

    return snippet, snip_highlights, merged


@router.get("/{paper_id}/search")
async def search_paper(
    paper_id: str,
    request: Request,
    q: str = Query(default="", max_length=500),
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)

        fts_expr, lower_terms = escape_fts5_query(q)
        if not fts_expr:
            return {"hits": [], "total": 0}

        rows = conn.execute(
            """
            SELECT p.id AS paragraph_id,
                   p.page,
                   p.ord,
                   p.chapter_id,
                   p.text,
                   p.bboxes,
                   c.title AS chapter_title,
                   bm25(paragraphs_fts) AS score
              FROM paragraphs_fts
              JOIN paragraphs p ON p.rowid = paragraphs_fts.rowid
              JOIN chapters c ON c.id = p.chapter_id
             WHERE p.paper_id = ? AND paragraphs_fts MATCH ?
             ORDER BY p.page ASC, p.ord ASC
             LIMIT ?
            """,
            (paper_id, fts_expr, limit),
        ).fetchall()

        total_row = conn.execute(
            """
            SELECT COUNT(*)
              FROM paragraphs_fts
              JOIN paragraphs p ON p.rowid = paragraphs_fts.rowid
             WHERE p.paper_id = ? AND paragraphs_fts MATCH ?
            """,
            (paper_id, fts_expr),
        ).fetchone()
        total_hits = int(total_row[0]) if total_row else len(rows)

    hits: list[dict[str, Any]] = []
    for r in rows:
        snippet, snip_hl, text_hl = _compute_highlights_and_snippet(r["text"], lower_terms)
        hits.append(
            {
                "paragraph_id": r["paragraph_id"],
                "page": r["page"],
                "chapter_id": r["chapter_id"],
                "chapter_title": r["chapter_title"],
                "snippet": snippet,
                "highlights": snip_hl,
                "text_highlights": text_hl,
                "bboxes": json.loads(r["bboxes"]),
            }
        )

    return {"hits": hits, "total": total_hits}
