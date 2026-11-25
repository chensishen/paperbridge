"""Three-tier chapter segmentation and paragraph assignment (§5.4)."""

from __future__ import annotations

import re
from dataclasses import dataclass

import pymupdf as fitz

from app.db import new_id
from app.errors import AppError
from app.pdf.extract import ExtractedParagraph

REF_TITLE_RE = re.compile(r"^(?:\d+(?:\.\d+)*\.?\s+)?(?:references|bibliography)$", re.IGNORECASE)
NUM_PREFIX_RE = re.compile(r"^(\d+(?:\.\d+)*)(?:\.|\s)\s*\S+")
SPECIAL_L1_RE = re.compile(
    r"^(?:abstract|introduction|conclusion|conclusions|acknowledgments|acknowledgements|references|bibliography|appendix)\b",
    re.IGNORECASE,
)


@dataclass
class ChapterRecord:
    id: str
    parent_id: str | None
    title: str
    level: int
    ord: int
    page_start: int
    page_end: int
    source: str  # 'outline' | 'heuristic' | 'pagerange'
    anchor_para_ord: int | None = None


def _assign_hierarchy_parents(raw_chapters: list[ChapterRecord]) -> None:
    stack: list[ChapterRecord] = []
    for ch in raw_chapters:
        while stack and stack[-1].level >= ch.level:
            stack.pop()
        ch.parent_id = stack[-1].id if stack else None
        stack.append(ch)


def _compute_page_ends(chapters: list[ChapterRecord], page_count: int) -> None:
    n = len(chapters)
    for i, ch in enumerate(chapters):
        end_page = page_count
        for j in range(i + 1, n):
            if chapters[j].level <= ch.level:
                # Next sibling/ancestor starts at chapters[j].page_start
                end_page = max(ch.page_start, chapters[j].page_start - 1)
                break
        ch.page_end = min(page_count, max(ch.page_start, end_page))


def _infer_heading_level(title: str, font_size: float, distinct_sizes: list[float]) -> int:
    m = NUM_PREFIX_RE.match(title.strip())
    if m:
        dots = m.group(1).count(".")
        return min(3, dots + 1)
    if SPECIAL_L1_RE.match(title.strip()):
        return 1
    for rank, sz in enumerate(distinct_sizes):
        if abs(font_size - sz) <= 0.4:
            return min(3, rank + 1)
    return 1


