"""Generate a Chinese-replaced PDF overlaying translated paragraphs onto the original PDF layout."""

from __future__ import annotations

import html
from pathlib import Path
from typing import Any

import pymupdf as fitz


def _bbox_page(bb: list[float], default_page: int) -> int:
    if len(bb) >= 5:
        return int(round(bb[4]))
    return default_page


def _split_disjoint_column_rects(
    bboxes: list[list[float]], page_w: float
) -> list[fitz.Rect]:
    """Split a paragraph's line bboxes into 1 (single-col) or 2 (same-page cross-col) clean rects."""
    if not bboxes:
        return []
    mid_x = page_w * 0.5
    left_bbs: list[list[float]] = []
    right_bbs: list[list[float]] = []
    has_crossing = False
    for bb in bboxes:
        if bb[0] < mid_x - 8.0 and bb[2] > mid_x + 8.0:
            has_crossing = True
            break
        if bb[2] <= mid_x + 8.0:
            left_bbs.append(bb)
        else:
            right_bbs.append(bb)

    def _union_rect(group: list[list[float]]) -> fitz.Rect:
        x0 = min(b[0] for b in group)
        y0 = min(b[1] for b in group)
        x1 = max(b[2] for b in group)
        y1 = max(b[3] for b in group)
        return fitz.Rect(x0, y0, x1, y1)

    if not has_crossing and left_bbs and right_bbs:
        if min(b[0] for b in right_bbs) - max(b[2] for b in left_bbs) >= 6.0:
            return [_union_rect(left_bbs), _union_rect(right_bbs)]

    return [_union_rect(bboxes)]


def _split_text_proportionally(text: str, weights: list[float]) -> list[str]:
    """Split Chinese translation text across multiple rects (cross-column / cross-page) proportionally."""
    n = len(weights)
    if n <= 1:
        return [text]
    total_w = sum(max(1.0, w) for w in weights)
    if total_w <= 0 or not text:
        return [text] + [""] * (n - 1)

    parts: list[str] = []
    cursor = 0
    total_len = len(text)
    for idx, w in enumerate(weights):
        if idx == n - 1:
            parts.append(text[cursor:].strip())
            break
        target_chars = max(1, int(round(total_len * (max(1.0, w) / total_w))))
        split_at = min(total_len, cursor + target_chars)
        # Prefer splitting at a natural Chinese/ASCII punctuation boundary near split_at
        window_start = max(cursor + 1, split_at - 14)
        window_end = min(total_len, split_at + 14)
        best_cut = split_at
        for punct in ("。", "！", "？", "；", "，", ".", ";", ",", " "):
            pos = text.rfind(punct, window_start, window_end)
            if pos != -1:
                best_cut = pos + 1
                break
        parts.append(text[cursor:best_cut].strip())
        cursor = best_cut
    return parts


