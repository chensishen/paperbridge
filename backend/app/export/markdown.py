"""UTF-8 LF Markdown note exporter and round-trip parser (§10, §10.1, T-21, T-22, T-66)."""

from __future__ import annotations

import json
import re
import sqlite3
from typing import Any

from app.clock import now
from app.pdf.anchors import relocate_anchor

KIND_ZH_MAP = {
    "explain": "解释",
    "answer": "问答",
    "translation": "翻译",
}

LEVEL_ZH_MAP = {
    "intro": "入门",
    "academic": "学术",
}

LANG_LABEL_MAP = {
    "zh": "简体中文",
    "en": "English",
}


def sanitize_export_filename(title: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", title.strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._")
    if not cleaned:
        cleaned = "paper"
    return f"{cleaned[:60]}-notes.md"


def _yaml_single_quote(val: str) -> str:
    return "'" + val.replace("'", "''") + "'"


def format_assist_scope_line(note: dict[str, Any]) -> str:
    """Format §10.1 '使用范围' line strictly from snapshot columns on the note."""
    parts: list[str] = []

    scope_type = (note.get("assist_scope_type") or "").strip()
    scope_label = (note.get("assist_scope_label") or "").strip()
    page = note.get("page")

    if scope_type == "selection":
        scope_str = scope_label or f"选中文本 · 第 {page} 页"
        if not scope_str.startswith("选中文本"):
            scope_str = f"选中文本 · 第 {page} 页"
        parts.append(f"使用范围：{scope_str}")
    elif scope_type == "chapter":
        if scope_label:
            norm_lbl = scope_label.replace("当前章节：", "当前章节 · ")
            if not norm_lbl.startswith("当前章节"):
                norm_lbl = f"当前章节 · {norm_lbl}"
            parts.append(f"使用范围：{norm_lbl}")
        else:
            parts.append("使用范围：当前章节")
    elif scope_type == "paper":
        parts.append("使用范围：全文")
    elif scope_label:
        parts.append(f"使用范围：{scope_label}")

    assist_kind = (note.get("assist_kind") or "").strip()
    assist_level = (note.get("assist_level") or "").strip()
    if assist_kind == "explain" and assist_level in LEVEL_ZH_MAP:
        parts.append(f"级别：{LEVEL_ZH_MAP[assist_level]}")

    assist_lang = (note.get("assist_language") or "").strip()
    if assist_lang in LANG_LABEL_MAP:
        parts.append(f"回答语言：{LANG_LABEL_MAP[assist_lang]}")

    assist_demo = bool(note.get("assist_demo"))
    assist_provider = (note.get("assist_provider") or "").strip()
    if assist_demo or assist_provider == "mock":
        parts.append("提供方：演示模式")
    elif assist_provider:
        parts.append(f"提供方：{assist_provider}")

    return " ｜ ".join(parts)


