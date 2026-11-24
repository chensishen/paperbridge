from __future__ import annotations

import json

from fastapi import APIRouter

from ..db import fetch_all
from ..pdf.chapters import chapter_with_children

router = APIRouter()


@router.get("/papers/{paper_id}/translations")
def chapter_translations(paper_id: str, chapter_id: str) -> dict:
    chapters = fetch_all("SELECT * FROM chapters WHERE paper_id=?", (paper_id,))
    ids = chapter_with_children(chapter_id, chapters)
    paragraphs = fetch_all(
        f"SELECT id,page,ord,text,kind,has_formula FROM paragraphs "
        f"WHERE chapter_id IN ({','.join('?' for _ in ids)}) AND kind <> 'reference' ORDER BY ord",
        tuple(ids),
    )
    translations = {
        row["paragraph_id"]: row
        for row in fetch_all(
            "SELECT * FROM translations WHERE paper_id=? AND target='zh'",
            (paper_id,),
        )
    }
    items = []
    for paragraph in paragraphs:
        translation = translations.get(paragraph["id"])
        if translation:
            translation["term_issues"] = json.loads(translation["term_issues"])
        items.append(
            {
                "paragraph": paragraph,
                "translation": translation,
                "missing": translation is None,
            }
        )
    return {"chapter_id": chapter_id, "items": items}
