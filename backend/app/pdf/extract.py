"""PDF paragraph extraction pipeline with accurate layout segmentation & configurable reading order (§5.2)."""

from __future__ import annotations

import math
import re
import statistics
from dataclasses import dataclass, field
from typing import Callable, Literal

import pymupdf as fitz

from app.errors import AppError
from app.pdf.normalize import join_lines_display, normalize_text, text_sha256

ReadingOrder = Literal["auto", "top_to_bottom", "left_to_right"]

MATH_GREEK_CHARS = set(
    "∀∂∃∅∆∇∈∉∋∏∑−∗√∝∞∟∠∧∨∩∪∫≈≠≡≤≥⊂⊃⊆⊇⊕⊗⊥⋅"
    "αβγδεζηθικλμνξοπρςστυφχψω"
    "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ"
    "+-=×÷±<>~^|∑∏√∞"
)

MATH_FONT_TOKENS = ("math", "cmmi", "cmsy", "cmex", "symbol", "symb", "msam", "msbm", "eufrak")
BOLD_FONT_TOKENS = ("bold", "bx", "medi", "demi", "heavy", "black", "sembd", "semibold")
CAPTION_RE = re.compile(r"^(figure|fig\.|table)\b", re.IGNORECASE)
PAGE_NUM_RE = re.compile(r"^(?:page\s*)?(?:\d+|[ivxlcdm]+)(?:\s*(?:/|of)\s*\d+)?$", re.IGNORECASE)
BULLET_START_RE = re.compile(r"^(?:[•▪‣◦●○\-–—*]|\[\d+\]|\(\d+\)|\d+\.\s)")
FOOTNOTE_START_RE = re.compile(r"^(?:\d{1,2}|[*†‡])(?:\s|[A-Za-z]|https?://)")
TERMINAL_PUNCT_RE = re.compile(r"[.!?。！？:\"”’)\]]\s*(?:\d{1,2}|[*†‡§])?\s*$")
EXACT_SECTION_RE = re.compile(
    r"^(?:abstract|introduction|background|related\s+work|preliminaries|method(?:ology|s)?|"
    r"approach|architecture|model|experiments?|evaluation|results?|analysis|discussion|"
    r"limitations?|conclusions?|future\s+work|broader\s+impact|ethics?\s+statement|"
    r"acknowledg(?:e)?ments?|references|appendix)$",
    re.IGNORECASE,
)
NUMBERED_HEADING_RE = re.compile(
    r"^(?:[A-Z]\.\d+|\d+(?:\.\d+)*\.?|[IVX]+\.)\s+[A-Z][^\n]{1,75}$"
)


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
    math_font_chars: int = 0
    bold_chars: int = 0
    total_chars: int = 0
    first_line_x0: float = 0.0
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
    return (
        b.y1 <= top_limit
        or center_y <= top_limit
        or b.y0 >= bottom_limit
        or center_y >= bottom_limit
    )


def _is_vertical_sidebar_watermark(b: RawBlock) -> bool:
    """Filter rotated vertical margin stamps (e.g. arXiv:2205.14135v2 along left edge)."""
    w = max(1.0, b.x1 - b.x0)
    h = max(1.0, b.y1 - b.y0)
    in_side_margin = b.x1 <= b.page_w * 0.09 or b.x0 >= b.page_w * 0.91
    return in_side_margin and h > w * 2.5


def _merge_overlapping_line_bboxes(bboxes: list[list[float]]) -> list[list[float]]:
    """Merge inline superscript/subscript/fragment boxes sitting on the same visual text line."""
    if not bboxes:
        return []
    ordered = sorted(bboxes, key=lambda b: (round(b[1], 1), round(b[0], 1)))
    merged: list[list[float]] = [list(ordered[0])]
    for bb in ordered[1:]:
        prev = merged[-1]
        # Vertical overlap check: if boxes share >= 40% of the shorter height, they are on the same visual line
        v_overlap = min(prev[3], bb[3]) - max(prev[1], bb[1])
        min_h = max(1.0, min(prev[3] - prev[1], bb[3] - bb[1]))
        if v_overlap >= 0.35 * min_h or abs(prev[1] - bb[1]) <= 3.0:
            prev[0] = round(min(prev[0], bb[0]), 2)
            prev[1] = round(min(prev[1], bb[1]), 2)
            prev[2] = round(max(prev[2], bb[2]), 2)
            prev[3] = round(max(prev[3], bb[3]), 2)
        else:
            merged.append(list(bb))
    return merged


