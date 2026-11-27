"""Three-step anchor resolution and relocation (§5.3, §8)."""

from __future__ import annotations

import json
import re
import sqlite3
from typing import Any

from app.errors import AppError
from app.pdf.normalize import normalize_text, normalize_with_offsets


def _fts_escape_or_words(norm_quote: str, max_words: int = 8) -> str:
    words = [w for w in re.findall(r"[a-z0-9\u4e00-\u9fff]+", norm_quote.lower()) if len(w) >= 2]
    picked = words[:max_words]
    if not picked:
        return ""
    return " OR ".join(f'"{w}"' for w in picked)


def _score_context(
    para_norm: str,
    match_start: int,
    match_end: int,
    norm_prefix: str,
    norm_suffix: str,
) -> int:
    score = 0
    if norm_prefix:
        before = para_norm[max(0, match_start - len(norm_prefix) - 8) : match_start]
        # Count common suffix chars
        for k in range(1, min(len(norm_prefix), len(before)) + 1):
            if before.endswith(norm_prefix[-k:]):
                score += k
    if norm_suffix:
        after = para_norm[match_end : match_end + len(norm_suffix) + 8]
        for k in range(1, min(len(norm_suffix), len(after)) + 1):
            if after.startswith(norm_suffix[:k]):
                score += k
    return score


def _find_in_single_paragraph(
    row: sqlite3.Row,
    norm_quote: str,
    norm_prefix: str,
    norm_suffix: str,
) -> tuple[int, int, int] | None:
    """Find `norm_quote` inside `row['text']` and return (orig_start, orig_end, context_score)."""
    disp_text: str = row["text"]
    para_norm, span_map = normalize_with_offsets(disp_text)
    if not para_norm or not norm_quote:
        return None

    best: tuple[int, int, int] | None = None
    search_from = 0
    while True:
        idx = para_norm.find(norm_quote, search_from)
        if idx == -1:
            break
        end_idx = idx + len(norm_quote)
        orig_start = span_map[idx][0]
        orig_end = span_map[end_idx - 1][1]
        sc = _score_context(para_norm, idx, end_idx, norm_prefix, norm_suffix)
        if best is None or sc > best[2]:
            best = (orig_start, orig_end, sc)
        search_from = idx + 1
    return best


def _find_across_paragraphs(
    rows: list[sqlite3.Row],
    norm_quote: str,
) -> dict[str, Any] | None:
    """Match a selection spanning 2+ consecutive paragraphs."""
    if len(rows) < 2 or not norm_quote:
        return None

    # Build combined norm_text with space separators and map each char to (row_idx, orig_start, orig_end)
    comb_chars: list[str] = []
    comb_map: list[tuple[int, int, int]] = []
    for r_idx, r in enumerate(rows):
        p_norm, p_map = normalize_with_offsets(r["text"])
        if not p_norm:
            continue
        if comb_chars:
            comb_chars.append(" ")
            comb_map.append((r_idx, 0, 0))
        for ch, (os, oe) in zip(p_norm, p_map):
            comb_chars.append(ch)
            comb_map.append((r_idx, os, oe))

    combined = "".join(comb_chars)
    pos = combined.find(norm_quote)
    if pos == -1:
        return None
    end_pos = pos + len(norm_quote) - 1
    first_r_idx, char_start, _ = comb_map[pos]
    last_r_idx, _, char_end = comb_map[end_pos]
    covered_rows = rows[first_r_idx : last_r_idx + 1]

    quote_parts: list[str] = []
    for idx_in_cov, r in enumerate(covered_rows):
        txt = r["text"]
        s = char_start if idx_in_cov == 0 else 0
        e = char_end if idx_in_cov == len(covered_rows) - 1 else len(txt)
        quote_parts.append(txt[s:e])

    first_row = covered_rows[0]
    last_row = covered_rows[-1]
    prefix_str = first_row["text"][max(0, char_start - 32) : char_start]
    suffix_str = last_row["text"][char_end : char_end + 32]

    return {
        "paragraph_id": first_row["id"],
        "paragraph_ids": [r["id"] for r in covered_rows],
        "page": int(first_row["page"]),
        "char_start": char_start,
        "char_end": char_end,
        "text_hash": first_row["text_hash"],
        "prefix": prefix_str,
        "suffix": suffix_str,
        "quote": "\n".join(p for p in quote_parts if p),
    }


