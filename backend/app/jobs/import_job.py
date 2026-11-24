from __future__ import annotations

import asyncio
import shutil
import uuid
from pathlib import Path
from typing import Any

from ..clock import iso_now
from ..db import transaction
from ..errors import ERROR_MESSAGES, AppError
from ..pdf.anchors import text_hash
from ..pdf.chapters import assign_chapter, build_chapters
from ..pdf.extract import blocks_to_paragraphs, document_title, extract_blocks
from ..pdf.validate import validate_pdf

if False:  # pragma: no cover
    from .manager import JobManager


async def run_import_job(
    manager: JobManager,
    job_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    temp_path = Path(payload["temp_path"])
    original_name = payload.get("filename", "paper.pdf")
    manager.set_stage(job_id, "validating", "校验文件", None, None)
    try:
        doc, metadata = await asyncio.to_thread(validate_pdf, temp_path, manager.settings)
    except Exception:
        temp_path.unlink(missing_ok=True)
        raise

    if manager.status(job_id) != "running":
        doc.close()
        temp_path.unlink(missing_ok=True)
        return {}

    existing = None
    from ..db import fetch_one

    existing = fetch_one("SELECT * FROM papers WHERE file_sha256=?", (metadata["sha256"],))
    if existing:
        doc.close()
        restored = not Path(existing["file_path"]).exists()
        if restored:
            target = manager.settings.papers_dir / existing["id"] / "original.pdf"
            target.parent.mkdir(parents=True, exist_ok=True)
            await asyncio.to_thread(shutil.copyfile, temp_path, target)
            with transaction() as conn:
                conn.execute(
                    "UPDATE papers SET file_path=? WHERE id=?",
                    (str(target), existing["id"]),
                )
        with transaction() as conn:
            conn.execute("UPDATE papers SET is_current=0")
            conn.execute("UPDATE papers SET is_current=1 WHERE id=?", (existing["id"],))
        temp_path.unlink(missing_ok=True)
        return {
            "paper_id": existing["id"],
            "already_imported": True,
            "file_restored": restored,
        }

    manager.set_stage(
        job_id,
        "parsing",
        f"解析页面 0 / {doc.page_count}",
        0,
        doc.page_count,
    )
    blocks = await asyncio.to_thread(extract_blocks, doc)
    paragraphs = await asyncio.to_thread(blocks_to_paragraphs, blocks)
    if not paragraphs:
        doc.close()
        temp_path.unlink(missing_ok=True)
        raise AppError("NO_TEXT_EXTRACTED", ERROR_MESSAGES["NO_TEXT_EXTRACTED"])
    manager.set_stage(
        job_id,
        "parsing",
        f"解析页面 {doc.page_count} / {doc.page_count}",
        doc.page_count,
        doc.page_count,
    )
    manager.set_stage(job_id, "chaptering", "划分章节", None, None)
    chapters = build_chapters(doc, paragraphs)
    title = document_title(doc, Path(original_name).stem or "未命名论文")
    page_count = doc.page_count
    doc.close()

    manager.set_stage(job_id, "indexing", "建立索引", None, None)
    paper_id = uuid.uuid4().hex
    target_dir = manager.settings.papers_dir / paper_id
    target_dir.mkdir(parents=True, exist_ok=False)
    target = target_dir / "original.pdf"
    await asyncio.to_thread(shutil.move, str(temp_path), str(target))

    paragraph_rows: list[tuple[Any, ...]] = []
    chapter_rows: list[tuple[Any, ...]] = []
    now = iso_now()
    for chapter in chapters:
        chapter_rows.append(
            (
                chapter["id"],
                paper_id,
                chapter["parent_id"],
                chapter["title"],
                chapter["level"],
                chapter["ord"],
                chapter["page_start"],
                chapter["page_end"],
                chapter["source"],
            )
        )
    for paragraph in paragraphs:
        paragraph_id = uuid.uuid4().hex
        chapter_id = assign_chapter(paragraph, chapters)
        paragraph_rows.append(
            (
                paragraph_id,
                paper_id,
                chapter_id,
                paragraph["ord"],
                paragraph["page"],
                paragraph["text"],
                paragraph["norm_text"],
                text_hash(paragraph["norm_text"]),
                paragraph["bboxes"],
                paragraph["kind"],
                paragraph["has_formula"],
            )
        )

    try:
        with transaction() as conn:
            if manager.status(job_id) not in {"running"}:
                raise asyncio.CancelledError()
            conn.execute("UPDATE papers SET is_current=0")
            conn.execute(
                "INSERT INTO papers(id,title,file_sha256,file_path,page_count,size_bytes,"
                "is_current,created_at) VALUES(?,?,?,?,?,?,1,?)",
                (
                    paper_id,
                    title,
                    metadata["sha256"],
                    str(target),
                    page_count,
                    metadata["size"],
                    now,
                ),
            )
            conn.executemany(
                "INSERT INTO chapters(id,paper_id,parent_id,title,level,ord,"
                "page_start,page_end,source)"
                " VALUES(?,?,?,?,?,?,?,?,?)",
                chapter_rows,
            )
            conn.executemany(
                "INSERT INTO paragraphs(id,paper_id,chapter_id,ord,page,text,norm_text,text_hash,"
                "bboxes,kind,has_formula) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                paragraph_rows,
            )
            conn.executemany(
                "INSERT INTO paragraphs_fts(paragraph_id,paper_id,chapter_id,page,norm_text)"
                " VALUES(?,?,?,?,?)",
                [
                    (row[0], row[1], row[2], row[4], row[6])
                    for row in paragraph_rows
                ],
            )
            conn.execute(
                "INSERT INTO reading_sessions(paper_id,page,scroll_ratio,scale,updated_at)"
                " VALUES(?,1,0,1,?)",
                (paper_id, now),
            )
        return {"paper_id": paper_id, "already_imported": False, "file_restored": False}
    except BaseException:
        shutil.rmtree(target_dir, ignore_errors=True)
        raise
