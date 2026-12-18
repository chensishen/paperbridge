"""Generate a Chinese-replaced PDF overlaying translated paragraphs onto the original PDF layout."""

from __future__ import annotations

import hashlib
import json
import re
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any

import pymupdf as fitz

from app.qa.translatable import clean_translation_output, should_skip_translation


def _detect_protected_figure_rects(page: fitz.Page) -> list[fitz.Rect]:
    """Identify image/diagram/table bounding regions whose inner text labels must stay untouched."""
    protected: list[fitz.Rect] = []
    pg_rect = page.rect
    pg_area = max(1.0, pg_rect.width * pg_rect.height)

    # 1) Embedded raster images (plots, photos, diagrams)
    try:
        for info in page.get_image_info():
            bb = info.get("bbox")
            if bb and len(bb) >= 4:
                r = fitz.Rect(bb[0], bb[1], bb[2], bb[3])
                if r.width * r.height >= 1200.0 and r.width * r.height < pg_area * 0.85:
                    protected.append(r)
    except Exception:  # noqa: BLE001
        pass

    # 2) Vector diagrams / colored flowchart boxes (e.g. Transformer architecture figure, bar charts)
    try:
        box_rects: list[fitz.Rect] = []
        h_rules: list[fitz.Rect] = []
        for d in page.get_drawings():
            r = d.get("rect")
            if not r:
                continue
            w, h = float(r.width), float(r.height)
            if w > pg_rect.width * 0.92 and h > pg_rect.height * 0.85:
                continue  # skip full-page background frame
            if w >= 120.0 and h <= 2.5:
                h_rules.append(fitz.Rect(r))
            elif w >= 16.0 and h >= 10.0 and (d.get("fill") is not None or d.get("color") is not None):
                # Non-white filled shape or diagram box
                fill = d.get("fill")
                if fill is not None and len(fill) >= 3 and all(c > 0.96 for c in fill[:3]):
                    continue
                box_rects.append(fitz.Rect(r))

        # Cluster dense vector diagram boxes into figure envelopes (skip isolated decorative bars)
        if len(box_rects) >= 4:
            # Simple union of nearby boxes (within 24pt)
            clusters: list[tuple[fitz.Rect, int]] = []
            for br in box_rects:
                merged_idx = -1
                for idx, (cr, cnt) in enumerate(clusters):
                    expanded = fitz.Rect(cr.x0 - 24, cr.y0 - 24, cr.x1 + 24, cr.y1 + 24)
                    if expanded.intersects(br):
                        clusters[idx] = (cr | br, cnt + 1)
                        merged_idx = idx
                        break
                if merged_idx == -1:
                    clusters.append((br, 1))
            for cr, cnt in clusters:
                if cnt >= 4 and cr.width >= 80.0 and cr.height >= 60.0 and (cr.width * cr.height) < pg_area * 0.72:
                    protected.append(cr)

        # Detect academic booktabs tables bounded by >= 3 aligned horizontal rules (top/mid/bottom)
        if len(h_rules) >= 3:
            h_rules.sort(key=lambda r: r.y0)
            i = 0
            while i < len(h_rules):
                group = [h_rules[i]]
                j = i + 1
                while j < len(h_rules):
                    prev_r = group[-1]
                    cur_r = h_rules[j]
                    # Rules in same table have overlapping X spans and vertical gap <= 220pt
                    x_overlap = min(prev_r.x1, cur_r.x1) - max(prev_r.x0, cur_r.x0)
                    min_w = max(1.0, min(prev_r.width, cur_r.width))
                    if x_overlap / min_w >= 0.65 and (cur_r.y0 - prev_r.y1) <= 220.0:
                        group.append(cur_r)
                        j += 1
                    else:
                        break
                if len(group) >= 3:
                    tx0 = min(r.x0 for r in group)
                    ty0 = min(r.y0 for r in group)
                    tx1 = max(r.x1 for r in group)
                    ty1 = max(r.y1 for r in group)
                    if (ty1 - ty0) >= 35.0 and (ty1 - ty0) < pg_rect.height * 0.65:
                        protected.append(fitz.Rect(tx0 - 2.0, ty0, tx1 + 2.0, ty1))
                i = max(i + 1, j)
    except Exception:  # noqa: BLE001
        pass

    return protected


