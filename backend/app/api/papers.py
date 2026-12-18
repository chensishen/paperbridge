"""Paper import, management, HTTP Range PDF serving, paragraphs, anchors, and reading sessions."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import shutil
import sqlite3
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pymupdf as fitz
from fastapi import APIRouter, File, Form, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.clock import now
from app.config import Settings
from app.db import Database, new_id
from app.errors import AppError
from app.jobs.manager import JobContext
from app.pdf.anchors import resolve_selection_anchor
from app.pdf.chapters import build_chapters_and_assign
from app.pdf.extract import ReadingOrder, extract_paragraphs
from app.pdf.validate import validate_pdf_precheck

logger = logging.getLogger("paperbridge.papers")

router = APIRouter(prefix="/api/papers", tags=["papers"])

VALID_READING_ORDERS: set[str] = {"auto", "top_to_bottom", "left_to_right"}


def _normalize_reading_order(value: str | None) -> ReadingOrder:
    cleaned = (value or "auto").strip().lower()
    if cleaned not in VALID_READING_ORDERS:
        raise AppError(
            "VALIDATION",
            "无效的阅读解析顺序，可选值：auto（智能分栏）、top_to_bottom（从上到下）、left_to_right（从左到右）。",
            status_code=422,
        )
    return cleaned  # type: ignore[return-value]


class AnchorResolveRequest(BaseModel):
    page: int = Field(ge=1)
    text: str = Field(min_length=1, max_length=5000)
    prefix: str = Field(default="", max_length=256)
    suffix: str = Field(default="", max_length=256)


class ReadingSessionPayload(BaseModel):
    page: int = Field(ge=1)
    scroll_ratio: float = Field(ge=0.0, le=1.0)
    scale: float = Field(ge=0.25, le=5.0)


class ReparsePaperRequest(BaseModel):
    reading_order: ReadingOrder = "auto"


def _paper_file_path(settings: Settings, paper_id: str) -> Path:
    return settings.papers_dir / paper_id / "original.pdf"


def _serialize_paper(settings: Settings, row: sqlite3.Row) -> dict[str, Any]:
    fpath = _paper_file_path(settings, row["id"])
    return {
        "id": row["id"],
        "title": row["title"],
        "file_sha256": row["file_sha256"],
        "page_count": row["page_count"],
        "size_bytes": row["size_bytes"],
        "is_current": bool(row["is_current"]),
        "file_missing": not fpath.is_file(),
        "created_at": row["created_at"],
    }


def _ensure_paper_exists(conn: sqlite3.Connection, paper_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if not row:
        raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
    return row


async def run_import_job(ctx: JobContext, db: Database, settings: Settings) -> dict[str, Any]:
    """Execute staged PDF import (`validating -> parsing -> chaptering -> indexing`) atomically."""
    tmp_dir = Path(ctx.payload["tmp_dir"])
    tmp_pdf = tmp_dir / "upload.pdf"
    slow_parse = bool(ctx.payload.get("slow_parse", False))
    reading_order: ReadingOrder = _normalize_reading_order(
        str(ctx.payload.get("reading_order", "auto"))
    )

    try:
        ctx.check_cancelled()
        ctx.set_progress("validating", "校验文件")

        if not tmp_pdf.is_file():
            raise AppError("PDF_CORRUPT", "上传临时文件不存在，请重新导入。", status_code=422)

        raw_bytes = await asyncio.to_thread(tmp_pdf.read_bytes)
        sha256 = hashlib.sha256(raw_bytes).hexdigest()
        size_bytes = len(raw_bytes)

        # Check duplicate sha256 (§5.1, §8.1)
        with db.read_conn() as conn:
            existing = conn.execute(
                "SELECT * FROM papers WHERE file_sha256 = ?", (sha256,)
            ).fetchone()

        if existing is not None:
            paper_id = existing["id"]
            dest_pdf = _paper_file_path(settings, paper_id)
            file_restored = False
            if not dest_pdf.is_file():
                dest_pdf.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(tmp_pdf, dest_pdf)
                file_restored = True
            with db.write_tx() as conn:
                conn.execute("UPDATE papers SET is_current = 0")
                conn.execute("UPDATE papers SET is_current = 1 WHERE id = ?", (paper_id,))
            return {
                "paper_id": paper_id,
                "already_imported": True,
                "file_restored": file_restored,
            }

        def _parse_sync() -> tuple[str, int, list[Any], list[Any]]:
            doc = fitz.open(stream=raw_bytes, filetype="pdf")
            try:
                page_count = doc.page_count

                def _on_page(curr: int, total: int) -> None:
                    if ctx.is_cancelled():
                        raise AppError("JOB_CANCELLED", "导入任务已取消。", status_code=499)
                    ctx.set_progress("parsing", f"正在解析页面 {curr} / {total}", curr, total)
                    if slow_parse and settings.test_hooks:
                        time.sleep(0.08)

                title, paragraphs = extract_paragraphs(
                    doc,
                    on_page_progress=_on_page,
                    check_cancelled=ctx.is_cancelled,
                    reading_order=reading_order,
                )
                if ctx.is_cancelled():
                    raise AppError("JOB_CANCELLED", "导入任务已取消。", status_code=499)
                ctx.set_progress("chaptering", "划分章节")
                chapters = build_chapters_and_assign(doc, paragraphs, title)
                return title, page_count, chapters, paragraphs
            finally:
                doc.close()

        try:
            title, page_count, chapters, paragraphs = await asyncio.to_thread(_parse_sync)
        except AppError as exc:
            if exc.code == "JOB_CANCELLED":
                raise asyncio.CancelledError() from exc
            raise

        ctx.check_cancelled()
        ctx.set_progress("indexing", "建立索引")

        paper_id = new_id()
        final_dir = settings.papers_dir / paper_id
        stage_dir = settings.papers_dir / f".tmp-paper-{paper_id}"
        stage_dir.mkdir(parents=True, exist_ok=True)
        stage_pdf = stage_dir / "original.pdf"
        shutil.copy2(tmp_pdf, stage_pdf)

        ts = now()
        rel_path = f"papers/{paper_id}/original.pdf"

        try:
            with db.write_tx() as conn:
                if ctx.is_cancelled():
                    raise asyncio.CancelledError()
                conn.execute("UPDATE papers SET is_current = 0")
                conn.execute(
                    """
                    INSERT INTO papers(
                      id, title, file_sha256, file_path, page_count, size_bytes, is_current, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)
                    """,
                    (paper_id, title, sha256, rel_path, page_count, size_bytes, ts),
                )
                conn.executemany(
                    """
                    INSERT INTO chapters(
                      id, paper_id, parent_id, title, level, ord, page_start, page_end, source
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            ch.id,
                            paper_id,
                            ch.parent_id,
                            ch.title,
                            ch.level,
                            ch.ord,
                            ch.page_start,
                            ch.page_end,
                            ch.source,
                        )
                        for ch in chapters
                    ],
                )
                conn.executemany(
                    """
                    INSERT INTO paragraphs(
                      id, paper_id, chapter_id, ord, page, text, norm_text, text_hash, bboxes, kind, has_formula
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            new_id(),
                            paper_id,
                            p.chapter_id,
                            p.ord,
                            p.page,
                            p.text,
                            p.norm_text,
                            p.text_hash,
                            json.dumps(p.bboxes),
                            p.kind,
                            p.has_formula,
                        )
                        for p in paragraphs
                    ],
                )
                conn.execute(
                    """
                    INSERT INTO reading_sessions(paper_id, page, scroll_ratio, scale, updated_at)
                    VALUES (?, 1, 0.0, 1.0, ?)
                    """,
                    (paper_id, ts),
                )
                conn.execute(
                    "UPDATE jobs SET paper_id = ? WHERE id = ?",
                    (paper_id, ctx.job_id),
                )

            if final_dir.exists():
                shutil.rmtree(final_dir, ignore_errors=True)
            stage_dir.rename(final_dir)
        except Exception:
            shutil.rmtree(stage_dir, ignore_errors=True)
            raise

        logger.info(
            "event=paper_imported paper_id=%s pages=%d paragraphs=%d",
            paper_id,
            page_count,
            len(paragraphs),
        )
        return {
            "paper_id": paper_id,
            "already_imported": False,
            "file_restored": False,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


@router.post("/import", status_code=202)
async def import_paper(
    request: Request,
    file: UploadFile = File(...),
    reading_order: str = Form("auto"),
) -> dict[str, Any]:
    settings: Settings = request.app.state.settings
    job_manager = request.app.state.job_manager
    max_bytes = settings.max_pdf_bytes
    normalized_order = _normalize_reading_order(reading_order)

    # Stream upload in 64KB chunks and abort immediately if > PB_MAX_PDF_MB (§5.1, §7.5)
    buf = bytearray()
    try:
        while True:
            chunk = await file.read(65536)
            if not chunk:
                break
            buf.extend(chunk)
            if len(buf) > max_bytes:
                max_mb = settings.max_pdf_mb
                raise AppError(
                    "FILE_TOO_LARGE",
                    f"文件大小超过 {max_mb} MB 限制，请压缩或拆分文档后再试。",
                    status_code=413,
                    details={"max_bytes": max_bytes},
                )
    finally:
        await file.close()

    raw_data = bytes(buf)
    # Run synchronous pre-disk checks 1–5 (§5.1): leaves zero files & zero DB rows on failure
    doc = validate_pdf_precheck(raw_data, max_pdf_bytes=max_bytes, max_pages=settings.max_pages)
    doc.close()

    # Stage bytes in isolated temp directory cleaned up by import job
    settings.papers_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir = settings.papers_dir / f".tmp-upload-{new_id()}"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    (tmp_dir / "upload.pdf").write_bytes(raw_data)

    slow_parse = (
        settings.test_hooks
        and request.headers.get("x-pb-test-slow-parse", "").strip() == "1"
    )
    job_id = job_manager.submit(
        kind="import",
        paper_id=None,
        payload={
            "tmp_dir": str(tmp_dir),
            "slow_parse": slow_parse,
            "reading_order": normalized_order,
        },
    )
    return {"job_id": job_id}


@router.get("")
async def list_papers(request: Request) -> dict[str, Any]:
    settings: Settings = request.app.state.settings
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        rows = conn.execute("SELECT * FROM papers ORDER BY created_at DESC").fetchall()
    return {"papers": [_serialize_paper(settings, r) for r in rows]}


@router.get("/current")
async def get_current_paper(request: Request) -> dict[str, Any]:
    settings: Settings = request.app.state.settings
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        row = conn.execute(
            "SELECT * FROM papers WHERE is_current = 1 LIMIT 1"
        ).fetchone()
        if not row:
            return {"paper": None}
        paper_id = row["id"]
        chapters = conn.execute(
            "SELECT id, parent_id, title, level, ord, page_start, page_end, source FROM chapters WHERE paper_id = ? ORDER BY ord",
            (paper_id,),
        ).fetchall()
        session = conn.execute(
            "SELECT page, scroll_ratio, scale, updated_at FROM reading_sessions WHERE paper_id = ?",
            (paper_id,),
        ).fetchone()

    return {
        "paper": _serialize_paper(settings, row),
        "chapters": [dict(ch) for ch in chapters],
        "reading_session": dict(session)
        if session
        else {"page": 1, "scroll_ratio": 0.0, "scale": 1.0, "updated_at": now()},
    }


@router.post("/{paper_id}/open")
async def open_paper(paper_id: str, request: Request) -> dict[str, Any]:
    settings: Settings = request.app.state.settings
    db: Database = request.app.state.db
    with db.write_tx() as conn:
        _ensure_paper_exists(conn, paper_id)
        conn.execute("UPDATE papers SET is_current = 0")
        conn.execute("UPDATE papers SET is_current = 1 WHERE id = ?", (paper_id,))
        updated = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        assert updated is not None
    return {"paper": _serialize_paper(settings, updated)}


@router.post("/{paper_id}/reparse")
async def reparse_paper(
    paper_id: str,
    payload: ReparsePaperRequest,
    request: Request,
) -> dict[str, Any]:
    """Re-parse an existing paper's PDF with a chosen reading order (auto / top_to_bottom / left_to_right)."""
    settings: Settings = request.app.state.settings
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        paper = _ensure_paper_exists(conn, paper_id)
        existing_title = str(paper["title"])

    fpath = _paper_file_path(settings, paper_id)
    if not fpath.is_file():
        raise AppError(
            "PAPER_FILE_MISSING",
            "原始 PDF 文件已丢失，无法重新解析。请重新导入同一 PDF 文件。",
            status_code=409,
        )

    order: ReadingOrder = _normalize_reading_order(payload.reading_order)

    def _reparse_sync() -> tuple[list[Any], list[Any]]:
        raw_bytes = fpath.read_bytes()
        doc = fitz.open(stream=raw_bytes, filetype="pdf")
        try:
            inferred_title, paragraphs = extract_paragraphs(doc, reading_order=order)
            chapters = build_chapters_and_assign(
                doc, paragraphs, existing_title or inferred_title
            )
            return chapters, paragraphs
        finally:
            doc.close()

    chapters, paragraphs = await asyncio.to_thread(_reparse_sync)

    relinked_notes = 0
    with db.write_tx() as conn:
        _ensure_paper_exists(conn, paper_id)
        saved_notes = conn.execute(
            "SELECT id, page, anchor, quote FROM notes WHERE paper_id = ?",
            (paper_id,),
        ).fetchall()

        # Deleting chapters cascades paragraphs, translations, and evidence; FTS5 triggers sync paragraphs_fts
        conn.execute("DELETE FROM chapters WHERE paper_id = ?", (paper_id,))
        conn.executemany(
            """
            INSERT INTO chapters(
              id, paper_id, parent_id, title, level, ord, page_start, page_end, source
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    ch.id,
                    paper_id,
                    ch.parent_id,
                    ch.title,
                    ch.level,
                    ch.ord,
                    ch.page_start,
                    ch.page_end,
                    ch.source,
                )
                for ch in chapters
            ],
        )
        conn.executemany(
            """
            INSERT INTO paragraphs(
              id, paper_id, chapter_id, ord, page, text, norm_text, text_hash, bboxes, kind, has_formula
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    new_id(),
                    paper_id,
                    p.chapter_id,
                    p.ord,
                    p.page,
                    p.text,
                    p.norm_text,
                    p.text_hash,
                    json.dumps(p.bboxes),
                    p.kind,
                    p.has_formula,
                )
                for p in paragraphs
            ],
        )

        # Re-bind existing user notes/marks to the newly segmented paragraphs so highlights stay valid
        for n_row in saved_notes:
            try:
                old_anchor = json.loads(n_row["anchor"])
                quote_txt = str(n_row["quote"] or old_anchor.get("quote") or "")
                if not quote_txt:
                    continue
                new_anchor = resolve_selection_anchor(
                    conn,
                    paper_id=paper_id,
                    page=int(n_row["page"]),
                    selected_text=quote_txt,
                    prefix=str(old_anchor.get("prefix") or ""),
                    suffix=str(old_anchor.get("suffix") or ""),
                )
                conn.execute(
                    "UPDATE notes SET page = ?, paragraph_id = ?, anchor = ? WHERE id = ?",
                    (
                        int(new_anchor["page"]),
                        new_anchor["paragraph_id"],
                        json.dumps(new_anchor, ensure_ascii=False),
                        n_row["id"],
                    ),
                )
                relinked_notes += 1
            except AppError:
                # Keep note intact; dynamic relocation handles fallback gracefully
                continue

    logger.info(
        "event=paper_reparsed paper_id=%s reading_order=%s chapters=%d paragraphs=%d relinked_notes=%d",
        paper_id,
        order,
        len(chapters),
        len(paragraphs),
        relinked_notes,
    )
    return {
        "paper_id": paper_id,
        "reading_order": order,
        "chapters_count": len(chapters),
        "paragraphs_count": len(paragraphs),
        "relinked_notes": relinked_notes,
    }


