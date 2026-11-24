from __future__ import annotations

import json
from typing import Any

from ..clock import iso_now
from ..db import fetch_all, fetch_one

KIND_LABELS = {"explain": "解释", "answer": "问答", "translation": "翻译"}


def anchor_is_valid(note: dict[str, Any]) -> bool:
    anchor = json.loads(note["anchor"])
    paragraph = fetch_one(
        "SELECT text,text_hash FROM paragraphs WHERE id=?",
        (anchor.get("paragraph_id"),),
    )
    if not paragraph:
        return False
    return (
        paragraph["text_hash"] == anchor.get("text_hash")
        and anchor.get("quote", "") in paragraph["text"]
    )


def build_markdown(paper: dict[str, Any], notes: list[dict[str, Any]]) -> str:
    safe_title = paper["title"].replace("'", "''")
    exported_at = iso_now()
    lines = [
        "---",
        f"paper: '{safe_title}'",
        f"sha256: '{paper['file_sha256']}'",
        f"pages: {paper['page_count']}",
        f"exported_at: '{exported_at}'",
        f"notes: {len(notes)}",
        "---",
        "",
        f"# 阅读笔记：{paper['title']}",
        "",
    ]
    if not notes:
        lines.extend(["暂无笔记", ""])
        return "\n".join(lines)
    for index, note in enumerate(notes, start=1):
        anchor = json.loads(note["anchor"])
        paragraph = fetch_one(
            "SELECT chapter_id FROM paragraphs WHERE id=?",
            (anchor.get("paragraph_id"),),
        )
        chapter = (
            fetch_one("SELECT title FROM chapters WHERE id=?", (paragraph["chapter_id"],))
            if paragraph
            else None
        )
        valid = anchor_is_valid(note)
        location = (
            f"{chapter['title']}" if valid and chapter else f"第 {note['page']} 页（锚点失效）"
        )
        lines.extend([f"## {index}. 第 {note['page']} 页 · {location}", ""])
        quote_lines = str(note["quote"]).splitlines() or [""]
        lines.extend([f"> {line}" if line else ">" for line in quote_lines])
        lines.append("")
        if note.get("assist_text"):
            kind = KIND_LABELS.get(note.get("assist_kind"), "辅助")
            provider = (
                "演示模式"
                if note.get("assist_provider") == "mock"
                else note.get("assist_provider")
            )
            lines.extend(
                [
                    f"**AI 辅助（{kind} · {provider or '未知提供方'} · "
                    f"{note['created_at'][:10]}）**",
                    "",
                ]
            )
            scope = []
            if note.get("assist_scope_label"):
                scope.append(f"使用范围：{note['assist_scope_label']}")
            if note.get("assist_level"):
                scope.append("级别：" + ("入门" if note["assist_level"] == "intro" else "学术"))
            if note.get("assist_language"):
                scope.append(
                    "回答语言：" + ("English" if note["assist_language"] == "en" else "简体中文")
                )
            if note.get("assist_provider"):
                scope.append(
                    "提供方："
                    + (
                        "演示模式"
                        if note["assist_provider"] == "mock"
                        else note["assist_provider"]
                    )
                )
            if scope:
                lines.extend([" ｜ ".join(scope), ""])
            lines.extend([note["assist_text"], ""])
            if note.get("assist_ref") and note.get("assist_kind") == "answer":
                evidence = fetch_all(
                    "SELECT page,quote FROM evidence WHERE answer_id=? ORDER BY ord",
                    (note["assist_ref"],),
                )
                if evidence:
                    lines.append("依据：")
                    lines.extend(f"- p.{item['page']}：「{item['quote']}」" for item in evidence)
                    lines.append("")
        if note.get("annotation"):
            lines.extend(["**我的批注**", "", note["annotation"], ""])
    return "\n".join(lines)