def _overlaps_protected(rect: fitz.Rect, protected: list[fitz.Rect]) -> bool:
    area = max(1.0, rect.width * rect.height)
    for pr in protected:
        inter = rect & pr
        if not inter.is_empty and (inter.width * inter.height) / area >= 0.45:
            return True
    return False


def _clean_zh_for_pdf(text: str) -> str:
    """Collapse stray mid-sentence newlines from MT/PDF extraction so Chinese wraps smoothly."""
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    # Join CJK-adjacent newlines without introducing awkward spaces, keep space around ASCII tokens
    cleaned = re.sub(r"(?<=[\u4e00-\u9fff，。；：！？、）》」])\s*\n+\s*(?=[\u4e00-\u9fff（《「])", "", cleaned)
    cleaned = re.sub(r"\s*\n+\s*", " ", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    return cleaned.strip()

# Module-level cached CJK font and content-addressed LRU cache for instant repeat serves
_CJK_FONT_LOCK = threading.Lock()
_CJK_FONT: fitz.Font | None = None

_PDF_CACHE_LOCK = threading.Lock()
_PDF_CACHE: OrderedDict[str, bytes] = OrderedDict()
_PDF_CACHE_MAX_ITEMS = 8


def _get_cjk_font() -> fitz.Font:
    global _CJK_FONT
    if _CJK_FONT is None:
        with _CJK_FONT_LOCK:
            if _CJK_FONT is None:
                _CJK_FONT = fitz.Font("cjk")
    return _CJK_FONT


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


def _compute_cache_key(
    original_pdf_path: Path, translated_paragraphs: list[dict[str, Any]]
) -> str:
    st = original_pdf_path.stat()
    h = hashlib.sha256()
    h.update(f"{original_pdf_path}:{st.st_mtime_ns}:{st.st_size}:".encode("utf-8"))
    for item in translated_paragraphs:
        h.update(
            json.dumps(
                [item.get("page"), item.get("kind"), item.get("translation_text")],
                ensure_ascii=False,
            ).encode("utf-8")
        )
    return h.hexdigest()


def _fit_textwriter(
    page_rect: fitz.Rect,
    draw_rect: fitz.Rect,
    text: str,
    font: fitz.Font,
    base_pt: float,
    lineheight: float,
    color: tuple[float, float, float],
) -> fitz.TextWriter:
    """Create a TextWriter whose text fits cleanly inside `draw_rect`, auto-shrinking gently if needed."""
    min_pt = 6.8
    fs = base_pt
    best_tw: fitz.TextWriter | None = None
    for _ in range(12):
        tw = fitz.TextWriter(page_rect, color=color)
        rem = tw.fill_textbox(draw_rect, text, font=font, fontsize=fs, lineheight=lineheight)
        best_tw = tw
        if not rem:
            return tw
        next_fs = fs * 0.94
        if next_fs < min_pt:
            if fs > min_pt:
                fs = min_pt
                continue
            break
        fs = next_fs
    assert best_tw is not None
    return best_tw


def render_translated_pdf(
    original_pdf_path: Path,
    translated_paragraphs: list[dict[str, Any]],
) -> bytes:
    """Create a new PDF with translated paragraphs replacing the original English text in-place.

    Uses PyMuPDF TextWriter with a cached CJK font + subset_fonts() so generation takes ~50ms
    and produces a compact (~50KB delta) PDF with crisp selectable Chinese text.
    """
    if not translated_paragraphs:
        return original_pdf_path.read_bytes()

    cache_key = _compute_cache_key(original_pdf_path, translated_paragraphs)
    with _PDF_CACHE_LOCK:
        cached = _PDF_CACHE.get(cache_key)
        if cached is not None:
            _PDF_CACHE.move_to_end(cache_key)
            return cached

    font_cjk = _get_cjk_font()
    doc = fitz.open(str(original_pdf_path))
    try:
        page_count = doc.page_count
        per_page_ops: dict[int, list[tuple[fitz.Rect, str, str, list[list[float]], bool]]] = {}

        for item in translated_paragraphs:
            raw_zh = str(item.get("translation_text") or "").strip()
            if not raw_zh:
                continue
            kind = str(item.get("kind") or "body")
            if kind == "reference":
                continue
            default_page = int(item.get("page") or 1)
            source_text = str(item.get("source_text") or "")
            has_formula = bool(item.get("has_formula", False))
            user_edited = bool(item.get("user_edited", False))

            if not user_edited:
                if source_text and should_skip_translation(
                    source_text, kind=kind, page=default_page, has_formula=has_formula
                ):
                    continue
                cleaned_zh = clean_translation_output(source_text, raw_zh)
                if not cleaned_zh:
                    continue
                zh_text = cleaned_zh
            else:
                zh_text = raw_zh

            raw_bboxes = item.get("bboxes") or []
            if not raw_bboxes:
                continue

            by_page: dict[int, list[list[float]]] = {}
            for bb in raw_bboxes:
                if len(bb) < 4:
                    continue
                pg = _bbox_page(bb, default_page)
                if 1 <= pg <= page_count:
                    by_page.setdefault(pg, []).append(
                        [float(bb[0]), float(bb[1]), float(bb[2]), float(bb[3])]
                    )

            if not by_page:
                continue

            segments: list[tuple[int, fitz.Rect, list[list[float]]]] = []
            for pg in sorted(by_page.keys()):
                pg_w = float(doc[pg - 1].rect.width or 595.0)
                rects = _split_disjoint_column_rects(by_page[pg], pg_w)
                for r in rects:
                    seg_lines = [
                        b
                        for b in by_page[pg]
                        if b[0] >= r.x0 - 2.0
                        and b[2] <= r.x1 + 2.0
                        and b[1] >= r.y0 - 2.0
                        and b[3] <= r.y1 + 2.0
                    ]
                    segments.append((pg, r, seg_lines or by_page[pg]))

            if not segments:
                continue

            weights = [max(10.0, seg[1].width * seg[1].height) for seg in segments]
            zh_parts = _split_text_proportionally(zh_text, weights)
            for (pg, rect, seg_lines), part_txt in zip(segments, zh_parts):
                if not part_txt:
                    continue
                per_page_ops.setdefault(pg, []).append((rect, kind, part_txt, seg_lines, user_edited))

        if not per_page_ops:
            return original_pdf_path.read_bytes()

        # Apply fast vector white-out + subsetted CJK TextWriter overlay on each affected page
        for pg_num, ops in per_page_ops.items():
            page = doc[pg_num - 1]
            pg_rect = page.rect
            protected_rects = _detect_protected_figure_rects(page)
            shape = page.new_shape()
            text_writers: list[fitz.TextWriter] = []

            for rect, kind, part_txt, seg_lines, is_user_edited in ops:
                # Never overwrite text inside embedded figures, vector diagrams, or tables (unless manually edited)
                if not is_user_edited and protected_rects and _overlaps_protected(rect, protected_rects):
                    continue
                # 1) White-out exact original English text boxes (preserves surrounding diagrams/rules)
                for lb in seg_lines:
                    cover = fitz.Rect(
                        max(pg_rect.x0, lb[0] - 1.2),
                        max(pg_rect.y0, lb[1] - 0.8),
                        min(pg_rect.x1, lb[2] + 1.2),
                        min(pg_rect.y1, lb[3] + 1.0),
                    )
                    if cover.width > 1.0 and cover.height > 1.0:
                        shape.draw_rect(cover)

                draw_rect = fitz.Rect(
                    max(pg_rect.x0 + 2.0, rect.x0 - 1.0),
                    max(pg_rect.y0 + 2.0, rect.y0 - 1.0),
                    min(pg_rect.x1 - 2.0, rect.x1 + 1.5),
                    min(pg_rect.y1 - 2.0, rect.y1 + 1.5),
                )
                if draw_rect.width < 12.0 or draw_rect.height < 8.0:
                    continue
                shape.draw_rect(draw_rect)

                # 2) Estimate comfortable readable Chinese font size matching the original English scale
                line_heights = [max(6.0, lb[3] - lb[1]) for lb in seg_lines]
                avg_lh = sum(line_heights) / len(line_heights) if line_heights else 12.0
                ref_lh = avg_lh
                if len(seg_lines) >= 2:
                    ys = sorted(lb[1] for lb in seg_lines)
                    steps = [ys[i + 1] - ys[i] for i in range(len(ys) - 1) if 8.0 <= (ys[i + 1] - ys[i]) <= 26.0]
                    if steps:
                        steps.sort()
                        ref_lh = max(avg_lh, steps[len(steps) // 2] * 0.94)

                if kind == "heading":
                    base_pt = max(12.0, min(18.0, ref_lh * 1.02))
                    lh = 1.18
                    color = (0.04, 0.08, 0.18)
                elif kind == "caption":
                    base_pt = max(9.4, min(11.2, ref_lh * 0.90))
                    lh = 1.20
                    color = (0.14, 0.18, 0.25)
                else:
                    base_pt = max(10.5, min(12.6, ref_lh * 0.96))
                    lh = 1.22
                    color = (0.06, 0.09, 0.16)

                clean_txt = _clean_zh_for_pdf(part_txt)
                # For single-line headings, allow horizontal & slight vertical breathing room so headings never shrink tiny
                fit_x1 = draw_rect.x1
                fit_y1 = min(pg_rect.y1 - 2.0, draw_rect.y1 + 4.5)
                if kind == "heading" and len(seg_lines) == 1:
                    col_limit = pg_rect.width * 0.48 if draw_rect.x1 < pg_rect.width * 0.50 else pg_rect.x1 - 24.0
                    # Only expand right if no other translated box occupies the same horizontal band to the right
                    same_row_right = [
                        other_r.x0 - 4.0
                        for other_r, _, _, _, _ in ops
                        if other_r is not rect
                        and other_r.x0 >= draw_rect.x1 - 2.0
                        and other_r.y0 < draw_rect.y1 + 4.0
                        and other_r.y1 > draw_rect.y0 - 4.0
                    ]
                    max_right = min(same_row_right) if same_row_right else col_limit
                    if max_right > fit_x1:
                        fit_x1 = min(max_right, max(fit_x1, draw_rect.x0 + max(draw_rect.width * 1.5, 160.0)))
                    fit_y1 = min(pg_rect.y1 - 2.0, draw_rect.y1 + 7.0)

                fit_rect = fitz.Rect(
                    draw_rect.x0,
                    max(pg_rect.y0 + 1.0, draw_rect.y0 - 0.8),
                    fit_x1,
                    fit_y1,
                )
                tw = _fit_textwriter(pg_rect, fit_rect, clean_txt, font_cjk, base_pt, lh, color)
                text_writers.append(tw)

            shape.finish(color=None, fill=(1, 1, 1))
            shape.commit(overlay=True)
            for tw in text_writers:
                tw.write_text(page, overlay=True)

        # Subset the embedded CJK font so only actually-used glyphs are stored (~30KB instead of 60MB!)
        doc.subset_fonts()
        pdf_bytes = doc.tobytes(garbage=1, deflate=True)
    finally:
        doc.close()

    with _PDF_CACHE_LOCK:
        _PDF_CACHE[cache_key] = pdf_bytes
        while len(_PDF_CACHE) > _PDF_CACHE_MAX_ITEMS:
            _PDF_CACHE.popitem(last=False)

    return pdf_bytes
