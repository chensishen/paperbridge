from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, File, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from ..clock import iso_now
from ..db import fetch_all, fetch_one
from ..errors import ERROR_MESSAGES, AppError
from ..pdf.anchors import resolve_on_page
from ..qa.scope import resolve_scope, scope_availability

router = APIRouter()


class ReadingBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    page: int = Field(ge=1)
    scroll_ratio: float = Field(ge=0, le=1)
    scale: float = Field(ge=0.5, le=3)


class AnchorResolveBody(BaseModel):
    page: int = Field(ge=1)
    text: str
    prefix: str = ""
    suffix: str = ""


class AskBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    question: str = Field(min_length=1, max_length=2000)
    scope_type: str
    anchor: dict[str, Any] | None = None
    chapter_id: str | None = None
    answer_language: str = "zh"


class ExplainBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    anchor: dict[str, Any]
    level: str = "intro"
    answer_language: str = "zh"


class TranslateBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    anchor: dict[str, Any] | None = None
    chapter_id: str | None = None
    scope: str | None = None
    force: bool = False


def paper_or_404(paper_id: str) -> dict[str, Any]:
    paper = fetch_one("SELECT * FROM papers WHERE id=?", (paper_id,))
    if not paper:
        raise AppError("PAPER_NOT_FOUND", ERROR_MESSAGES["PAPER_NOT_FOUND"], 404)
    paper["file_missing"] = not Path(paper["file_path"]).exists()
    return paper


def serialize_paper(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "file_sha256": row["file_sha256"],
        "page_count": row["page_count"],
        "size_bytes": row["size_bytes"],
        "is_current": bool(row["is_current"]),
        "created_at": row["created_at"],
        "file_missing": not Path(row["file_path"]).exists(),
    }