def resolve_selection_anchor(
    conn: sqlite3.Connection,
    paper_id: str,
    page: int,
    selected_text: str,
    prefix: str = "",
    suffix: str = "",
) -> dict[str, Any]:
    """Resolve user text selection to a canonical anchor JSON (§5.3, §8)."""
    norm_quote = normalize_text(selected_text)
    if not norm_quote:
        raise AppError(
            "ANCHOR_NOT_FOUND",
            "无法定位所选文本，请重新在正文区域选择。",
            status_code=404,
        )
    norm_prefix = normalize_text(prefix[-32:] if prefix else "")
    norm_suffix = normalize_text(suffix[:32] if suffix else "")

    # Step A: search paragraphs on target page (and previous page in case a cross-page paragraph continues onto `page`)
    page_rows = conn.execute(
        "SELECT id, page, ord, text, norm_text, text_hash, has_formula, bboxes FROM paragraphs WHERE paper_id = ? AND page IN (?, ?) ORDER BY CASE WHEN page = ? THEN 0 ELSE 1 END, ord",
        (paper_id, page, max(1, page - 1), page),
    ).fetchall()

    best_hit: tuple[sqlite3.Row, int, int, int] | None = None
    for row in page_rows:
        found = _find_in_single_paragraph(row, norm_quote, norm_prefix, norm_suffix)
        if found is not None:
            os, oe, sc = found
            if best_hit is None or sc > best_hit[3]:
                best_hit = (row, os, oe, sc)

    if best_hit is not None:
        row, os, oe, _ = best_hit
        disp = row["text"]
        return {
            "paragraph_id": row["id"],
            "paragraph_ids": [row["id"]],
            "page": int(row["page"]),
            "char_start": os,
            "char_end": oe,
            "text_hash": row["text_hash"],
            "prefix": disp[max(0, os - 32) : os],
            "suffix": disp[oe : oe + 32],
            "quote": disp[os:oe],
            "has_formula": bool(row["has_formula"]),
        }

    # Try cross-paragraph selection on target page (and adjacent page if needed)
    adj_rows = conn.execute(
        "SELECT id, page, ord, text, norm_text, text_hash, has_formula, bboxes FROM paragraphs WHERE paper_id = ? AND page IN (?, ?) ORDER BY ord",
        (paper_id, page, page + 1),
    ).fetchall()
    multi = _find_across_paragraphs(adj_rows, norm_quote)
    if multi is not None:
        covered_set = set(multi["paragraph_ids"])
        multi["has_formula"] = any(bool(r["has_formula"]) for r in adj_rows if r["id"] in covered_set)
        return multi

    # Step B (FTS5 full-paper fallback, §5.3 step 3)
    fts_q = _fts_escape_or_words(norm_quote, max_words=8)
    if fts_q:
        cand_rows = conn.execute(
            """
            SELECT p.id, p.page, p.ord, p.text, p.norm_text, p.text_hash, p.has_formula, p.bboxes
              FROM paragraphs_fts f
              JOIN paragraphs p ON p.rowid = f.rowid
             WHERE p.paper_id = ? AND paragraphs_fts MATCH ?
            """,
            (paper_id, fts_q),
        ).fetchall()
        cand_sorted = sorted(cand_rows, key=lambda r: (abs(int(r["page"]) - page), int(r["ord"])))
        for row in cand_sorted:
            found = _find_in_single_paragraph(row, norm_quote, norm_prefix, norm_suffix)
            if found is not None:
                os, oe, _ = found
                disp = row["text"]
                return {
                    "paragraph_id": row["id"],
                    "paragraph_ids": [row["id"]],
                    "page": int(row["page"]),
                    "char_start": os,
                    "char_end": oe,
                    "text_hash": row["text_hash"],
                    "prefix": disp[max(0, os - 32) : os],
                    "suffix": disp[oe : oe + 32],
                    "quote": disp[os:oe],
                    "has_formula": bool(row["has_formula"]),
                }

    raise AppError(
        "ANCHOR_NOT_FOUND",
        "无法定位所选文本，请重新选择。",
        status_code=404,
    )


