"""FTS5 BM25 retriever with CJK query rewrite and passage budget enforcement (§6.2)."""

from __future__ import annotations

import re
import sqlite3
from collections.abc import Callable
from typing import Protocol

from app.models.base import ModelAdapter, Passage

CJK_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
STOPWORDS = {
    "the", "a", "an", "of", "in", "on", "at", "to", "for", "and", "or", "is", "are",
    "was", "were", "be", "been", "by", "with", "that", "this", "it", "as", "from",
    "how", "what", "why", "when", "where", "which", "who", "does", "do", "did", "can",
}

MAX_PASSAGES = 8
MAX_CHARS_PER_PASSAGE = 1500

_ZH_SCOPE = r"(?:(?:这|本|该|当前)(?:一?(?:篇(?:论文|文章)?|章|节|章节)|文|论文|文章|研究)?|论文|文章|全文|章节)"
_ZH_OVERVIEW = re.compile(
    rf"(?:(?:请|能否|可以)?(?:帮我|给我)?(?:简要|简单|大致|总体)?)"
    rf"(?:{_ZH_SCOPE}?(?:主要|大致|大概|在)?(?:讲|说|讨论|研究|介绍)(?:了|的|的是)?(?:什么|啥)(?:内容)?"
    rf"|{_ZH_SCOPE}?(?:的)?(?:主要内容|核心内容|主旨)是什么"
    rf"|(?:概括|总结|概述|介绍)(?:一下)?{_ZH_SCOPE}?(?:的)?(?:主要内容|核心内容|大意|要点)?)"
)
_EN_SCOPE = r"(?:(?:this|the|current|entire) (?:paper|article|study|chapter|section|text)|it)"
_EN_OVERVIEW = re.compile(
    rf"(?:please |(?:can|could|would) you )?(?:what (?:is {_EN_SCOPE} (?:mainly )?about"
    rf"|(?:does|did) {_EN_SCOPE} (?:mainly )?(?:cover|discuss|say|talk about)"
    rf"|is the (?:main idea|main point|gist) of {_EN_SCOPE})"
    rf"|(?:briefly )?(?:summari[sz]e|give (?:me )?(?:a (?:brief )?summary|an overview) of) {_EN_SCOPE}"
    rf"|(?:a (?:brief )?summary|an overview) of {_EN_SCOPE})"
)
_SECTION_PREFIX = re.compile(r"^(?:(\d+(?:\.\d+)*)[.、]?|[IVX]+\.)\s+", re.IGNORECASE)
_ABSTRACT = re.compile(r"^(?:abstract\b|摘要)(?:\s*[:：.—–-]\s*|$)", re.IGNORECASE)
_ABSTRACT_UNPUNCTUATED = re.compile(r"^(?:Abstract|ABSTRACT)\s+(?=[A-Z])")
_REFERENCES = re.compile(r"^(?:references|bibliography|works cited|参考文献)(?:\s*[:：])?$", re.I)
_METADATA_HEADING = re.compile(
    r"^(?:author contributions?(?: statement)?|author information|acknowledg(?:e)?ments?"
    r"|funding|publication information|conflicts? of interest|作者贡献|作者信息|致谢|通讯作者)(?:\s*[:：])?$",
    re.I,
)
_RESEARCH_SECTIONS = (
    ("introduction", re.compile(r"^(?:introduction|引言|绪论)$", re.I)),
    ("method", re.compile(
        r"^(?:materials and methods|method(?:s|ology)?|(?:model |system )?architecture"
        r"|(?:our |proposed )?approach|研究方法|方法|模型架构)$", re.I,
    )),
    ("results", re.compile(
        r"^(?:results?(?: and discussion)?|experiments?|experimental results|evaluation"
        r"|实验(?:结果)?|结果(?:与讨论)?)$", re.I,
    )),
    ("conclusion", re.compile(r"^(?:conclusions?(?: and future work)?|结论(?:与展望)?)$", re.I)),
)
_METADATA = re.compile(
    r"[\w.+-]+@[\w.-]+\.\w+"
    r"|^\s*[*∗†‡\d. ]*(?:(?:author |equal(?:ly)? )contributions?\b"
    r"|(?:all |these |the )?authors? (?:contributed equally|to whom correspondence)\b"
    r"|authors?\s*:|correspondence\b|acknowledg(?:e)?ments?\b|funding\b|conflicts? of interest\b"
    r"|(?:key ?words|index terms)\s*[:—–-]"
    r"|©|copyright\b|all rights reserved\b|provided proper attribution\b"
    r"|(?:this (?:article|work|paper) is )?(?:licensed|distributed) under\b"
    r"|(?:arxiv|doi)\s*:|(?:presented|published) (?:at|in)\b"
    r"|(?:\d+(?:st|nd|rd|th) )?(?:proceedings of|conference on|symposium on)\b"
    r"|作者贡献|同等贡献|通讯作者|版权所有|致谢)",
    re.IGNORECASE,
)
_PROSE_WORD = re.compile(r"[^\W\d_]+", re.UNICODE)
_SENTENCE_MARK = re.compile(r"[.!?](?:\s|$)|[。！？]")


class Retriever(Protocol):
    async def retrieve(
        self,
        conn: sqlite3.Connection,
        paper_id: str,
        question: str,
        scope_type: str,
        candidates: list[sqlite3.Row],
        adapter: ModelAdapter,
        *,
        before_rewrite: Callable[[], None] | None = None,
    ) -> list[Passage]: ...


def _to_passages(rows: list[sqlite3.Row]) -> list[Passage]:
    ordered = sorted(rows, key=lambda r: int(r["ord"]))
    return [
        Passage(
            paragraph_id=r["id"],
            page=int(r["page"]),
            text=str(r["text"])[:MAX_CHARS_PER_PASSAGE],
        )
        for r in ordered
    ]