def build_chapters_and_assign(
    doc: fitz.Document,
    paragraphs: list[ExtractedParagraph],
    paper_title: str,
) -> list[ChapterRecord]:
    """Detect chapters via outline -> heuristic -> pagerange (§5.4) and bind paragraphs."""
    page_count = doc.page_count
    toc = doc.get_toc(simple=True) or []
    valid_toc = [
        (max(1, int(lvl)), str(title).strip(), int(pg))
        for lvl, title, pg in toc
        if str(title).strip() and 1 <= int(pg) <= page_count
    ]

    chapters: list[ChapterRecord] = []
    source: str

    if len(valid_toc) >= 3:
        source = "outline"
        # Normalize base level so top-level starts at 1
        min_lvl = min(lvl for lvl, _, _ in valid_toc)
        for idx, (lvl, title, pg) in enumerate(valid_toc):
            # Try matching corresponding heading paragraph on that page for exact intra-page ordering
            matched_ord: int | None = None
            t_low = title.lower()
            for p in paragraphs:
                if p.page == pg and p.kind == "heading":
                    p_low = p.text.lower()
                    if p_low == t_low or t_low in p_low or p_low in t_low:
                        matched_ord = p.ord
                        break
            chapters.append(
                ChapterRecord(
                    id=new_id(),
                    parent_id=None,
                    title=title,
                    level=max(1, lvl - min_lvl + 1),
                    ord=idx,
                    page_start=pg,
                    page_end=pg,
                    source=source,
                    anchor_para_ord=matched_ord,
                )
            )
    else:
        # Try font-size + numeric prefix heuristic on heading paragraphs
        heading_paras: list[ExtractedParagraph] = []
        for p in paragraphs:
            if p.kind != "heading":
                continue
            # Skip paper main title on page 1 if followed by Abstract or numbered sections
            if p.page == 1 and p.text.strip() == paper_title.strip() and not SPECIAL_L1_RE.match(p.text.strip()) and not NUM_PREFIX_RE.match(p.text.strip()):
                continue
            heading_paras.append(p)

        if len(heading_paras) >= 3:
            source = "heuristic"
            distinct_sizes = sorted({round(p.avg_font_size, 1) for p in heading_paras}, reverse=True)
            for idx, hp in enumerate(heading_paras):
                lvl = _infer_heading_level(hp.text, round(hp.avg_font_size, 1), distinct_sizes)
                chapters.append(
                    ChapterRecord(
                        id=new_id(),
                        parent_id=None,
                        title=hp.text.strip(),
                        level=lvl,
                        ord=idx,
                        page_start=hp.page,
                        page_end=hp.page,
                        source=source,
                        anchor_para_ord=hp.ord,
                    )
                )
        else:
            source = "pagerange"
            idx = 0
            for start_p in range(1, page_count + 1, 5):
                end_p = min(page_count, start_p + 4)
                chapters.append(
                    ChapterRecord(
                        id=new_id(),
                        parent_id=None,
                        title=f"第 {start_p}–{end_p} 页",
                        level=1,
                        ord=idx,
                        page_start=start_p,
                        page_end=end_p,
                        source=source,
                        anchor_para_ord=None,
                    )
                )
                idx += 1

    # Check if there are paragraphs before the first chapter (§5.4: 自动创建“前言”章节)
    if paragraphs and chapters:
        first_ch = chapters[0]
        first_ch_ord = first_ch.anchor_para_ord
        has_preface = False
        for p in paragraphs:
            if p.page < first_ch.page_start:
                has_preface = True
                break
            if p.page == first_ch.page_start and first_ch_ord is not None and p.ord < first_ch_ord:
                # Only create preface if there are non-title body paragraphs before first chapter
                if p.kind in ("body", "caption", "formula"):
                    has_preface = True
                    break
        if has_preface:
            preface = ChapterRecord(
                id=new_id(),
                parent_id=None,
                title="前言",
                level=1,
                ord=0,
                page_start=1,
                page_end=max(1, first_ch.page_start),
                source=source,
                anchor_para_ord=0,
            )
            chapters.insert(0, preface)
            for idx, ch in enumerate(chapters):
                ch.ord = idx

    _assign_hierarchy_parents(chapters)
    if source != "pagerange":
        _compute_page_ends(chapters, page_count)

    # Assign each paragraph to the closest preceding chapter
    for p in paragraphs:
        chosen = chapters[0]
        for ch in chapters:
            if ch.page_start < p.page:
                chosen = ch
            elif ch.page_start == p.page:
                if ch.anchor_para_ord is None or ch.anchor_para_ord <= p.ord:
                    chosen = ch
            else:
                break
        p.chapter_id = chosen.id
        if p.page > chosen.page_end:
            chosen.page_end = p.page

    # Ensure parent chapters encompass child chapter page_end
    by_id = {ch.id: ch for ch in chapters}
    for ch in reversed(chapters):
        if ch.parent_id and ch.parent_id in by_id:
            parent = by_id[ch.parent_id]
            if ch.page_end > parent.page_end:
                parent.page_end = ch.page_end

    # Classify paragraphs inside References / Bibliography chapters as kind='reference' (§5.2 rule 6 & §12.1)
    ref_chapter_ids: set[str] = set()
    for ch in chapters:
        if REF_TITLE_RE.match(ch.title.strip()):
            ref_chapter_ids.add(ch.id)
        elif ch.parent_id in ref_chapter_ids:
            ref_chapter_ids.add(ch.id)

    for p in paragraphs:
        if p.chapter_id in ref_chapter_ids:
            p.kind = "reference"

    # Check 7 (§5.1): 0 extracted body/content paragraphs -> NO_TEXT_EXTRACTED
    content_paras = [p for p in paragraphs if p.kind in ("body", "caption", "formula", "reference", "heading")]
    body_like_paras = [p for p in paragraphs if p.kind in ("body", "caption", "formula", "reference")]
    if not content_paras or not body_like_paras:
        raise AppError(
            "NO_TEXT_EXTRACTED",
            "未能从 PDF 中提取到可用的正文段落，请确认文档包含正文文本而非纯矢量图形。",
            status_code=422,
        )

    return chapters
