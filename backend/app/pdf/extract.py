from __future__ import annotations

import json
import re
import statistics
from dataclasses import dataclass
from typing import Any

import fitz

from .normalize import fold_lines, normalize_text

_FORMULA_CHARS = set("∑∫√≈≠≤≥±×÷∂∇αβγδεζηθλμνξπρστφχψωΔΩ")
_CAPTION_RE = re.compile(r"^(figure|fig\.?|table)\s*[0-9]", re.IGNORECASE)


@dataclass
class RawBlock:
    page: int
    text: str
    norm_text: str
    bboxes: list[list[float]]
    font_size: float
    font_names: list[str]
    x0: float
    y0: float
    width: float


def _block_from_raw(page: fitz.Page, page_number: int, block: dict[str, Any]) -> RawBlock | None:
    lines = block.get("lines", [])
    values: list[str] = []
    bboxes: list[list[float]] = []
    sizes: list[float] = []
    names: list[str] = []
    for line in lines:
        spans = line.get("spans", [])
        line_text = "".join(span.get("text", "") for span in spans)
        if not line_text.strip():
            continue
        values.append(line_text)
        bboxes.append([round(v, 2) for v in line["bbox"]])
        sizes.extend(float(span.get("size", 0)) for span in spans if span.get("text", "").strip())
        names.extend(span.get("font", "") for span in spans if span.get("text", "").strip())
    text = fold_lines(values)
    if not text:
        return None
    return RawBlock(
        page=page_number,
        text=text,
        norm_text=normalize_text(text),
        bboxes=bboxes,
        font_size=statistics.median(sizes) if sizes else 0,
        font_names=names,
        x0=float(block["bbox"][0]),
        y0=float(block["bbox"][1]),
        width=float(block["bbox"][2] - block["bbox"][0]),
    )


def _is_repeated_margin(
    text: str,
    page_number: int,
    page_height: float,
    raw: list[RawBlock],
) -> bool:
    candidate = normalize_text(text)
    if not candidate:
        return False
    page_norm = str(page_number)
    if candidate == page_norm or re.fullmatch(r"(page\s*)?\d+", candidate):
        return True
    total_pages = len({item.page for item in raw})
    pages_with = 0
    for page in {item.page for item in raw}:
        if page == page_number:
            continue
        if any(
            normalize_text(item.text) == candidate
            and (
                item.bboxes[0][1] < page_height * 0.08
                or item.bboxes[0][3] > page_height * 0.92
            )
            for item in raw
            if item.page == page
        ):
            pages_with += 1
    return total_pages >= 3 and pages_with >= max(2, int(total_pages * 0.3))


def _kind_for(
    block: RawBlock,
    body_median: float,
    current_section: str,
) -> tuple[str, int]:
    formula_ratio = (
        sum(1 for char in block.text if char in _FORMULA_CHARS or char in "=+*^_")
        / max(1, len(block.text))
    )
    if (
        formula_ratio > 0.3
        or any(token in name for name in block.font_names for token in ("Math", "CM", "Symbol"))
        or (
            len(block.text) < 160
            and "=" in block.text
            and any(symbol in block.text for symbol in ("(", "∑", "∫", "√"))
        )
    ):
        return "formula", 1
    if _CAPTION_RE.match(block.text):
        return "caption", 0
    if block.font_size >= body_median * 1.15 and len(block.text) < 120:
        return "heading", 0
    if re.match(r"^(references|bibliography)$", current_section, re.IGNORECASE):
        return "reference", 0
    return "body", 0


def extract_blocks(doc: fitz.Document) -> list[RawBlock]:
    all_blocks: list[RawBlock] = []
    for number, page in enumerate(doc, start=1):
        raw = page.get_text("dict")
        for block in raw.get("blocks", []):
            if block.get("type") != 0:
                continue
            parsed = _block_from_raw(page, number, block)
            if parsed:
                all_blocks.append(parsed)

    result: list[RawBlock] = []
    for number, page in enumerate(doc, start=1):
        page_blocks = [block for block in all_blocks if block.page == number]
        page_height = page.rect.height
        filtered = [
            block
            for block in page_blocks
            if not _is_repeated_margin(block.text, number, page_height, all_blocks)
        ]
        if not filtered:
            continue
        wide = [block for block in filtered if block.width > page.rect.width * 0.7]
        if not wide:
            left = [block for block in filtered if block.x0 < page.rect.width * 0.45]
            right = [block for block in filtered if block.x0 >= page.rect.width * 0.45]
            if len(left) >= 2 and len(right) >= 2:
                filtered = sorted(left, key=lambda item: item.y0) + sorted(
                    right, key=lambda item: item.y0
                )
            else:
                filtered.sort(key=lambda item: (item.y0, item.x0))
        else:
            filtered.sort(key=lambda item: (item.y0, item.x0))
        result.extend(filtered)
    return result


def blocks_to_paragraphs(blocks: list[RawBlock]) -> list[dict[str, Any]]:
    if not blocks:
        return []
    body_sizes = [block.font_size for block in blocks if len(block.text) >= 20]
    body_median = statistics.median(body_sizes) if body_sizes else 10
    merged: list[RawBlock] = []
    for block in blocks:
        is_heading = block.font_size >= body_median * 1.15 and len(block.text) < 120
        if len(block.text) < 20 and not is_heading and merged and merged[-1].page == block.page:
            previous = merged[-1]
            previous.text = f"{previous.text} {block.text}".strip()
            previous.norm_text = normalize_text(previous.text)
            previous.bboxes.extend(block.bboxes)
        elif len(block.text) < 20 and not is_heading:
            block.text = f"{block.text} other"
            block.norm_text = normalize_text(block.text)
            merged.append(block)
        else:
            merged.append(block)

    current_section = ""
    paragraphs: list[dict[str, Any]] = []
    for ordinal, block in enumerate(merged):
        if block.font_size >= body_median * 1.15 and len(block.text) < 120:
            current_section = block.text
        kind, formula = _kind_for(block, body_median, current_section)
        paragraphs.append(
            {
                "ord": ordinal,
                "page": block.page,
                "text": block.text,
                "norm_text": block.norm_text,
                "bboxes": json.dumps(block.bboxes, ensure_ascii=False),
                "kind": kind,
                "has_formula": formula,
            }
        )
    return paragraphs


def document_title(doc: fitz.Document, fallback: str) -> str:
    title = (doc.metadata or {}).get("title", "").strip()
    if title:
        return title
    if doc.page_count:
        page = doc[0]
        candidates: list[tuple[float, str]] = []
        for block in page.get_text("dict").get("blocks", []):
            if block.get("type") != 0:
                continue
            x0, y0, x1, y1 = block["bbox"]
            width = x1 - x0
            height = y1 - y0
            if width < page.rect.width * 0.2 or height > width * 2:
                continue
            for line in block.get("lines", []):
                text = "".join(span.get("text", "") for span in line.get("spans", [])).strip()
                sizes = [float(span.get("size", 0)) for span in line.get("spans", [])]
                if text and 5 <= len(text) <= 180 and not text.lower().startswith("arxiv:"):
                    candidates.append((max(sizes, default=0), text))
        if candidates:
            inferred = max(candidates, key=lambda item: item[0])[1]
            if normalize_text(inferred) not in {"abstract", "introduction"}:
                return inferred
    return fallback
