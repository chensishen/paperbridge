"""Scope paragraph resolution and /scopes availability computation (§6.1, §8.1, §9.7)."""

from __future__ import annotations

import sqlite3
from heapq import nlargest
from typing import Any

from app.config import Settings
from app.errors import AppError
from app.models.mock import get_adapter
from app.qa.retriever import MAX_CHARS_PER_PASSAGE, MAX_PASSAGES
from app.security import is_password_store_corrupted, resolve_llm_access_mode

USABLE_BODY_KINDS = ("body", "formula", "caption")


def _max_retrieved_chars(rows: list[sqlite3.Row]) -> int:
    """Upper bound for passage text sent by any question in this scope."""
    return sum(nlargest(MAX_PASSAGES, (min(MAX_CHARS_PER_PASSAGE, len(r["text"])) for r in rows)))


def get_chapter_subtree_ids(conn: sqlite3.Connection, paper_id: str, chapter_id: str) -> set[str]:
    rows = conn.execute(
        "SELECT id, parent_id FROM chapters WHERE paper_id = ?", (paper_id,)
    ).fetchall()
    existing_ids = {r["id"] for r in rows}
    if chapter_id not in existing_ids:
        return set()
    selected = {chapter_id}
    changed = True
    while changed:
        changed = False
        for r in rows:
            if r["parent_id"] in selected and r["id"] not in selected:
                selected.add(r["id"])
                changed = True
    return selected


def resolve_scope_paragraphs(
    conn: sqlite3.Connection,
    paper_id: str,
    scope_type: str,
    anchor: dict[str, Any] | None = None,
    chapter_id: str | None = None,
) -> tuple[list[sqlite3.Row], str]:
    """Return (candidate_paragraph_rows, scope_label) or raise 422 SCOPE_UNAVAILABLE."""
    if scope_type == "selection":
        if not anchor:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "请先在原文中选择文本。",
                status_code=422,
                details={"reason": "请先在原文中选择文本"},
            )
        pids = list(anchor.get("paragraph_ids") or [])
        if not pids and anchor.get("paragraph_id"):
            pids = [anchor["paragraph_id"]]
        if not pids:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "无法定位所选文本，请重新选择。",
                status_code=422,
                details={"reason": "无法定位所选文本，请重新选择"},
            )
        placeholders = ",".join("?" for _ in pids)
        rows = conn.execute(
            f"SELECT * FROM paragraphs WHERE paper_id = ? AND id IN ({placeholders}) ORDER BY ord ASC",
            [paper_id, *pids],
        ).fetchall()
        if not rows:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "无法定位所选文本，请重新选择。",
                status_code=422,
                details={"reason": "无法定位所选文本，请重新选择"},
            )
        page_num = int(anchor.get("page") or rows[0]["page"])
        return rows, f"选中文本 · 第 {page_num} 页"

    if scope_type == "chapter":
        if not chapter_id:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "当前章节没有可用正文。",
                status_code=422,
                details={"reason": "当前章节没有可用正文"},
            )
        ch = conn.execute(
            "SELECT * FROM chapters WHERE id = ? AND paper_id = ?", (chapter_id, paper_id)
        ).fetchone()
        if not ch:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "当前章节没有可用正文。",
                status_code=422,
                details={"reason": "当前章节没有可用正文"},
            )
        subtree_ids = get_chapter_subtree_ids(conn, paper_id, chapter_id)
        placeholders = ",".join("?" for _ in subtree_ids)
        rows = conn.execute(
            f"SELECT * FROM paragraphs WHERE paper_id = ? AND chapter_id IN ({placeholders}) AND kind != 'reference' ORDER BY ord ASC",
            [paper_id, *subtree_ids],
        ).fetchall()
        usable = [r for r in rows if r["kind"] in USABLE_BODY_KINDS]
        if not usable:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "当前章节没有可用正文。",
                status_code=422,
                details={"reason": "当前章节没有可用正文"},
            )
        label = f"当前章节：{ch['title']}（p{ch['page_start']}–{ch['page_end']}）"
        return rows, label

    if scope_type == "paper":
        rows = conn.execute(
            "SELECT * FROM paragraphs WHERE paper_id = ? AND kind != 'reference' ORDER BY ord ASC",
            (paper_id,),
        ).fetchall()
        usable = [r for r in rows if r["kind"] in USABLE_BODY_KINDS]
        if not usable:
            raise AppError(
                "SCOPE_UNAVAILABLE",
                "论文没有可用正文。",
                status_code=422,
                details={"reason": "论文没有可用正文"},
            )
        return rows, "全文"

    raise AppError("VALIDATION", f"不支持的范围类型：{scope_type}", status_code=422)


