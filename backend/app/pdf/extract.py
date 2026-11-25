"""PDF paragraph extraction pipeline (§5.2)."""

from __future__ import annotations

import math
import re
import statistics
from collections import Counter
from dataclasses import dataclass, field
from typing import Callable

import pymupdf as fitz

from app.errors import AppError
from app.pdf.normalize import join_lines_display, normalize_text, text_sha256

MATH_GREEK_CHARS = set(
    "∀∂∃∅∆∇∈∉∋∏∑−∗√∝∞∟∠∧∨∩∪∫≈≠≡≤≥⊂⊃⊆⊇⊕⊗⊥⋅"
    "αβγδεζηθικλμνξοπρςστυφχψω"
    "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ"
    "+-=×÷±<>~^|∑∏√∞"
)

CAPTION_RE = re.compile(r"^(figure|fig\.|table)\b", re.IGNORECASE)
PAGE_NUM_RE = re.compile(r"^(?:page\s*)?(?:\d+|[ivxlcdm]+)(?:\s*(?:/|of)\s*\d+)?$", re.IGNORECASE)


@dataclass
class RawBlock:
    page: int
    x0: float
    y0: float
    x1: float
    y1: float
    page_w: float
    page_h: float
    lines: list[str]
    bboxes: list[list[float]]
    avg_font_size: float
    font_names: set[str]
    text: str = ""
    norm_text: str = ""


@dataclass
class ExtractedParagraph:
    page: int
    ord: int
    text: str
    norm_text: str
    text_hash: str
    bboxes: list[list[float]]
    kind: str
    has_formula: int
    avg_font_size: float
    y0: float
    chapter_id: str = ""
    extra_meta: dict[str, object] = field(default_factory=dict)


def _is_in_margin(b: RawBlock) -> bool:
    top_limit = b.page_h * 0.08
    bottom_limit = b.page_h * 0.92
    center_y = (b.y0 + b.y1) / 2.0
    return b.y1 <= top_limit or center_y <= top_limit or b.y0 >= bottom_limit or center_y >= bottom_limit


def _order_page_blocks(blocks: list[RawBlock]) -> list[RawBlock]:
    """Order blocks on a page using §5.2 rule 2 (full-width separators + 2-column detection)."""
    if not blocks:
        return []
    page_w = blocks[0].page_w
    sorted_by_y = sorted(blocks, key=lambda b: (round(b.y0, 1), round(b.x0, 1)))

    ordered: list[RawBlock] = []
    segment: list[RawBlock] = []

    def flush_segment(seg: list[RawBlock]) -> None:
        if not seg:
            return
        if len(seg) >= 2:
            # Partition x0 into two clusters around midpoint of min(x0) and max(x0)
            xs = [b.x0 for b in seg]
            min_x, max_x = min(xs), max(xs)
            if max_x - min_x > page_w * 0.25:
                split_x = (min_x + max_x) / 2.0
                left = [b for b in seg if b.x0 <= split_x]
                right = [b for b in seg if b.x0 > split_x]
                if left and right:
                    mean_l = sum(b.x0 for b in left) / len(left)
                    mean_r = sum(b.x0 for b in right) / len(right)
                    if mean_r - mean_l > page_w * 0.25:
                        left.sort(key=lambda b: (round(b.y0, 1), round(b.x0, 1)))
                        right.sort(key=lambda b: (round(b.y0, 1), round(b.x0, 1)))
                        ordered.extend(left)
                        ordered.extend(right)
                        return
        seg.sort(key=lambda b: (round(b.y0, 1), round(b.x0, 1)))
        ordered.extend(seg)

    for b in sorted_by_y:
        if (b.x1 - b.x0) > page_w * 0.70:
            flush_segment(segment)
            segment = []
            ordered.append(b)
        else:
            segment.append(b)
    flush_segment(segment)
    return ordered