def _chapter_tree(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    items = {row["id"]: {**row, "children": []} for row in rows}
    roots = []
    for row in rows:
        node = items[row["id"]]
        if row["parent_id"] and row["parent_id"] in items:
            items[row["parent_id"]]["children"].append(node)
        else:
            roots.append(node)
    return roots


@router.post("/papers/import", status_code=202)
async def import_paper(request: Request, file: Annotated[UploadFile, File()]) -> dict:
    settings = request.app.state.settings
    request.app.state.settings.temp_dir.mkdir(parents=True, exist_ok=True)
    temp_path = settings.temp_dir / f"upload-{uuid.uuid4().hex}.pdf"
    max_bytes = settings.max_pdf_mb * 1024 * 1024
    written = 0
    try:
        with temp_path.open("wb") as stream:
            while chunk := await file.read(1024 * 1024):
                written += len(chunk)
                if written > max_bytes:
                    raise AppError("FILE_TOO_LARGE", ERROR_MESSAGES["FILE_TOO_LARGE"], 413)
                stream.write(chunk)
    except Exception:
        temp_path.unlink(missing_ok=True)
        raise
    if written == 0:
        temp_path.unlink(missing_ok=True)
        raise AppError("NOT_A_PDF", ERROR_MESSAGES["NOT_A_PDF"], 415)
    job = request.app.state.jobs.create(
        "import",
        {"temp_path": str(temp_path), "filename": file.filename or "paper.pdf"},
    )
    return {"job_id": job["id"]}


@router.get("/papers")
def list_papers() -> list[dict[str, Any]]:
    rows = fetch_all("SELECT * FROM papers ORDER BY created_at DESC")
    return [serialize_paper(row) for row in rows]


@router.get("/papers/current")
def current_paper() -> dict[str, Any]:
    row = fetch_one("SELECT * FROM papers WHERE is_current=1 LIMIT 1")
    if not row:
        return {"paper": None}
    chapters = fetch_all(
        "SELECT * FROM chapters WHERE paper_id=? ORDER BY ord",
        (row["id"],),
    )
    session = fetch_one("SELECT * FROM reading_sessions WHERE paper_id=?", (row["id"],))
    return {
        "paper": serialize_paper(row),
        "chapters": _chapter_tree(chapters),
        "reading_session": session,
    }


@router.post("/papers/{paper_id}/open", status_code=204)
def open_paper(paper_id: str):
    paper_or_404(paper_id)
    from ..db import transaction

    with transaction() as conn:
        conn.execute("UPDATE papers SET is_current=0")
        conn.execute("UPDATE papers SET is_current=1 WHERE id=?", (paper_id,))
    from fastapi import Response

    return Response(status_code=204)


@router.get("/papers/{paper_id}/file")
def paper_file(paper_id: str):
    paper = paper_or_404(paper_id)
    if paper["file_missing"]:
        raise AppError("PAPER_FILE_MISSING", ERROR_MESSAGES["PAPER_FILE_MISSING"], 409)
    return FileResponse(
        paper["file_path"],
        media_type="application/pdf",
        filename=f"{paper['title']}.pdf",
    )


@router.get("/papers/{paper_id}/paragraphs")
def page_paragraphs(paper_id: str, page: int = Query(ge=1)) -> list[dict[str, Any]]:
    paper = paper_or_404(paper_id)
    if page > paper["page_count"]:
        raise AppError("VALIDATION", "页码超出范围。", 422)
    rows = fetch_all(
        "SELECT * FROM paragraphs WHERE paper_id=? AND page=? ORDER BY ord",
        (paper_id, page),
    )
    for row in rows:
        row["bboxes"] = json.loads(row["bboxes"])
        row["has_formula"] = bool(row["has_formula"])
        row.pop("norm_text", None)
        row.pop("text_hash", None)
    return rows


@router.get("/papers/{paper_id}/search")
def search(paper_id: str, q: str, limit: int = Query(50, ge=1, le=100)) -> dict:
    paper_or_404(paper_id)
    words = [word.replace('"', " ") for word in q.split() if word.strip()]
    if not words:
        return {"items": []}
    match = " OR ".join(f'"{word}"' for word in words)
    try:
        hits = fetch_all(
            "SELECT paragraph_id, page, chapter_id, norm_text FROM paragraphs_fts "
            "WHERE paragraphs_fts MATCH ? AND paper_id=? ORDER BY bm25(paragraphs_fts) LIMIT ?",
            (match, paper_id, limit),
        )
    except Exception:
        hits = []
    items = []
    lowered = q.lower()
    for hit in hits:
        index = hit["norm_text"].find(lowered)
        start = max(0, index - 70) if index >= 0 else 0
        snippet = hit["norm_text"][start : start + 180]
        items.append(
            {
                "paragraph_id": hit["paragraph_id"],
                "page": hit["page"],
                "chapter_id": hit["chapter_id"],
                "snippet": snippet,
                "highlight_start": max(0, index - start) if index >= 0 else 0,
                "highlight_end": max(0, index - start + len(q)) if index >= 0 else 0,
            }
        )
    return {"items": items}


@router.post("/papers/{paper_id}/anchors/resolve")
def resolve_anchor(paper_id: str, body: AnchorResolveBody) -> dict[str, Any]:
    paper = paper_or_404(paper_id)
    if body.page > paper["page_count"]:
        raise AppError("ANCHOR_NOT_FOUND", ERROR_MESSAGES["ANCHOR_NOT_FOUND"], 404)
    rows = fetch_all(
        "SELECT * FROM paragraphs WHERE paper_id=? AND page=? ORDER BY ord",
        (paper_id, body.page),
    )
    return resolve_on_page(body.page, body.text, body.prefix, body.suffix, rows)


@router.put("/papers/{paper_id}/reading-session", status_code=204)
def save_session(paper_id: str, body: ReadingBody):
    paper = paper_or_404(paper_id)
    if body.page > paper["page_count"]:
        raise AppError("VALIDATION", "页码超出范围。", 422)
    from fastapi import Response

    from ..db import execute

    execute(
        "INSERT INTO reading_sessions(paper_id,page,scroll_ratio,scale,updated_at) "
        "VALUES(?,?,?,?,?) "
        "ON CONFLICT(paper_id) DO UPDATE SET page=excluded.page,"
        "scroll_ratio=excluded.scroll_ratio,scale=excluded.scale,updated_at=excluded.updated_at",
        (paper_id, body.page, body.scroll_ratio, body.scale, iso_now()),
    )
    return Response(status_code=204)


@router.post("/papers/{paper_id}/ask", status_code=202)
async def ask(request: Request, paper_id: str, body: AskBody) -> dict:
    if body.answer_language not in {"zh", "en"}:
        raise AppError("VALIDATION", "回答语言无效。", 422)
    scope = resolve_scope(
        paper_id,
        body.scope_type,
        anchor=body.anchor,
        chapter_id=body.chapter_id,
    )
    job = request.app.state.jobs.create(
        "ask",
        {
            "paper_id": paper_id,
            "question": body.question,
            "kind": "ask",
            "scope_type": scope.scope_type,
            "scope_label": scope.label,
            "scope_paragraph_ids": scope.paragraph_ids,
            "answer_language": body.answer_language,
        },
        paper_id=paper_id,
    )
    return {"job_id": job["id"]}


@router.post("/papers/{paper_id}/explain", status_code=202)
async def explain(request: Request, paper_id: str, body: ExplainBody) -> dict:
    from ..pdf.anchors import validate_anchor

    if body.level not in {"intro", "academic"} or body.answer_language not in {"zh", "en"}:
        raise AppError("VALIDATION", "解释级别或回答语言无效。", 422)
    anchor = validate_anchor(body.anchor, paper_id)
    scope = resolve_scope(paper_id, "selection", anchor=anchor)
    text = anchor.get("quote", "")
    dedupe = (
        f"explain:{paper_id}:{body.anchor.get('text_hash')}:{body.level}:{body.answer_language}"
    )
    job = request.app.state.jobs.create(
        "explain",
        {
            "paper_id": paper_id,
            "question": "解释所选文本",
            "kind": "explain",
            "scope_type": "selection",
            "scope_label": scope.label,
            "scope_paragraph_ids": scope.paragraph_ids,
            "level": body.level,
            "answer_language": body.answer_language,
            "anchor": anchor,
            "selected_text": text,
        },
        paper_id=paper_id,
        dedupe_key=dedupe,
    )
    return {"job_id": job["id"]}


@router.post("/papers/{paper_id}/translate", status_code=202)
async def translate(request: Request, paper_id: str, body: TranslateBody) -> dict:
    from ..pdf.anchors import validate_anchor
    from ..pdf.chapters import chapter_with_children

    if body.anchor:
        anchor = validate_anchor(body.anchor, paper_id)
        scope = resolve_scope(paper_id, "selection", anchor=anchor)
        dedupe = f"translate:{paper_id}:{body.anchor.get('text_hash')}"
        job = request.app.state.jobs.create(
            "translate",
            {
                "paper_id": paper_id,
                "mode": "selection",
                "text": anchor["quote"],
                "scope_label": scope.label,
            },
            paper_id=paper_id,
            dedupe_key=dedupe,
        )
        return {"job_id": job["id"]}
    if body.chapter_id:
        chapters = fetch_all("SELECT * FROM chapters WHERE paper_id=?", (paper_id,))
        chapter = next((item for item in chapters if item["id"] == body.chapter_id), None)
        if not chapter:
            raise AppError("SCOPE_UNAVAILABLE", "章节不存在。", details={"reason": "章节不存在"})
        ids = chapter_with_children(body.chapter_id, chapters)
        rows = fetch_all(
            f"SELECT id FROM paragraphs WHERE chapter_id IN ({','.join('?' for _ in ids)}) "
            "AND kind <> 'reference' ORDER BY ord",
            tuple(ids),
        )
        job = request.app.state.jobs.create(
            "translate",
            {
                "paper_id": paper_id,
                "mode": "chapter",
                "chapter_id": body.chapter_id,
                "paragraph_ids": [row["id"] for row in rows],
                "force": body.force,
            },
            paper_id=paper_id,
            dedupe_key=f"translate:{paper_id}:{body.chapter_id}:zh",
        )
        return {"job_id": job["id"]}
    if body.scope == "paper":
        rows = fetch_all(
            "SELECT id FROM paragraphs WHERE paper_id=? AND kind <> 'reference' ORDER BY ord",
            (paper_id,),
        )
        job = request.app.state.jobs.create(
            "translate",
            {
                "paper_id": paper_id,
                "mode": "paper",
                "paragraph_ids": [row["id"] for row in rows],
                "force": body.force,
            },
            paper_id=paper_id,
            dedupe_key=f"translate:{paper_id}:paper:zh",
        )
        return {"job_id": job["id"]}
    raise AppError("VALIDATION", "请提供翻译范围。", 422)


@router.get("/papers/{paper_id}/scopes")
def scopes(
    request: Request,
    paper_id: str,
    chapter_id: str | None = None,
    selection: str = "none",
    paragraph_ids: str = "",
) -> dict:
    paper_or_404(paper_id)
    settings = request.app.state.settings
    reason = None if settings.provider_configured else "尚未配置模型，见设置"
    return scope_availability(
        paper_id,
        chapter_id=chapter_id,
        selection=selection,
        paragraph_ids=[item for item in paragraph_ids.split(",") if item],
        provider_ready=settings.provider_configured,
        provider_reason=reason,
    )
