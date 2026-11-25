"""FTS5 BM25 retriever with CJK query rewrite and passage budget enforcement (§6.2)."""

from __future__ import annotations

import re
import sqlite3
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


class Retriever(Protocol):
    async def retrieve(
        self,
        conn: sqlite3.Connection,
        paper_id: str,
        question: str,
        scope_type: str,
        candidates: list[sqlite3.Row],
        adapter: ModelAdapter,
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


class Fts5Bm25Retriever:
    async def retrieve(
        self,
        conn: sqlite3.Connection,
        paper_id: str,
        question: str,
        scope_type: str,
        candidates: list[sqlite3.Row],
        adapter: ModelAdapter,
    ) -> list[Passage]:
        if not candidates:
            return []

        # Short-circuit when candidates <= 8 (§6.2)
        if len(candidates) <= MAX_PASSAGES:
            return _to_passages(candidates)

        keywords: list[str] = []
        if CJK_RE.search(question):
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
            # Fallback (§6.2): paper prefers body paragraphs first, selection/chapter take first 8
            if scope_type == "paper":
                body_only = [r for r in candidates if r["kind"] == "body"]
                picked_rows = (body_only or candidates)[:MAX_PASSAGES]
            else:
                picked_rows = candidates[:MAX_PASSAGES]

        return _to_passages(picked_rows)