@router.get("/{paper_id}/delete-preview")
async def delete_paper_preview(paper_id: str, request: Request) -> dict[str, Any]:
    deletion_service = request.app.state.deletion_service
    return deletion_service.get_paper_delete_preview(paper_id)


@router.delete("/{paper_id}")
async def delete_paper(paper_id: str, request: Request) -> dict[str, Any]:
    deletion_service = request.app.state.deletion_service
    return await deletion_service.delete_paper(paper_id)


@router.api_route("/{paper_id}/file", methods=["GET", "HEAD"])
async def get_paper_file(paper_id: str, request: Request) -> Response:
    settings: Settings = request.app.state.settings
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        paper = _ensure_paper_exists(conn, paper_id)

    fpath = _paper_file_path(settings, paper_id)
    if not fpath.is_file():
        raise AppError(
            "PAPER_FILE_MISSING",
            "原始 PDF 文件已丢失，重新导入同一文件即可恢复。",
            status_code=409,
        )

    safe_title = str(paper["title"] or "paper").strip().replace("/", "_").replace("\r", "").replace("\n", "")[:60]
    encoded_name = quote(f"{safe_title or 'paper'}.pdf")
    disposition_header = f"inline; filename*=UTF-8''{encoded_name}"

    file_size = fpath.stat().st_size
    range_header = request.headers.get("range")
    if range_header:
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip())
        if not m:
            return Response(
                status_code=416,
                headers={"Content-Range": f"bytes */{file_size}"},
            )
        start_s, end_s = m.group(1), m.group(2)
        if start_s == "" and end_s == "":
            return Response(
                status_code=416,
                headers={"Content-Range": f"bytes */{file_size}"},
            )
        if start_s == "" and end_s != "":
            suffix_len = int(end_s)
            start = max(0, file_size - suffix_len)
            end = file_size - 1
        else:
            start = int(start_s)
            end = int(end_s) if end_s else file_size - 1
        end = min(end, file_size - 1)
        if start > end or start >= file_size:
            return Response(
                status_code=416,
                headers={"Content-Range": f"bytes */{file_size}"},
            )
        chunk_len = end - start + 1
        range_headers = {
            "Accept-Ranges": "bytes",
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(chunk_len),
            "Content-Disposition": disposition_header,
        }
        if request.method == "HEAD":
            return Response(
                status_code=206,
                media_type="application/pdf",
                headers=range_headers,
            )

        def _iter_range() -> Any:
            with fpath.open("rb") as fp:
                fp.seek(start)
                remaining = chunk_len
                while remaining > 0:
                    data = fp.read(min(65536, remaining))
                    if not data:
                        break
                    remaining -= len(data)
                    yield data

        return StreamingResponse(
            _iter_range(),
            status_code=206,
            media_type="application/pdf",
            headers=range_headers,
        )

    full_headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(file_size),
        "Content-Disposition": disposition_header,
    }
    if request.method == "HEAD":
        return Response(
            status_code=200,
            media_type="application/pdf",
            headers=full_headers,
        )

    def _iter_full() -> Any:
        with fpath.open("rb") as fp:
            while True:
                data = fp.read(65536)
                if not data:
                    break
                yield data

    return StreamingResponse(
        _iter_full(),
        status_code=200,
        media_type="application/pdf",
        headers=full_headers,
    )