def _extract_english_terms(text: str) -> list[str]:
    # Strip mock fault-injection markers before building BM25 query
    cleaned = re.sub(r"\[\[mock:[^\]]+\]\]", " ", text)
    raw_words = re.findall(r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*", cleaned.lower())
    terms = [w for w in raw_words if len(w) >= 2 and w not in STOPWORDS]
    return terms[:12]


def _is_overview(question: str) -> bool:
    question = re.sub(r"\[\[mock:[^\]]+\]\]", "", question).strip()
    question = question.rstrip(" ?？!！.。").lower()
    return bool(
        _ZH_OVERVIEW.fullmatch(re.sub(r"\s+", "", question))
        or _EN_OVERVIEW.fullmatch(" ".join(question.split()))
    )


def _representative_rows(candidates: list[sqlite3.Row]) -> list[sqlite3.Row]:
    """Find research prose using the order, kinds, and text already stored at import."""
    prose: list[sqlite3.Row] = []
    section_starts: list[sqlite3.Row] = []
    priorities: dict[str, sqlite3.Row] = {}
    chapter_id = None
    section = ""
    first_in_section = True
    in_references = False
    in_metadata = False

    for row in sorted(candidates, key=lambda row: row["ord"]):
        text = row["text"].strip()
        prefix = _SECTION_PREFIX.match(text)
        heading = text[prefix.end():] if prefix else text
        numbered_subheading = (
            row["kind"] == "heading" and prefix and "." in (prefix.group(1) or "")
        )
        if row["chapter_id"] != chapter_id:
            chapter_id = row["chapter_id"]
            first_in_section = True
            in_metadata = False
            if not numbered_subheading:
                section = ""
                in_references = False

        if _REFERENCES.fullmatch(heading):
            in_references = True
        if in_references or row["kind"] == "reference":
            continue

        abstract = _ABSTRACT.match(heading) or (
            _ABSTRACT_UNPUNCTUATED.match(heading)
            if (
                row["kind"] == "body"
                and not section
                and "abstract" not in priorities
                and not prose
                and int(row["page"]) <= 2
            )
            else None
        )
        role = next((name for name, pattern in _RESEARCH_SECTIONS if pattern.fullmatch(heading)), "")
        if abstract:
            section = "abstract"
            first_in_section = True
            in_metadata = False
        elif role or row["kind"] == "heading":
            section = role or (section if numbered_subheading else "")
            first_in_section = True
            in_metadata = False
        if _METADATA_HEADING.fullmatch(heading):
            in_metadata = True
        if in_metadata or row["kind"] != "body" or _METADATA.search(text):
            continue

        content = heading[abstract.end():] if abstract else text
        if not _SENTENCE_MARK.search(content) or (
            len(_PROSE_WORD.findall(content)) < 6 and len(CJK_RE.findall(content)) < 12
        ):
            continue

        prose.append(row)
        if first_in_section:
            section_starts.append(row)
            first_in_section = False
        if section:
            priorities.setdefault(section, row)

    # Cover identified research sections first, then spread the remaining slots
    # over other sections and over prose in long sections without subheadings.
    picked = {row["id"]: row for row in priorities.values()}
    for pool in (section_starts, prose):
        slots = MAX_PASSAGES - len(picked)
        if slots <= 0:
            break
        remaining = [row for row in pool if row["id"] not in picked]
        if len(remaining) > slots:
            remaining = [remaining[(2 * i + 1) * len(remaining) // (2 * slots)] for i in range(slots)]
        picked.update((row["id"], row) for row in remaining)
    return list(picked.values())


class Fts5Bm25Retriever:
    async def retrieve(
        self,
        conn: sqlite3.Connection,
        paper_id: str,
        question: str,
        scope_type: str,
        candidates: list[sqlite3.Row],
        adapter: ModelAdapter,
        *,
        before_rewrite: Callable[[], None] | None = None,
    ) -> list[Passage]:
        if not candidates:
            return []

        if scope_type != "selection" and _is_overview(question):
            return _to_passages(_representative_rows(candidates))

        if len(candidates) <= MAX_PASSAGES:
            return _to_passages(candidates)

        keywords: list[str] = []
        if CJK_RE.search(question):
            if before_rewrite:
                before_rewrite()
            rewritten = await adapter.rewrite_query(question)
            for kw in rewritten:
                keywords.extend(_extract_english_terms(kw))
            # Also include any English terms already embedded inside the Chinese question
            keywords.extend(_extract_english_terms(question))
        else:
            keywords = _extract_english_terms(question)

        # Deduplicate while preserving order
        dedup_kws: list[str] = []
        seen: set[str] = set()
        for k in keywords:
            if k not in seen:
                seen.add(k)
                dedup_kws.append(k)

        picked_rows: list[sqlite3.Row] = []
        if dedup_kws:
            fts_expr = " OR ".join(f'"{k}"' for k in dedup_kws[:10])
            cand_ids = [r["id"] for r in candidates]
            placeholders = ",".join("?" for _ in cand_ids)
            picked_rows = conn.execute(
                f"""
                SELECT p.*
                  FROM paragraphs_fts f
                  JOIN paragraphs p ON p.rowid = f.rowid
                 WHERE p.paper_id = ?
                   AND p.id IN ({placeholders})
                   AND paragraphs_fts MATCH ?
                 ORDER BY bm25(paragraphs_fts) ASC
                 LIMIT ?
                """,
                [paper_id, *cand_ids, fts_expr, MAX_PASSAGES],
            ).fetchall()

        if not picked_rows:
            picked_rows = (
                candidates[:MAX_PASSAGES]
                if scope_type == "selection"
                else _representative_rows(candidates)
            )

        return _to_passages(picked_rows)