def _find_vertical_gutter(seg: list[RawBlock], page_w: float) -> float | None:
    """Find a true whitespace gutter near page center that no block in `seg` crosses."""
    if len(seg) < 2:
        return None
    # Search candidate split x positions around [0.40*W, 0.60*W]
    best_gutter: float | None = None
    best_score = -1.0
    step = max(2.0, page_w / 120.0)
    x = page_w * 0.40
    while x <= page_w * 0.60:
        crosses = False
        left: list[RawBlock] = []
        right: list[RawBlock] = []
        for b in seg:
            if b.x0 < x - 3.0 and b.x1 > x + 3.0:
                crosses = True
                break
            if b.x1 <= x + 3.0:
                left.append(b)
            else:
                right.append(b)
        if not crosses and left and right:
            left_max_x = max(b.x1 for b in left)
            right_min_x = min(b.x0 for b in right)
            gutter_width = right_min_x - left_max_x
            # Check vertical overlap between left and right columns so vertically stacked single-column items don't false-trigger
            l_y0, l_y1 = min(b.y0 for b in left), max(b.y1 for b in left)
            r_y0, r_y1 = min(b.y0 for b in right), max(b.y1 for b in right)
            v_overlap = min(l_y1, r_y1) - max(l_y0, r_y0)
            if gutter_width >= 6.0 and v_overlap > 0:
                score = gutter_width - abs(x - page_w * 0.5) * 0.15
                if score > best_score:
                    best_score = score
                    best_gutter = (left_max_x + right_min_x) / 2.0
        x += step
    return best_gutter


def _order_top_to_bottom(blocks: list[RawBlock]) -> list[RawBlock]:
    """Strictly top-to-bottom, then left-to-right within the same visual row band."""
    if not blocks:
        return []
    by_y = sorted(blocks, key=lambda b: (b.y0, b.x0))
    rows: list[list[RawBlock]] = []
    for b in by_y:
        placed = False
        if rows:
            cur_row = rows[-1]
            row_y0 = min(x.y0 for x in cur_row)
            row_y1 = max(x.y1 for x in cur_row)
            # Same visual horizontal band if vertical centers are close and overlap significantly
            v_ov = min(row_y1, b.y1) - max(row_y0, b.y0)
            min_h = max(1.0, min(row_y1 - row_y0, b.y1 - b.y0))
            if abs(b.y0 - row_y0) <= 6.0 and v_ov >= 0.45 * min_h:
                cur_row.append(b)
                placed = True
        if not placed:
            rows.append([b])
    out: list[RawBlock] = []
    for r in rows:
        r.sort(key=lambda b: (round(b.x0, 1), round(b.y0, 1)))
        out.extend(r)
    return out


def _order_left_to_right(blocks: list[RawBlock]) -> list[RawBlock]:
    """Column-first left-to-right order (split full-width bands, then left column before right column)."""
    if not blocks:
        return []
    page_w = blocks[0].page_w
    sorted_by_y = sorted(blocks, key=lambda b: (round(b.y0, 1), round(b.x0, 1)))
    ordered: list[RawBlock] = []
    segment: list[RawBlock] = []

    def flush_ltr(seg: list[RawBlock]) -> None:
        if not seg:
            return
        gutter = _find_vertical_gutter(seg, page_w)
        split_x = gutter if gutter is not None else page_w * 0.5
        left = [b for b in seg if (b.x0 + b.x1) / 2.0 <= split_x]
        right = [b for b in seg if (b.x0 + b.x1) / 2.0 > split_x]
        if left and right:
            left.sort(key=lambda b: (round(b.y0, 1), round(b.x0, 1)))
            right.sort(key=lambda b: (round(b.y0, 1), round(b.x0, 1)))
            ordered.extend(left)
            ordered.extend(right)
        else:
            seg.sort(key=lambda b: (round(b.x0, 1), round(b.y0, 1)))
            ordered.extend(seg)

    for b in sorted_by_y:
        is_full_width = (b.x1 - b.x0) > page_w * 0.65
        if is_full_width:
            flush_ltr(segment)
            segment = []
            ordered.append(b)
        else:
            segment.append(b)
    flush_ltr(segment)
    return ordered