@router.get("/{paper_id}/paragraphs")
async def get_paper_paragraphs(
    paper_id: str,
    request: Request,
    page: int | None = None,
    chapter_id: str | None = None,
) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        _ensure_paper_exists(conn, paper_id)
        if page is not None:
            rows = conn.execute(
                "SELECT id, ord, page, chapter_id, kind, has_formula, text, bboxes FROM paragraphs WHERE paper_id = ? AND page = ? ORDER BY ord",
                (paper_id, page),
            ).fetchall()
        elif chapter_id is not None:
            # Include chapter and its subchapters
            all_ch = conn.execute(
                "SELECT id, parent_id FROM chapters WHERE paper_id = ?", (paper_id,)
            ).fetchall()
            target_ids = {chapter_id}
            changed = True
            while changed:
                changed = False
                for ch in all_ch:
                    if ch["parent_id"] in target_ids and ch["id"] not in target_ids:
                        target_ids.add(ch["id"])
                        changed = True
            placeholders = ",".join("?" for _ in target_ids)
            rows = conn.execute(
                f"SELECT id, ord, page, chapter_id, kind, has_formula, text, bboxes FROM paragraphs WHERE paper_id = ? AND chapter_id IN ({placeholders}) ORDER BY ord",
                [paper_id, *target_ids],
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, ord, page, chapter_id, kind, has_formula, text, bboxes FROM paragraphs WHERE paper_id = ? ORDER BY ord",
                (paper_id,),
            ).fetchall()

    return {
        "paragraphs": [
            {
                "id": r["id"],
                "ord": r["ord"],
                "page": r["page"],
                "chapter_id": r["chapter_id"],
                "kind": r["kind"],
                "has_formula": bool(r["has_formula"]),
                "text": r["text"],
                "bboxes": json.loads(r["bboxes"]),
            }
            for r in rows
        ]
    }


