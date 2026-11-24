from __future__ import annotations

import re

from ..db import fetch_all
from ..models.base import ModelAdapter, Passage

_TOKEN_RE = re.compile(r"[\w\u3400-\u9fff]+", re.UNICODE)


def _fts_query(question: str, rewritten: list[str]) -> str:
    values = rewritten or _TOKEN_RE.findall(question)
    safe = [item.replace('"', " ").strip() for item in values]
    return " OR ".join(f'"{item}"' for item in safe if item)


async def retrieve_passages(
    paper_id: str,
    paragraph_ids: list[str],
    question: str,
    adapter: ModelAdapter,
    glossary: list[tuple[str, str]] | None = None,
) -> list[Passage]:
    if not paragraph_ids:
        return []
    rows = fetch_all(
        f"SELECT id, page, text, ord, norm_text FROM paragraphs WHERE id IN "
        f"({','.join('?' for _ in paragraph_ids)}) ORDER BY ord",
        tuple(paragraph_ids),
    )
    if len(rows) > 8:
        rewritten = (
            await adapter.rewrite_query(question)
            if re.search(r"[\u3400-\u9fff]", question)
            else []
        )
        query = _fts_query(question, rewritten)
        if query:
            ranked = []
            try:
                ranked = fetch_all(
                    "SELECT paragraph_id FROM paragraphs_fts WHERE paragraphs_fts MATCH ? "
                    "ORDER BY bm25(paragraphs_fts) LIMIT 24",
                    (query,),
                )
            except Exception:
                ranked = []
            allowed = set(paragraph_ids)
            ids = [item["paragraph_id"] for item in ranked if item["paragraph_id"] in allowed][:8]
            if ids:
                lookup = {row["id"]: row for row in rows}
                rows = sorted(
                    (lookup[item] for item in ids if item in lookup),
                    key=lambda row: row["ord"],
                )
    if len(rows) > 8:
        rows = rows[:8]
    del glossary  # The adapter receives the glossary in the answer call.
    return [Passage(row["id"], row["page"], row["text"][:1500]) for row in rows]