def _order_page_blocks(blocks: list[RawBlock], reading_order: ReadingOrder = "auto") -> list[RawBlock]:
    """Order blocks on a page using auto gutter-verified 2-column detection, top_to_bottom, or left_to_right."""
    if not blocks:
        return []
    if reading_order == "top_to_bottom":
        return _order_top_to_bottom(blocks)
    if reading_order == "left_to_right":
        return _order_left_to_right(blocks)

    page_w = blocks[0].page_w
    center_x = page_w * 0.5
    sorted_by_y = sorted(blocks, key=lambda b: (round(b.y0, 1), round(b.x0, 1)))

    ordered: list[RawBlock] = []
    segment: list[RawBlock] = []

    def flush_segment(seg: list[RawBlock]) -> None:
        if not seg:
            return
        gutter = _find_vertical_gutter(seg, page_w)
        if gutter is not None:
            left = [b for b in seg if b.x1 <= gutter + 3.0]
            right = [b for b in seg if b.x1 > gutter + 3.0]
            if left and right:
                left.sort(key=lambda b: (round(b.y0, 1), round(b.x0, 1)))
                right.sort(key=lambda b: (round(b.y0, 1), round(b.x0, 1)))
                ordered.extend(left)
                ordered.extend(right)
                return
        ordered.extend(_order_top_to_bottom(seg))

    for b in sorted_by_y:
        width = b.x1 - b.x0
        # Full-width OR centered block spanning across the page vertical center flushes any pending 2-col segment!
        crosses_center = b.x0 < center_x - 14.0 and b.x1 > center_x + 14.0
        if width > page_w * 0.65 or crosses_center:
            flush_segment(segment)
            segment = []
            ordered.append(b)
        else:
            segment.append(b)
    flush_segment(segment)
    return ordered


def _detect_formula(
    text: str, font_names: set[str], math_font_chars: int = 0, total_chars: int = 0
) -> bool:
    non_space = [c for c in text if not c.isspace()]
    if not non_space:
        return False
    math_cnt = sum(1 for c in non_space if c in MATH_GREEK_CHARS)
    math_char_ratio = math_cnt / len(non_space)
    if math_char_ratio > 0.30:
        return True
    if total_chars > 0:
        math_font_ratio = math_font_chars / total_chars
        if math_font_ratio > 0.25:
            return True
        if len(non_space) < 160 and math_font_ratio > 0.12 and ("=" in text or math_char_ratio > 0.10):
            return True
    elif font_names:
        font_joined = " ".join(font_names).lower()
        if any(tok in font_joined for tok in MATH_FONT_TOKENS) and len(non_space) < 120:
            return True
    return False


def _is_bold_block(rb: RawBlock) -> bool:
    if rb.total_chars <= 0:
        return False
    return (rb.bold_chars / rb.total_chars) >= 0.70


def _is_heading_block(rb: RawBlock, body_median: float) -> bool:
    txt = rb.text.strip()
    if not txt or len(txt) >= 120:
        return False
    if CAPTION_RE.match(txt):
        return False
    # Never treat lowercase continuations, emails, or author footnote symbols as headings
    if txt[0].islower() or "@" in txt:
        return False
    if body_median > 0 and rb.avg_font_size >= body_median * 1.15:
        if not TERMINAL_PUNCT_RE.search(txt):
            return True
    if len(rb.lines) <= 2 and len(txt) < 90:
        if EXACT_SECTION_RE.match(txt):
            return True
        if not TERMINAL_PUNCT_RE.search(txt) and not any(sym in txt for sym in ("∗", "†", "‡")):
            if _is_bold_block(rb) and (
                NUMBERED_HEADING_RE.match(txt) or (body_median > 0 and rb.avg_font_size >= body_median * 1.05)
            ):
                return True
            if NUMBERED_HEADING_RE.match(txt) and len(txt) < 70 and not txt.endswith(","):
                return True
    return False