@router.post("/{paper_id}/anchors/resolve")
async def resolve_anchor_endpoint(
    paper_id: str,
    payload: AnchorResolveRequest,
    request: Request,
) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        _ensure_paper_exists(conn, paper_id)
        anchor = resolve_selection_anchor(
            conn,
            paper_id=paper_id,
            page=payload.page,
            selected_text=payload.text,
            prefix=payload.prefix,
            suffix=payload.suffix,
        )
    return {"anchor": anchor}


@router.put("/{paper_id}/reading-session", status_code=204)
async def update_reading_session(
    paper_id: str,
    payload: ReadingSessionPayload,
    request: Request,
) -> Response:
    db: Database = request.app.state.db
    with db.write_tx() as conn:
        paper = _ensure_paper_exists(conn, paper_id)
        if payload.page < 1 or payload.page > paper["page_count"]:
            raise AppError(
                "VALIDATION",
                f"页码须在 1–{paper['page_count']} 之间。",
                status_code=422,
            )
        conn.execute(
            """
            INSERT INTO reading_sessions(paper_id, page, scroll_ratio, scale, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(paper_id) DO UPDATE SET
              page = excluded.page,
              scroll_ratio = excluded.scroll_ratio,
              scale = excluded.scale,
              updated_at = excluded.updated_at
            """,
            (paper_id, payload.page, payload.scroll_ratio, payload.scale, now()),
        )
    return Response(status_code=204)