def compute_scopes_availability(
    conn: sqlite3.Connection,
    settings: Settings,
    paper_id: str,
    chapter_id: str | None,
    selection_state: str,
    paragraph_ids_csv: str | None,
) -> dict[str, Any]:
    """Compute GET /api/papers/{id}/scopes response (§8.1, §9.7, T-57)."""
    # 1. Selection scope
    sel_info: dict[str, Any]
    if selection_state == "unresolved":
        sel_info = {
            "available": False,
            "reason": "无法定位所选文本，请重新选择",
            "paragraph_count": 0,
            "char_count": 0,
            "label": None,
        }
    elif selection_state == "ok" and paragraph_ids_csv:
        pids = [p.strip() for p in paragraph_ids_csv.split(",") if p.strip()]
        if pids:
            placeholders = ",".join("?" for _ in pids)
            rows = conn.execute(
                f"SELECT id, page, text FROM paragraphs WHERE paper_id = ? AND id IN ({placeholders}) ORDER BY ord ASC",
                [paper_id, *pids],
            ).fetchall()
            if rows:
                sel_info = {
                    "available": True,
                    "reason": None,
                    "paragraph_count": len(rows),
                    "char_count": sum(len(r["text"]) for r in rows),
                    "label": f"选中文本 · 第 {rows[0]['page']} 页",
                }
            else:
                sel_info = {
                    "available": False,
                    "reason": "无法定位所选文本，请重新选择",
                    "paragraph_count": 0,
                    "char_count": 0,
                    "label": None,
                }
        else:
            sel_info = {
                "available": False,
                "reason": "请先在原文中选择文本",
                "paragraph_count": 0,
                "char_count": 0,
                "label": None,
            }
    else:
        sel_info = {
            "available": False,
            "reason": "请先在原文中选择文本",
            "paragraph_count": 0,
            "char_count": 0,
            "label": None,
        }

    # 2. Chapter scope
    ch_info: dict[str, Any]
    if chapter_id:
        ch = conn.execute(
            "SELECT * FROM chapters WHERE id = ? AND paper_id = ?", (chapter_id, paper_id)
        ).fetchone()
        if ch:
            subtree = get_chapter_subtree_ids(conn, paper_id, chapter_id)
            placeholders = ",".join("?" for _ in subtree)
            ch_rows = conn.execute(
                f"SELECT id, kind, text FROM paragraphs WHERE paper_id = ? AND chapter_id IN ({placeholders}) AND kind != 'reference'",
                [paper_id, *subtree],
            ).fetchall()
            usable = [r for r in ch_rows if r["kind"] in USABLE_BODY_KINDS]
            if usable:
                ch_info = {
                    "available": True,
                    "reason": None,
                    "paragraph_count": len(ch_rows),
                    "char_count": _max_retrieved_chars(ch_rows),
                    "label": f"当前章节：{ch['title']}（p{ch['page_start']}–{ch['page_end']}）",
                }
            else:
                ch_info = {
                    "available": False,
                    "reason": "当前章节没有可用正文",
                    "paragraph_count": 0,
                    "char_count": 0,
                    "label": None,
                }
        else:
            ch_info = {
                "available": False,
                "reason": "当前章节没有可用正文",
                "paragraph_count": 0,
                "char_count": 0,
                "label": None,
            }
    else:
        ch_info = {
            "available": False,
            "reason": "当前章节没有可用正文",
            "paragraph_count": 0,
            "char_count": 0,
            "label": None,
        }

    # 3. Paper scope
    paper_rows = conn.execute(
        "SELECT id, kind, text FROM paragraphs WHERE paper_id = ? AND kind != 'reference' ORDER BY ord ASC",
        (paper_id,),
    ).fetchall()
    paper_usable = [r for r in paper_rows if r["kind"] in USABLE_BODY_KINDS]
    if paper_usable:
        paper_info = {
            "available": True,
            "reason": None,
            "paragraph_count": len(paper_rows),
            "char_count": _max_retrieved_chars(paper_rows),
            "label": "全文",
        }
    else:
        paper_info = {
            "available": False,
            "reason": "论文没有可用正文",
            "paragraph_count": 0,
            "char_count": 0,
            "label": None,
        }

    # 4. Provider readiness (§7.3, §9.7, T-57)
    try:
        adapter = get_adapter(settings)
        if not adapter.configured:
            provider_ready = False
            provider_reason = "尚未配置模型，见设置"
        elif resolve_llm_access_mode(settings) == "disabled":
            provider_ready = False
            provider_reason = (
                "访问密码存储文件已损坏，模型已禁用"
                if is_password_store_corrupted(settings)
                else "服务端未配置访问密码，模型已禁用"
            )
        else:
            provider_ready = True
            provider_reason = None
    except AppError:
        provider_ready = False
        provider_reason = "尚未配置模型，见设置"

    return {
        "selection": sel_info,
        "chapter": ch_info,
        "paper": paper_info,
        "provider": {"ready": provider_ready, "reason": provider_reason},
    }