def relocate_anchor(
    conn: sqlite3.Connection,
    paper_id: str,
    anchor: dict[str, Any],
) -> dict[str, Any]:
    """Relocate a saved anchor using the 3-step algorithm in §5.3.

    Returns `{valid: bool, step: 1|2|3|None, page, paragraph_id, paragraph_ids, char_start, char_end, bboxes}`.
    """
    para_id = str(anchor.get("paragraph_id") or "")
    para_ids = list(anchor.get("paragraph_ids") or ([para_id] if para_id else []))
    anchor_page = int(anchor.get("page") or 1)
    char_start = int(anchor.get("char_start") or 0)
    char_end = int(anchor.get("char_end") or 0)
    expected_hash = str(anchor.get("text_hash") or "")
    quote = str(anchor.get("quote") or "")
    norm_quote = normalize_text(quote)
    norm_prefix = normalize_text(str(anchor.get("prefix") or ""))
    norm_suffix = normalize_text(str(anchor.get("suffix") or ""))

    if not norm_quote:
        return {"valid": False, "step": None}

    # Step 1: Offset + Hash (§5.3 step 1)
    if para_id:
        row = conn.execute(
            "SELECT id, page, text, norm_text, text_hash, bboxes, chapter_id FROM paragraphs WHERE id = ? AND paper_id = ?",
            (para_id, paper_id),
        ).fetchone()
        if row and row["text_hash"] == expected_hash:
            if len(para_ids) <= 1:
                sliced = row["text"][char_start:char_end]
                if normalize_text(sliced) == norm_quote:
                    return {
                        "valid": True,
                        "step": 1,
                        "page": int(row["page"]),
                        "paragraph_id": row["id"],
                        "paragraph_ids": [row["id"]],
                        "chapter_id": row["chapter_id"],
                        "char_start": char_start,
                        "char_end": char_end,
                        "bboxes": json.loads(row["bboxes"]),
                    }
            else:
                placeholders = ",".join("?" for _ in para_ids)
                m_rows = conn.execute(
                    f"SELECT id, page, text, bboxes, chapter_id FROM paragraphs WHERE paper_id = ? AND id IN ({placeholders}) ORDER BY ord",
                    [paper_id, *para_ids],
                ).fetchall()
                if len(m_rows) == len(para_ids):
                    parts = []
                    all_bboxes = []
                    for i_m, mr in enumerate(m_rows):
                        s = char_start if i_m == 0 else 0
                        e = char_end if i_m == len(m_rows) - 1 else len(mr["text"])
                        parts.append(mr["text"][s:e])
                        all_bboxes.extend(json.loads(mr["bboxes"]))
                    if normalize_text(" ".join(parts)) == norm_quote:
                        return {
                            "valid": True,
                            "step": 1,
                            "page": int(m_rows[0]["page"]),
                            "paragraph_id": m_rows[0]["id"],
                            "paragraph_ids": [mr["id"] for mr in m_rows],
                            "chapter_id": m_rows[0]["chapter_id"],
                            "char_start": char_start,
                            "char_end": char_end,
                            "bboxes": all_bboxes,
                        }

    # Step 2: Quote + Context on anchor.page (and adjacent previous page for cross-page paragraphs) (§5.3 step 2)
    page_rows = conn.execute(
        "SELECT id, page, ord, text, norm_text, text_hash, bboxes, chapter_id FROM paragraphs WHERE paper_id = ? AND page IN (?, ?) ORDER BY CASE WHEN page = ? THEN 0 ELSE 1 END, ord",
        (paper_id, anchor_page, max(1, anchor_page - 1), anchor_page),
    ).fetchall()
    best_s2: tuple[sqlite3.Row, int, int, int] | None = None
    for row in page_rows:
        found = _find_in_single_paragraph(row, norm_quote, norm_prefix, norm_suffix)
        if found is not None:
            os, oe, sc = found
            if best_s2 is None or sc > best_s2[3]:
                best_s2 = (row, os, oe, sc)
    if best_s2 is not None:
        row, os, oe, _ = best_s2
        return {
            "valid": True,
            "step": 2,
            "page": int(row["page"]),
            "paragraph_id": row["id"],
            "paragraph_ids": [row["id"]],
            "chapter_id": row["chapter_id"],
            "char_start": os,
            "char_end": oe,
            "bboxes": json.loads(row["bboxes"]),
        }

    # Step 3: Full-text FTS5 fallback across paper (§5.3 step 3)
    fts_q = _fts_escape_or_words(norm_quote, max_words=8)
    if fts_q:
        cand_rows = conn.execute(
            """
            SELECT p.id, p.page, p.ord, p.text, p.norm_text, p.text_hash, p.bboxes, p.chapter_id
              FROM paragraphs_fts f
              JOIN paragraphs p ON p.rowid = f.rowid
             WHERE p.paper_id = ? AND paragraphs_fts MATCH ?
            """,
            (paper_id, fts_q),
        ).fetchall()
        cand_sorted = sorted(cand_rows, key=lambda r: (abs(int(r["page"]) - anchor_page), int(r["ord"])))
        for row in cand_sorted:
            found = _find_in_single_paragraph(row, norm_quote, norm_prefix, norm_suffix)
            if found is not None:
                os, oe, _ = found
                return {
                    "valid": True,
                    "step": 3,
                    "page": int(row["page"]),
                    "paragraph_id": row["id"],
                    "paragraph_ids": [row["id"]],
                    "chapter_id": row["chapter_id"],
                    "char_start": os,
                    "char_end": oe,
                    "bboxes": json.loads(row["bboxes"]),
                }

    return {"valid": False, "step": None}