def render_translated_pdf(
    original_pdf_path: Path,
    translated_paragraphs: list[dict[str, Any]],
) -> bytes:
    """Create a new PDF with translated paragraphs replacing the original English text in-place.

    Each item in `translated_paragraphs` contains:
      - page: int (1-based)
      - kind: str ('heading' | 'body' | 'caption' | 'formula' | 'other' | 'reference')
      - bboxes: list[list[float]]  (each [x0, y0, x1, y1] or [x0, y0, x1, y1, page_num])
      - translation_text: str
    """
    doc = fitz.open(str(original_pdf_path))
    try:
        page_count = doc.page_count
        # Collect overlay operations per page: list of (rect, kind, zh_text, line_bboxes)
        per_page_ops: dict[int, list[tuple[fitz.Rect, str, str, list[list[float]]]]] = {}

        for item in translated_paragraphs:
            zh_text = str(item.get("translation_text") or "").strip()
            if not zh_text:
                continue
            kind = str(item.get("kind") or "body")
            if kind == "reference":
                continue
            default_page = int(item.get("page") or 1)
            raw_bboxes = item.get("bboxes") or []
            if not raw_bboxes:
                continue

            # Group bboxes by page number
            by_page: dict[int, list[list[float]]] = {}
            for bb in raw_bboxes:
                if len(bb) < 4:
                    continue
                pg = _bbox_page(bb, default_page)
                if 1 <= pg <= page_count:
                    by_page.setdefault(pg, []).append([float(bb[0]), float(bb[1]), float(bb[2]), float(bb[3])])

            if not by_page:
                continue

            # Build ordered (page_num, rect, line_bboxes) segments across columns & pages
            segments: list[tuple[int, fitz.Rect, list[list[float]]]] = []
            for pg in sorted(by_page.keys()):
                pg_w = float(doc[pg - 1].rect.width or 595.0)
                rects = _split_disjoint_column_rects(by_page[pg], pg_w)
                for r in rects:
                    # Gather line boxes inside this column rect
                    seg_lines = [
                        b
                        for b in by_page[pg]
                        if b[0] >= r.x0 - 2.0 and b[2] <= r.x1 + 2.0 and b[1] >= r.y0 - 2.0 and b[3] <= r.y1 + 2.0
                    ]
                    segments.append((pg, r, seg_lines or by_page[pg]))

            if not segments:
                continue

            weights = [max(10.0, seg[1].width * seg[1].height) for seg in segments]
            zh_parts = _split_text_proportionally(zh_text, weights)
            for (pg, rect, seg_lines), part_txt in zip(segments, zh_parts):
                if not part_txt:
                    continue
                per_page_ops.setdefault(pg, []).append((rect, kind, part_txt, seg_lines))

        # Apply crisp white-out + Chinese HTML box overlay on each affected page
        for pg_num, ops in per_page_ops.items():
            page = doc[pg_num - 1]
            pg_rect = page.rect
            for rect, kind, part_txt, seg_lines in ops:
                # 1) White-out exact original English text boxes (preserves surrounding diagrams/rules!)
                for lb in seg_lines:
                    cover = fitz.Rect(
                        max(pg_rect.x0, lb[0] - 1.2),
                        max(pg_rect.y0, lb[1] - 0.8),
                        min(pg_rect.x1, lb[2] + 1.2),
                        min(pg_rect.y1, lb[3] + 1.0),
                    )
                    if cover.width > 1.0 and cover.height > 1.0:
                        page.draw_rect(cover, color=None, fill=(1, 1, 1), overlay=True)

                # Also white-out the clean union box slightly inset to avoid faint leftover descenders
                draw_rect = fitz.Rect(
                    max(pg_rect.x0 + 2.0, rect.x0 - 1.0),
                    max(pg_rect.y0 + 2.0, rect.y0 - 1.0),
                    min(pg_rect.x1 - 2.0, rect.x1 + 1.5),
                    min(pg_rect.y1 - 2.0, rect.y1 + 1.5),
                )
                if draw_rect.width < 12.0 or draw_rect.height < 8.0:
                    continue
                page.draw_rect(draw_rect, color=None, fill=(1, 1, 1), overlay=True)

                # 2) Estimate natural font size from line height & kind
                line_heights = [max(6.0, lb[3] - lb[1]) for lb in seg_lines]
                avg_lh = sum(line_heights) / len(line_heights) if line_heights else 12.0
                if kind == "heading":
                    base_pt = max(9.5, min(15.5, avg_lh * 0.78))
                    weight_css = "font-weight:700;"
                    lh_css = "1.22"
                elif kind == "caption":
                    base_pt = max(7.5, min(9.5, avg_lh * 0.72))
                    weight_css = "font-weight:400;"
                    lh_css = "1.28"
                else:
                    base_pt = max(8.2, min(10.8, avg_lh * 0.74))
                    weight_css = "font-weight:400;"
                    lh_css = "1.32"

                safe_html = html.escape(part_txt).replace("\n", "<br/>")
                snippet = (
                    f'<div style="font-size:{base_pt:.1f}pt;{weight_css}'
                    f'line-height:{lh_css};color:#0f172a;margin:0;padding:0;text-align:left;">'
                    f"{safe_html}</div>"
                )
                # scale_low=0.50 lets PyMuPDF auto-fit slightly longer Chinese text cleanly without clipping!
                page.insert_htmlbox(draw_rect, snippet, scale_low=0.50, overlay=True)

        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()