def _classify_preliminary_kind(
    rb: RawBlock,
    body_median_size: float,
    is_formula: bool,
) -> str:
    if CAPTION_RE.match(rb.text):
        return "caption"
    if is_formula:
        return "formula"
    if _is_heading_block(rb, body_median_size):
        return "heading"
    return "body"


def _merge_shattered_blocks(
    page_blocks: list[RawBlock], body_median: float
) -> list[RawBlock]:
    """Merge consecutive blocks that belong to the same visual paragraph (split by inline math/font changes)."""
    if len(page_blocks) <= 1:
        return page_blocks

    est_line_h = max(10.0, body_median * 1.3)
    merged: list[RawBlock] = [page_blocks[0]]

    for curr in page_blocks[1:]:
        prev = merged[-1]

        # Same visual line (inline font/math split on one line) can still merge even if prev is bold
        same_visual_line = abs(curr.y0 - prev.y0) <= 3.0
        gap_y = curr.y0 - prev.y1
        prev_is_h = _is_heading_block(prev, body_median)
        curr_is_h = _is_heading_block(curr, body_median)

        # Merge multi-line titles / headings (e.g. 2-line centered paper titles) that share font & style
        if prev_is_h and curr_is_h and not same_visual_line:
            same_heading_font = (
                abs(prev.avg_font_size - curr.avg_font_size) <= 1.2
                and _is_bold_block(prev) == _is_bold_block(curr)
            )
            tight_heading_gap = (
                -max(6.0, prev.avg_font_size * 0.40)
                <= gap_y
                <= max(8.0, prev.avg_font_size * 0.65)
            )
            prev_center = (prev.x0 + prev.x1) / 2.0
            curr_center = (curr.x0 + curr.x1) / 2.0
            aligned_heading = (
                abs(prev_center - curr_center) <= 28.0
                or abs(prev.x0 - curr.x0) <= 24.0
                or (min(prev.x1, curr.x1) - max(prev.x0, curr.x0)) > 0
            )
            curr_starts_new_section = bool(
                NUMBERED_HEADING_RE.match(curr.text.strip())
                or EXACT_SECTION_RE.match(curr.text.strip())
            )
            if (
                same_heading_font
                and tight_heading_gap
                and aligned_heading
                and not TERMINAL_PUNCT_RE.search(prev.text)
                and not curr_starts_new_section
                and (len(prev.text) + len(curr.text) + 1) < 180
            ):
                combined_lines = prev.lines + curr.lines
                disp = join_lines_display(combined_lines)
                norm = normalize_text(disp)
                prev.lines = combined_lines
                prev.bboxes = _merge_overlapping_line_bboxes(prev.bboxes + curr.bboxes)
                prev.x0 = min(prev.x0, curr.x0)
                prev.y0 = min(prev.y0, curr.y0)
                prev.x1 = max(prev.x1, curr.x1)
                prev.y1 = max(prev.y1, curr.y1)
                prev.font_names |= curr.font_names
                prev.math_font_chars += curr.math_font_chars
                prev.bold_chars += curr.bold_chars
                prev.total_chars += curr.total_chars
                prev.text = disp
                prev.norm_text = norm
                continue
            merged.append(curr)
            continue

        # Never merge standalone headings, captions, or new list items across lines
        if not same_visual_line:
            if prev_is_h or curr_is_h:
                merged.append(curr)
                continue
            if _is_bold_block(prev) and not _is_bold_block(curr) and len(prev.text) < 100 and len(prev.lines) <= 2:
                merged.append(curr)
                continue
        if CAPTION_RE.match(curr.text) or BULLET_START_RE.match(curr.text):
            merged.append(curr)
            continue
        # Never glue a smaller-font footnote block onto a body paragraph
        if (
            curr.avg_font_size < prev.avg_font_size - 0.8
            and FOOTNOTE_START_RE.match(curr.text.strip())
        ):
            merged.append(curr)
            continue
        if CAPTION_RE.match(prev.text) and gap_y > max(4.0, est_line_h * 0.45):
            merged.append(curr)
            continue

        # Must share compatible horizontal column extent
        h_overlap = min(prev.x1, curr.x1) - max(prev.x0, curr.x0)
        min_w = max(1.0, min(prev.x1 - prev.x0, curr.x1 - curr.x0))
        same_col = (
            same_visual_line
            and abs(curr.x0 - prev.x1) <= 28.0
        ) or (
            h_overlap >= 0.40 * min_w
            and (abs(prev.x0 - curr.x0) <= 32.0 or abs(prev.x1 - curr.x1) <= 32.0)
        )
        if not same_col:
            # Handle same-page cross-column paragraph continuation (bottom of left col -> top of right col)
            is_cross_col_jump = curr.x0 >= prev.x1 - 4.0 and curr.y0 < prev.y0
            if is_cross_col_jump and not CAPTION_RE.match(prev.text):
                prev_ends_hyphen = prev.text.rstrip().endswith("-")
                prev_ended = bool(TERMINAL_PUNCT_RE.search(prev.text))
                curr_cont_char = bool(curr.text) and (
                    curr.text[0].islower() or curr.text[0] in ",;)]"
                )
                same_body_font = abs(prev.avg_font_size - curr.avg_font_size) <= max(
                    1.5, body_median * 0.15
                )
                not_footnote = prev.avg_font_size >= body_median * 0.90 and curr.avg_font_size >= body_median * 0.90
                if (
                    same_body_font
                    and not_footnote
                    and (prev_ends_hyphen or (not prev_ended and curr_cont_char))
                ):
                    combined_lines = prev.lines + curr.lines
                    disp = join_lines_display(combined_lines)
                    norm = normalize_text(disp)
                    prev.lines = combined_lines
                    prev.bboxes = prev.bboxes + curr.bboxes
                    prev.x0 = min(prev.x0, curr.x0)
                    prev.y0 = min(prev.y0, curr.y0)
                    prev.x1 = max(prev.x1, curr.x1)
                    prev.y1 = max(prev.y1, curr.y1)
                    prev.font_names |= curr.font_names
                    prev.math_font_chars += curr.math_font_chars
                    prev.bold_chars += curr.bold_chars
                    prev.total_chars += curr.total_chars
                    prev.text = disp
                    prev.norm_text = norm
                    continue
            merged.append(curr)
            continue

        # Do not merge if curr is far above prev (different column!) or far below prev (new section/paragraph)
        if gap_y < -est_line_h * 1.5 or gap_y > est_line_h * 0.95:
            merged.append(curr)
            continue

        # Respect explicit first-line paragraph indent when prev ended with terminal punctuation
        prev_ended = bool(TERMINAL_PUNCT_RE.search(prev.text))
        curr_indented = (curr.first_line_x0 - prev.x0) >= 8.0
        if prev_ended and curr_indented and gap_y >= 1.0:
            merged.append(curr)
            continue

        # Merge when vertically overlapping/tight (inline math split) OR mid-sentence continuation
        is_tight_or_overlap = gap_y <= max(3.5, est_line_h * 0.30)
        starts_lower_cont = bool(curr.text) and (curr.text[0].islower() or curr.text[0] in ",;)]")
        is_mid_sentence = (not prev_ended) and (gap_y <= est_line_h * 0.80)
        if same_visual_line or is_tight_or_overlap or is_mid_sentence or (starts_lower_cont and gap_y <= est_line_h * 0.65):
            # Keep strict font-size compatibility (don't glue 8pt footnotes onto 10pt body text!)
            if abs(prev.avg_font_size - curr.avg_font_size) <= max(1.1, body_median * 0.12):
                combined_lines = prev.lines + curr.lines
                disp = join_lines_display(combined_lines)
                norm = normalize_text(disp)
                prev.lines = combined_lines
                prev.bboxes = _merge_overlapping_line_bboxes(prev.bboxes + curr.bboxes)
                prev.x0 = min(prev.x0, curr.x0)
                prev.y0 = min(prev.y0, curr.y0)
                prev.x1 = max(prev.x1, curr.x1)
                prev.y1 = max(prev.y1, curr.y1)
                prev.font_names |= curr.font_names
                prev.math_font_chars += curr.math_font_chars
                prev.bold_chars += curr.bold_chars
                prev.total_chars += curr.total_chars
                prev.text = disp
                prev.norm_text = norm
                continue

        merged.append(curr)
    return merged


