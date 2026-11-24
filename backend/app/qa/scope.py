from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from ..db import fetch_all, fetch_one
from ..errors import AppError
from ..pdf.anchors import validate_anchor
from ..pdf.chapters import chapter_with_children


@dataclass
class ScopeSnapshot:
    scope_type: str
    label: str
    paragraph_ids: list[str]


def _chapter(paper_id: str, chapter_id: str) -> dict[str, Any]:
    chapter = fetch_one(
        "SELECT * FROM chapters WHERE id = ? AND paper_id = ?",
        (chapter_id, paper_id),
    )
    if not chapter:
        raise AppError("SCOPE_UNAVAILABLE", "章节不存在。", details={"reason": "章节不存在"})
    return chapter


def resolve_scope(
    paper_id: str,
    scope_type: str,
    *,
    anchor: dict[str, Any] | None = None,
    chapter_id: str | None = None,
) -> ScopeSnapshot:
    if scope_type == "selection":
        if not anchor:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "请先在原文中选择文本。",
                details={"reason": "请先在原文中选择文本"},
            )
        resolved = validate_anchor(anchor, paper_id)
        ids = resolved["paragraph_ids"]
        rows = fetch_all(
            f"SELECT id FROM paragraphs WHERE paper_id=? AND id IN ({','.join('?' for _ in ids)}) "
            "AND kind <> 'reference' ORDER BY ord",
            (paper_id, *ids),
        )
        if not rows:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "所选文本没有可用正文。",
                details={"reason": "所选文本没有可用正文"},
            )
        return ScopeSnapshot(
            "selection",
            f"选中文本 · 第 {resolved['page']} 页",
            [item["id"] for item in rows],
        )
    if scope_type == "chapter":
        if not chapter_id:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "当前章节不可用。",
                details={"reason": "缺少章节"},
            )
        chapter = _chapter(paper_id, chapter_id)
        chapters = fetch_all("SELECT * FROM chapters WHERE paper_id=?", (paper_id,))
        ids = chapter_with_children(chapter_id, chapters)
        placeholders = ",".join("?" for _ in ids)
        rows = fetch_all(
            f"SELECT id FROM paragraphs WHERE paper_id=? AND chapter_id IN ({placeholders}) "
            "AND kind IN ('body','formula','caption') ORDER BY ord",
            (paper_id, *ids),
        )
        if not rows:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "当前章节没有可用正文。",
                details={"reason": "当前章节没有可用正文"},
            )
        return ScopeSnapshot(
            "chapter",
            f"当前章节：{chapter['title']}（p{chapter['page_start']}–{chapter['page_end']}）",
            [item["id"] for item in rows],
        )
    rows = fetch_all(
        "SELECT id FROM paragraphs WHERE paper_id=? "
        "AND kind IN ('body','formula','caption') ORDER BY ord",
        (paper_id,),
    )
    if not rows:
        raise AppError(
            "SCOPE_UNAVAILABLE",
            "论文没有可用正文。",
            details={"reason": "论文没有可用正文"},
        )
    return ScopeSnapshot("paper", "全文", [item["id"] for item in rows])


def scope_availability(
    paper_id: str,
    *,
    chapter_id: str | None,
    selection: str,
    paragraph_ids: list[str],
    provider_ready: bool,
    provider_reason: str | None,
) -> dict[str, Any]:
    selection_item = {
        "available": False,
        "reason": "请先在原文中选择文本",
        "paragraph_count": 0,
        "label": None,
    }
    if selection == "unresolved":
        selection_item["reason"] = "无法定位所选文本，请重新选择"
    elif selection == "ok" and paragraph_ids:
        valid = fetch_all(
            f"SELECT id, page, kind FROM paragraphs WHERE paper_id=? AND id IN "
            f"({','.join('?' for _ in paragraph_ids)}) AND kind <> 'reference' ORDER BY ord",
            (paper_id, *paragraph_ids),
        )
        if valid:
            selection_item = {
                "available": True,
                "reason": None,
                "paragraph_count": len(valid),
                "label": f"选中文本 · 第 {valid[0]['page']} 页",
            }

    chapter_item = {
        "available": False,
        "reason": "当前章节没有可用正文",
        "paragraph_count": 0,
        "label": None,
    }
    if chapter_id:
        chapter = fetch_one(
            "SELECT * FROM chapters WHERE id=? AND paper_id=?",
            (chapter_id, paper_id),
        )
        if chapter:
            chapters = fetch_all("SELECT * FROM chapters WHERE paper_id=?", (paper_id,))
            ids = chapter_with_children(chapter_id, chapters)
            rows = fetch_all(
                f"SELECT id FROM paragraphs WHERE chapter_id IN ({','.join('?' for _ in ids)}) "
                "AND kind IN ('body','formula','caption')",
                tuple(ids),
            )
            if rows:
                chapter_item = {
                    "available": True,
                    "reason": None,
                    "paragraph_count": len(rows),
                    "label": (
                        f"当前章节：{chapter['title']}"
                        f"（p{chapter['page_start']}–{chapter['page_end']}）"
                    ),
                }

    paper_rows = fetch_all(
        "SELECT id FROM paragraphs WHERE paper_id=? "
        "AND kind IN ('body','formula','caption')",
        (paper_id,),
    )
    paper_item = {
        "available": bool(paper_rows),
        "reason": None if paper_rows else "论文没有可用正文",
        "paragraph_count": len(paper_rows),
        "label": "全文",
    }
    return {
        "selection": selection_item,
        "chapter": chapter_item,
        "paper": paper_item,
        "provider": {"ready": provider_ready, "reason": provider_reason},
    }

def infer_chapter(page: int, chapters: list[dict[str, Any]]) -> dict[str, Any] | None:
    matches = [item for item in chapters if item["page_start"] <= page <= item["page_end"]]
    if not matches:
        return None
    return max(matches, key=lambda item: (item["page_start"], item["level"]))