def _detect_formula(text: str, font_names: set[str]) -> bool:
    font_joined = " ".join(font_names).lower()
    if any(tok in font_joined for tok in ("math", "cmmi", "cmsy", "cmex", "symbol", "symb")):
        return True
    non_space = [c for c in text if not c.isspace()]
    if not non_space:
        return False
    math_cnt = sum(1 for c in non_space if c in MATH_GREEK_CHARS)
    return (math_cnt / len(non_space)) > 0.30


def _classify_preliminary_kind(
    text: str,
    avg_font_size: float,
    body_median_size: float,
    is_formula: bool,
) -> str:
    if CAPTION_RE.match(text):
        return "caption"
    if is_formula:
        return "formula"
    if body_median_size > 0 and avg_font_size >= body_median_size * 1.15 and len(text) < 120:
        return "heading"
    return "body"


def extract_paragraphs(
    doc: fitz.Document,
    on_page_progress: Callable[[int, int], None] | None = None,
    check_cancelled: Callable[[], bool] | None = None,
) -> tuple[str, list[ExtractedParagraph]]:
    """Extract normalized paragraphs from an open PyMuPDF document (§5.1 Check 6, §5.2).

    Returns (inferred_title, paragraphs).
    """
    total_pages = doc.page_count
    sparse_pages = 0
    per_page_blocks: list[list[RawBlock]] = []
    margin_norm_page_sets: dict[str, set[int]] = {}

    for p_idx in range(total_pages):
        if check_cancelled and check_cancelled():
            raise AppError("JOB_CANCELLED", "导入任务已取消。", status_code=499)
        page_num = p_idx + 1
        if on_page_progress:
            on_page_progress(page_num, total_pages)

        page = doc[p_idx]
        page_w = float(page.rect.width or 595.0)
        page_h = float(page.rect.height or 842.0)

        plain_chars = sum(1 for ch in page.get_text("text") if not ch.isspace())
        if plain_chars < 100:
            sparse_pages += 1

        pdict = page.get_text("dict")
        raw_blocks: list[RawBlock] = []
        for blk in pdict.get("blocks", []):
            if blk.get("type") != 0:
                continue
            lines_txt: list[str] = []
            bboxes: list[list[float]] = []
            weighted_size_sum = 0.0
            char_weight_total = 0
            font_names: set[str] = set()

            for ln in blk.get("lines", []):
                spans = ln.get("spans", [])
                if not spans:
                    continue
                ln_str_parts: list[str] = []
                for sp in spans:
                    sp_txt = sp.get("text", "")
                    if not sp_txt:
                        continue
                    ln_str_parts.append(sp_txt)
                    fsize = float(sp.get("size", 10.0) or 10.0)
                    fname = str(sp.get("font", "") or "")
                    if fname:
                        font_names.add(fname)
                    w = len(sp_txt.strip()) or 1
                    weighted_size_sum += fsize * w
                    char_weight_total += w
                ln_str = "".join(ln_str_parts)
                if ln_str.strip():
                    lines_txt.append(ln_str)
                    lb = ln.get("bbox", blk.get("bbox", [0, 0, 0, 0]))
                    bboxes.append([round(float(v), 2) for v in lb])

            if not lines_txt:
                continue

            disp_text = join_lines_display(lines_txt)
            norm = normalize_text(disp_text)
            if not norm:
                continue

            bb = blk.get("bbox", [0, 0, 0, 0])
            avg_fsize = (weighted_size_sum / char_weight_total) if char_weight_total > 0 else 10.0
            rb = RawBlock(
                page=page_num,
                x0=float(bb[0]),
                y0=float(bb[1]),
                x1=float(bb[2]),
                y1=float(bb[3]),
                page_w=page_w,
                page_h=page_h,
                lines=lines_txt,
                bboxes=bboxes,
                avg_font_size=avg_fsize,
                font_names=font_names,
                text=disp_text,
                norm_text=norm,
            )
            if _is_in_margin(rb):
                margin_norm_page_sets.setdefault(norm, set()).add(page_num)
            raw_blocks.append(rb)

        per_page_blocks.append(raw_blocks)

    # Check 6 (§5.1): pages with < 100 extractable chars >= 50% -> SCANNED_PDF_UNSUPPORTED
    if total_pages > 0 and (sparse_pages / total_pages) >= 0.50:
        raise AppError(
            "SCANNED_PDF_UNSUPPORTED",
            "暂不支持扫描版或图片型 PDF（可提取文字不足），请使用包含文本层的 PDF 文件。",
            status_code=422,
            details={"sparse_pages": sparse_pages, "total_pages": total_pages},
        )

    # Repeating header/footer threshold: >= 30% of pages (at least 2 pages when total_pages >= 2)
    min_repeat = max(2, math.ceil(total_pages * 0.30)) if total_pages >= 2 else 2
    repeating_margins = {
        norm for norm, pages in margin_norm_page_sets.items() if len(pages) >= min_repeat
    }

    # Filter headers/footers and order blocks per page
    ordered_pages: list[list[RawBlock]] = []
    font_size_samples: list[float] = []

    for page_blocks in per_page_blocks:
        kept: list[RawBlock] = []
        for rb in page_blocks:
            if _is_in_margin(rb):
                if PAGE_NUM_RE.match(rb.norm_text) or rb.norm_text in repeating_margins:
                    continue
            kept.append(rb)
            if len(rb.text) >= 40:
                font_size_samples.extend([round(rb.avg_font_size, 2)] * min(10, len(rb.text) // 30 + 1))
        ordered_pages.append(_order_page_blocks(kept))

    if not font_size_samples:
        all_sizes = [round(rb.avg_font_size, 2) for pbs in ordered_pages for rb in pbs]
        body_median = statistics.median(all_sizes) if all_sizes else 10.0
    else:
        body_median = statistics.median(font_size_samples)

    # Build paragraphs per page, merging short non-heading/non-formula fragments (< 20 chars)
    paragraphs: list[ExtractedParagraph] = []
    ord_counter = 0
    inferred_title = ""

    for page_num_idx, page_blocks in enumerate(ordered_pages):
        page_paras: list[ExtractedParagraph] = []
        for rb in page_blocks:
            is_formula = _detect_formula(rb.text, rb.font_names)
            kind = _classify_preliminary_kind(rb.text, rb.avg_font_size, body_median, is_formula)

            if page_num_idx == 0 and not inferred_title and kind == "heading" and rb.norm_text != "abstract":
                inferred_title = rb.text

            if len(rb.text) < 20 and kind not in ("heading", "formula", "caption"):
                if page_paras and page_paras[-1].kind not in ("heading", "formula"):
                    prev = page_paras[-1]
                    merged_txt = (prev.text + " " + rb.text).strip()
                    merged_norm = normalize_text(merged_txt)
                    prev.text = merged_txt
                    prev.norm_text = merged_norm
                    prev.text_hash = text_sha256(merged_norm)
                    prev.bboxes.extend(rb.bboxes)
                    if is_formula:
                        prev.has_formula = 1
                    continue
                else:
                    kind = "other"

            ep = ExtractedParagraph(
                page=rb.page,
                ord=ord_counter,
                text=rb.text,
                norm_text=rb.norm_text,
                text_hash=text_sha256(rb.norm_text),
                bboxes=rb.bboxes,
                kind=kind,
                has_formula=1 if is_formula else 0,
                avg_font_size=rb.avg_font_size,
                y0=rb.y0,
            )
            page_paras.append(ep)
            ord_counter += 1

        paragraphs.extend(page_paras)

    # Re-index ord sequentially after any merges
    for idx, p in enumerate(paragraphs):
        p.ord = idx

    meta_title = (doc.metadata or {}).get("title", "") or ""
    meta_title = meta_title.strip()
    if meta_title and len(meta_title) >= 4:
        final_title = meta_title
    elif inferred_title:
        final_title = inferred_title
    elif paragraphs:
        final_title = paragraphs[0].text[:80]
    else:
        final_title = "Untitled Paper"

    # Suppress unused Counter lint if not needed
    _ = Counter
    return final_title, paragraphs