def _merge_cross_page_paragraphs(
    per_page_paras: list[list[ExtractedParagraph]], body_median: float
) -> list[ExtractedParagraph]:
    """Merge paragraphs split mid-sentence across adjacent page breaks (tagging continuation bboxes with page)."""
    for p_idx in range(len(per_page_paras) - 1):
        curr_page_list = per_page_paras[p_idx]
        next_page_list = per_page_paras[p_idx + 1]
        if not curr_page_list or not next_page_list:
            continue

        # Find the last normal-body paragraph on page P (skip trailing footnotes/captions/other)
        prev_para: ExtractedParagraph | None = None
        for cand in reversed(curr_page_list):
            if cand.kind == "heading":
                break
            if cand.kind == "body" and cand.avg_font_size >= body_median * 0.90:
                prev_para = cand
                break
        if prev_para is None or len(prev_para.text) < 40:
            continue

        prev_ends_hyphen = prev_para.text.rstrip().endswith("-")
        prev_incomplete = not bool(TERMINAL_PUNCT_RE.search(prev_para.text))
        if not (prev_ends_hyphen or prev_incomplete):
            continue

        # Find the first normal-body paragraph on page P+1 (skip leading figures/captions/other)
        next_idx: int | None = None
        for idx, cand in enumerate(next_page_list):
            if cand.kind == "heading":
                break
            if cand.kind == "body" and cand.avg_font_size >= body_median * 0.90:
                next_idx = idx
                break
        if next_idx is None:
            continue

        next_para = next_page_list[next_idx]
        if BULLET_START_RE.match(next_para.text):
            continue
        if abs(prev_para.avg_font_size - next_para.avg_font_size) > max(1.5, body_median * 0.15):
            continue

        next_cont_char = bool(next_para.text) and (
            next_para.text[0].islower() or next_para.text[0] in ",;)]"
        )
        # Require lowercase/continuation start so hyphenated footnotes never merge into uppercase next-page headings
        if not next_cont_char:
            continue

        merged_txt = join_lines_display([prev_para.text, next_para.text])
        merged_norm = normalize_text(merged_txt)
        prev_para.text = merged_txt
        prev_para.norm_text = merged_norm
        prev_para.text_hash = text_sha256(merged_norm)
        # Preserve explicit page number as 5th element on continuation bboxes from next page
        tagged_next_bboxes = [
            [b[0], b[1], b[2], b[3], next_para.page] if len(b) == 4 else list(b)
            for b in next_para.bboxes
        ]
        prev_para.bboxes = prev_para.bboxes + tagged_next_bboxes
        if next_para.has_formula:
            prev_para.has_formula = 1
        next_page_list.pop(next_idx)

    return [p for page_list in per_page_paras for p in page_list]