def render_notes_markdown(conn: sqlite3.Connection, paper_row: sqlite3.Row) -> tuple[str, str]:
    """Generate UTF-8 LF Markdown export string and suggested filename (§10, §10.1)."""
    paper_id = paper_row["id"]
    paper_title = paper_row["title"]
    exported_at = now()

    chapters_by_id = {
        r["id"]: r["title"]
        for r in conn.execute("SELECT id, title FROM chapters WHERE paper_id = ?", (paper_id,)).fetchall()
    }
    note_rows = conn.execute(
        "SELECT * FROM notes WHERE paper_id = ? ORDER BY page ASC, created_at ASC",
        (paper_id,),
    ).fetchall()

    lines: list[str] = [
        "---",
        f"paper: {_yaml_single_quote(paper_title)}",
        f"sha256: {_yaml_single_quote(paper_row['file_sha256'])}",
        f"pages: {paper_row['page_count']}",
        f"exported_at: {_yaml_single_quote(exported_at)}",
        f"notes: {len(note_rows)}",
        "---",
        "",
        f"# 阅读笔记：{paper_title}",
        "",
    ]

    if not note_rows:
        lines.append("暂无笔记")
        lines.append("")
        return "\n".join(lines), sanitize_export_filename(paper_title)

    for idx, nrow in enumerate(note_rows, start=1):
        note = dict(nrow)
        anchor = json.loads(note["anchor"]) if note["anchor"] else {}
        rel = relocate_anchor(conn, paper_id, anchor)
        anchor_valid = bool(rel.get("valid"))
        page_num = int(note["page"])

        if anchor_valid:
            ch_id = rel.get("chapter_id")
            ch_title = chapters_by_id.get(ch_id, "") if ch_id else ""
            if ch_title:
                heading = f"## {idx}. 第 {page_num} 页 · {ch_title}"
            else:
                heading = f"## {idx}. 第 {page_num} 页"
        else:
            heading = f"## {idx}. 第 {page_num} 页（锚点失效）"

        lines.append(heading)
        lines.append("")

        # Quote strictly from notes.quote, every line prefixed with "> " (§10)
        quote_lines = (note["quote"] or "").splitlines() or [""]
        for ql in quote_lines:
            lines.append(f"> {ql}")
        lines.append("")

        # AI assist section (omitted if no assist_text)
        assist_text = (note.get("assist_text") or "").strip()
        if assist_text:
            kind_zh = KIND_ZH_MAP.get(note.get("assist_kind") or "", "辅助")
            is_demo = bool(note.get("assist_demo")) or (note.get("assist_provider") == "mock")
            prov_disp = "演示模式" if is_demo else (note.get("assist_provider") or "模型")
            date_str = str(note.get("created_at") or exported_at)[:10]
            lines.append(f"**AI 辅助（{kind_zh} · {prov_disp} · {date_str}）**")
            lines.append("")

            scope_line = format_assist_scope_line(note)
            if scope_line:
                lines.append(scope_line)
                lines.append("")

            # Assist text MUST NOT start with `>` so parser never mistakes it for original quote (§10.1)
            safe_assist_lines = [
                (" " + ln) if ln.startswith(">") else ln for ln in assist_text.splitlines()
            ]
            lines.extend(safe_assist_lines)
            lines.append("")

            # Evidence list ONLY when assist_kind='answer' and assist_ref exists (§10)
            if note.get("assist_kind") == "answer" and note.get("assist_ref"):
                ans_exists = conn.execute(
                    "SELECT id FROM answers WHERE id = ?", (note["assist_ref"],)
                ).fetchone()
                if ans_exists:
                    ev_rows = conn.execute(
                        "SELECT page, quote FROM evidence WHERE answer_id = ? ORDER BY ord ASC",
                        (note["assist_ref"],),
                    ).fetchall()
                    if ev_rows:
                        lines.append("依据：")
                        for ev in ev_rows:
                            lines.append(f"- p.{ev['page']}：「{ev['quote']}」")
                        lines.append("")

        # User annotation section (omitted if empty)
        annotation = (note.get("annotation") or "").strip()
        if annotation:
            lines.append("**我的批注**")
            lines.append("")
            lines.append(annotation)
            lines.append("")

    md_text = "\n".join(lines).replace("\r\n", "\n")
    if not md_text.endswith("\n"):
        md_text += "\n"
    return md_text, sanitize_export_filename(paper_title)


def parse_exported_markdown(md_text: str) -> dict[str, Any]:
    """Parse exported Markdown back into frontmatter + notes list for T-22 / T-66 verification."""
    text = md_text.replace("\r\n", "\n")
    meta: dict[str, str] = {}
    body = text
    if text.startswith("---\n"):
        end_fm = text.find("\n---\n", 4)
        if end_fm != -1:
            fm_block = text[4:end_fm]
            body = text[end_fm + 5 :]
            for ln in fm_block.splitlines():
                if ":" in ln:
                    k, v = ln.split(":", 1)
                    meta[k.strip()] = v.strip().strip("'")

    sections = re.split(r"(?m)^## \d+\.\s+", body)
    parsed_notes: list[dict[str, Any]] = []
    for sec in sections[1:]:
        sec_lines = sec.splitlines()
        header = sec_lines[0].strip() if sec_lines else ""
        page_m = re.search(r"第\s*(\d+)\s*页", header)
        page_num = int(page_m.group(1)) if page_m else 0
        anchor_invalid = "锚点失效" in header

        quote_lines: list[str] = []
        scope_line: str | None = None
        for ln in sec_lines[1:]:
            if ln.startswith("> "):
                quote_lines.append(ln[2:])
            elif ln == ">":
                quote_lines.append("")
            elif ln.startswith("使用范围："):
                scope_line = ln.strip()

        parsed_notes.append(
            {
                "header": header,
                "page": page_num,
                "anchor_invalid": anchor_invalid,
                "quote": "\n".join(quote_lines),
                "scope_line": scope_line,
            }
        )

    return {"meta": meta, "notes": parsed_notes}