def extract_paragraphs(
    doc: fitz.Document,
    on_page_progress: Callable[[int, int], None] | None = None,
    check_cancelled: Callable[[], bool] | None = None,
    reading_order: ReadingOrder = "auto",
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
            math_font_chars = 0
            bold_chars = 0
            font_names: set[str] = set()
            first_line_x0: float | None = None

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
                    flags = int(sp.get("flags", 0) or 0)
                    w = len(sp_txt.strip()) or 1
                    is_bold_span = bool(flags & 16)
                    if fname:
                        font_names.add(fname)
                        fname_l = fname.lower()
                        if any(tok in fname_l for tok in MATH_FONT_TOKENS):
                            math_font_chars += w
                        if any(tok in fname_l for tok in BOLD_FONT_TOKENS):
                            is_bold_span = True
                    if is_bold_span:
                        bold_chars += w
                    weighted_size_sum += fsize * w
                    char_weight_total += w
                ln_str = "".join(ln_str_parts)
                if ln_str.strip():
                    lines_txt.append(ln_str)
                    lb = ln.get("bbox", blk.get("bbox", [0, 0, 0, 0]))
                    line_bb = [round(float(v), 2) for v in lb]
                    if first_line_x0 is None:
                        first_line_x0 = line_bb[0]
                    bboxes.append(line_bb)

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
                bboxes=_merge_overlapping_line_bboxes(bboxes),
                avg_font_size=avg_fsize,
                font_names=font_names,
                math_font_chars=math_font_chars,
                bold_chars=bold_chars,
                total_chars=char_weight_total,
                first_line_x0=first_line_x0 if first_line_x0 is not None else float(bb[0]),
                text=disp_text,
                norm_text=norm,
            )
            if _is_vertical_sidebar_watermark(rb):
                continue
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

    # Filter headers/footers and order blocks per page using chosen reading_order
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
                font_size_samples.extend(
                    [round(rb.avg_font_size, 2)] * min(10, len(rb.text) // 30 + 1)
                )
        ordered_pages.append(_order_page_blocks(kept, reading_order=reading_order))

    if not font_size_samples:
        all_sizes = [round(rb.avg_font_size, 2) for pbs in ordered_pages for rb in pbs]
        body_median = statistics.median(all_sizes) if all_sizes else 10.0
    else:
        body_median = statistics.median(font_size_samples)

    # Re-merge shattered paragraph blocks (e.g. inline math/font switches) before final classification
    merged_pages = [_merge_shattered_blocks(pbs, body_median) for pbs in ordered_pages]

    per_page_paras: list[list[ExtractedParagraph]] = []
    ord_counter = 0
    inferred_title = ""
    inferred_title_font = 0.0

    for page_num_idx, page_blocks in enumerate(merged_pages):
        page_paras: list[ExtractedParagraph] = []
        for rb in page_blocks:
            is_formula = _detect_formula(
                rb.text, rb.font_names, rb.math_font_chars, rb.total_chars
            )
            kind = _classify_preliminary_kind(rb, body_median, is_formula)

            if (
                page_num_idx == 0
                and kind == "heading"
                and rb.norm_text != "abstract"
                and not NUMBERED_HEADING_RE.match(rb.text.strip())
                and rb.avg_font_size > inferred_title_font + 0.5
            ):
                inferred_title = rb.text
                inferred_title_font = rb.avg_font_size

            # Only merge short fragments (< 20 chars) if physically adjacent to previous paragraph!
            if len(rb.text) < 20 and kind not in ("heading", "formula", "caption"):
                can_merge = False
                if page_paras and page_paras[-1].kind not in ("heading", "formula"):
                    prev = page_paras[-1]
                    prev_max_y = max((b[3] for b in prev.bboxes), default=prev.y0)
                    prev_min_x = min((b[0] for b in prev.bboxes), default=0.0)
                    prev_max_x = max((b[2] for b in prev.bboxes), default=rb.page_w)
                    v_close = -12.0 <= (rb.y0 - prev_max_y) <= 22.0
                    h_close = rb.x0 <= prev_max_x + 24.0 and rb.x1 >= prev_min_x - 24.0
                    can_merge = v_close and h_close
                if can_merge:
                    prev = page_paras[-1]
                    merged_txt = (prev.text + " " + rb.text).strip()
                    merged_norm = normalize_text(merged_txt)
                    prev.text = merged_txt
                    prev.norm_text = merged_norm
                    prev.text_hash = text_sha256(merged_norm)
                    prev.bboxes = _merge_overlapping_line_bboxes(prev.bboxes + rb.bboxes)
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

        per_page_paras.append(page_paras)

    paragraphs = _merge_cross_page_paragraphs(per_page_paras, body_median)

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

    return final_title, paragraphs
