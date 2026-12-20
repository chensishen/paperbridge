"""Ask, Explain, Selection Translate, and Answers endpoints (§8, §8.1)."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from typing import Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.clock import now
from app.db import Database, new_id
from app.errors import AppError
from app.models.catalog import get_model_catalog, resolve_requested_model
from app.models.mock import get_adapter
from app.pdf.normalize import normalize_text, text_sha256
from app.pdf.translated_pdf import render_translated_pdf
from app.qa.pipeline import resolve_translation_provider
from app.qa.scope import get_chapter_subtree_ids, resolve_scope_paragraphs
from app.qa.translator import check_terminology_and_quality, select_preferred_translations

router = APIRouter(prefix="/api", tags=["qa"])


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    scope_type: Literal["selection", "chapter", "paper"]
    anchor: dict[str, Any] | None = None
    chapter_id: str | None = None
    answer_language: Literal["zh", "en"] = "zh"


class ExplainRequest(BaseModel):
    anchor: dict[str, Any]
    level: Literal["intro", "academic"] = "intro"
    answer_language: Literal["zh", "en"] = "zh"


class TranslateRequest(BaseModel):
    anchor: dict[str, Any] | None = None
    chapter_id: str | None = None
    paragraph_id: str | None = None
    scope: Literal["paper"] | None = None
    force: bool = False
    engine: Literal["default", "ai"] = "default"
    mt_consent: bool = False


class UpdateTranslationRequest(BaseModel):
    text: str = Field(min_length=1, max_length=20000)


def _serialize_answer(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    ev_rows = conn.execute(
        """
        SELECT e.id, e.paragraph_id, e.page, e.quote, e.start_offset, e.end_offset, e.ord, p.bboxes
          FROM evidence e
          JOIN paragraphs p ON p.id = e.paragraph_id
         WHERE e.answer_id = ?
         ORDER BY e.ord ASC
        """,
        (row["id"],),
    ).fetchall()
    return {
        "id": row["id"],
        "paper_id": row["paper_id"],
        "kind": row["kind"],
        "question": row["question"],
        "scope_type": row["scope_type"],
        "scope_label": row["scope_label"],
        "scope_paragraph_ids": json.loads(row["scope_paragraph_ids"]),
        "explain_level": row["explain_level"],
        "answer_language": row["answer_language"],
        "answer_text": row["answer_text"],
        "support_status": row["support_status"],
        "dropped_evidence": int(row["dropped_evidence"]),
        "provider": row["provider"],
        "model": row["model"],
        "demo": row["provider"] == "mock",
        "job_id": row["job_id"],
        "created_at": row["created_at"],
        "evidence": [
            {
                "id": er["id"],
                "paragraph_id": er["paragraph_id"],
                "page": int(er["page"]),
                "quote": er["quote"],
                "start_offset": int(er["start_offset"]),
                "end_offset": int(er["end_offset"]),
                "ord": int(er["ord"]),
                "bboxes": json.loads(er["bboxes"]),
            }
            for er in ev_rows
        ],
    }


@router.get("/settings/models")
async def get_available_models(request: Request) -> JSONResponse:
    settings = request.app.state.settings
    request.app.state.llm_access.authorize_request(request, settings)
    catalog = await get_model_catalog(settings)
    return JSONResponse(
        status_code=200,
        content={"models": catalog.models, "current": catalog.current},
        headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
    )


@router.post("/papers/{paper_id}/ask", status_code=202)
async def ask_question(
    paper_id: str,
    payload: AskRequest,
    request: Request,
) -> dict[str, Any]:
    settings = request.app.state.settings
    request.app.state.llm_access.authorize_request(request, settings)
    selected_model = await resolve_requested_model(request, settings)
    db: Database = request.app.state.db
    job_manager = request.app.state.job_manager

    if payload.scope_type == "selection" and not payload.anchor:
        raise AppError(
            "SCOPE_UNAVAILABLE",
            "请先在原文中选择文本。",
            status_code=422,
            details={"reason": "请先在原文中选择文本"},
        )
    if payload.scope_type == "chapter" and not payload.chapter_id:
        raise AppError(
            "SCOPE_UNAVAILABLE",
            "当前章节没有可用正文。",
            status_code=422,
            details={"reason": "当前章节没有可用正文"},
        )

    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        cand_rows, scope_label = resolve_scope_paragraphs(
            conn,
            paper_id=paper_id,
            scope_type=payload.scope_type,
            anchor=payload.anchor,
            chapter_id=payload.chapter_id,
        )
        scope_pids = [r["id"] for r in cand_rows]

    # Ask has NO dedupe_key so consecutive asks never supersede each other (§7.1, T-37)
    job_payload: dict[str, Any] = {
        "kind": "ask",
        "question": payload.question.strip(),
        "scope_type": payload.scope_type,
        "scope_label": scope_label,
        "scope_paragraph_ids": scope_pids,
        "anchor": payload.anchor,
        "chapter_id": payload.chapter_id,
        "answer_language": payload.answer_language,
    }
    if selected_model is not None:
        job_payload["model"] = selected_model
    job_id = job_manager.submit(
        kind="ask",
        paper_id=paper_id,
        payload=job_payload,
        dedupe_key=None,
    )
    return {"job_id": job_id}


@router.post("/papers/{paper_id}/explain", status_code=202)
async def explain_selection(
    paper_id: str,
    payload: ExplainRequest,
    request: Request,
) -> dict[str, Any]:
    settings = request.app.state.settings
    request.app.state.llm_access.authorize_request(request, settings)
    selected_model = await resolve_requested_model(request, settings)
    db: Database = request.app.state.db
    job_manager = request.app.state.job_manager

    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        cand_rows, scope_label = resolve_scope_paragraphs(
            conn,
            paper_id=paper_id,
            scope_type="selection",
            anchor=payload.anchor,
        )
        scope_pids = [r["id"] for r in cand_rows]

    anchor_hash = payload.anchor.get("text_hash") or text_sha256(
        normalize_text(str(payload.anchor.get("quote") or ""))
    )
    # §7.1: dedupe_key distinguishes level & language so intro vs academic do NOT supersede each other!
    dedupe_key = f"explain:{paper_id}:{anchor_hash}:{payload.level}:{payload.answer_language}"
    job_payload: dict[str, Any] = {
        "kind": "explain",
        "question": "解释所选文本",
        "scope_type": "selection",
        "scope_label": scope_label,
        "scope_paragraph_ids": scope_pids,
        "anchor": payload.anchor,
        "explain_level": payload.level,
        "answer_language": payload.answer_language,
    }
    if selected_model is not None:
        job_payload["model"] = selected_model
    job_id = job_manager.submit(
        kind="explain",
        paper_id=paper_id,
        payload=job_payload,
        dedupe_key=dedupe_key,
    )
    return {"job_id": job_id}


@router.post("/papers/{paper_id}/translate", status_code=202)
async def translate_endpoint(
    paper_id: str,
    payload: TranslateRequest,
    request: Request,
) -> dict[str, Any]:
    settings = request.app.state.settings
    model_extra: dict[str, str] = {}
    if payload.engine == "ai":
        request.app.state.llm_access.authorize_request(request, settings)
        selected_model = await resolve_requested_model(request, settings)
        if selected_model is not None:
            model_extra["model"] = selected_model
    db: Database = request.app.state.db
    job_manager = request.app.state.job_manager

    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)

    modes = sum(
        1
        for x in (
            payload.anchor is not None,
            payload.chapter_id is not None,
            payload.paragraph_id is not None,
            payload.scope == "paper",
        )
        if x
    )
    if modes != 1:
        raise AppError(
            "VALIDATION",
            "翻译请求须在 anchor、chapter_id、paragraph_id、scope='paper' 中四选一。",
            status_code=422,
        )

    if payload.anchor is not None:
        quote_str = str(payload.anchor.get("quote") or "").strip()
        if not quote_str:
            raise AppError("VALIDATION", "选区翻译缺少原文引文。", status_code=422)

    if (
        payload.engine == "default"
        and settings.provider.strip().lower() != "mock"
        and not payload.mt_consent
    ):
        raise AppError(
            "MT_CONSENT_REQUIRED",
            "使用默认机器翻译需要将文本外发至第三方公开翻译服务，请确认外发后再试。",
            status_code=403,
        )

    mt_consent = bool(payload.mt_consent)

    if payload.anchor is not None:
        quote_str = str(payload.anchor.get("quote") or "").strip()
        t_hash = payload.anchor.get("text_hash") or text_sha256(normalize_text(quote_str))
        dedupe_key = f"translate:{paper_id}:{t_hash}:{payload.engine}"
        job_id = job_manager.submit(
            kind="translate",
            paper_id=paper_id,
            payload={
                "mode": "selection",
                "anchor": payload.anchor,
                "engine": payload.engine,
                "mt_consent": mt_consent,
                **model_extra,
            },
            dedupe_key=dedupe_key,
        )
        return {"job_id": job_id}

    if payload.paragraph_id is not None:
        dedupe_key = f"translate:{paper_id}:para:{payload.paragraph_id}:zh:{payload.engine}"
        job_id = job_manager.submit(
            kind="translate",
            paper_id=paper_id,
            payload={
                "mode": "paragraph",
                "paragraph_id": payload.paragraph_id,
                "force": True,
                "engine": payload.engine,
                "mt_consent": mt_consent,
                **model_extra,
            },
            dedupe_key=dedupe_key,
        )
        return {"job_id": job_id}

    if payload.chapter_id is not None:
        dedupe_key = f"translate:{paper_id}:{payload.chapter_id}:zh:{payload.engine}"
        job_id = job_manager.submit(
            kind="translate",
            paper_id=paper_id,
            payload={
                "mode": "chapter",
                "chapter_id": payload.chapter_id,
                "force": payload.force,
                "engine": payload.engine,
                "mt_consent": mt_consent,
                **model_extra,
            },
            dedupe_key=dedupe_key,
        )
        return {"job_id": job_id}

    dedupe_key = f"translate:{paper_id}:paper:zh:{payload.engine}"
    job_id = job_manager.submit(
        kind="translate",
        paper_id=paper_id,
        payload={
            "mode": "paper",
            "force": payload.force,
            "engine": payload.engine,
            "mt_consent": mt_consent,
            **model_extra,
        },
        dedupe_key=dedupe_key,
    )
    return {"job_id": job_id}


@router.get("/papers/{paper_id}/translations")
async def list_translations(
    paper_id: str,
    request: Request,
    chapter_id: str | None = None,
    engine: Literal["default", "ai"] | None = None,
) -> dict[str, Any]:
    db: Database = request.app.state.db
    settings = request.app.state.settings
    target_provider = resolve_translation_provider(settings, engine)

    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)

        if chapter_id:
            subtree = get_chapter_subtree_ids(conn, paper_id, chapter_id)
            if not subtree:
                raise AppError("CHAPTER_NOT_FOUND", "未找到指定章节。", status_code=404)
            placeholders = ",".join("?" for _ in subtree)
            para_rows = conn.execute(
                f"""
                SELECT * FROM paragraphs
                 WHERE paper_id = ? AND chapter_id IN ({placeholders}) AND kind != 'reference'
                 ORDER BY ord ASC
                """,
                [paper_id, *subtree],
            ).fetchall()
        else:
            para_rows = conn.execute(
                """
                SELECT p.*
                  FROM paragraphs p
                  JOIN chapters c ON c.id = p.chapter_id
                 WHERE p.paper_id = ? AND p.kind != 'reference'
                 ORDER BY c.ord ASC, p.ord ASC
                """,
                (paper_id,),
            ).fetchall()

        if engine is not None:
            tr_rows = conn.execute(
                """
                SELECT * FROM translations
                 WHERE paper_id = ? AND target = 'zh' AND provider = ?
                 ORDER BY rowid DESC
                """,
                (paper_id, target_provider),
            ).fetchall()
            tr_by_pid: dict[str, sqlite3.Row] = {}
            for tr in tr_rows:
                pid = tr["paragraph_id"]
                if pid not in tr_by_pid:
                    tr_by_pid[pid] = tr
        else:
            tr_rows = conn.execute(
                """
                SELECT * FROM translations
                 WHERE paper_id = ? AND target = 'zh'
                 ORDER BY rowid DESC
                """,
                (paper_id,),
            ).fetchall()
            tr_by_pid = select_preferred_translations(tr_rows, target_provider)

    items: list[dict[str, Any]] = []
    for p in para_rows:
        tr = tr_by_pid.get(p["id"])
        items.append(
            {
                "paragraph_id": p["id"],
                "chapter_id": p["chapter_id"],
                "ord": int(p["ord"]),
                "page": int(p["page"]),
                "kind": p["kind"],
                "has_formula": bool(p["has_formula"]),
                "source_text": p["text"],
                "bboxes": json.loads(p["bboxes"]),
                "translation": (
                    {
                        "id": tr["id"],
                        "text": tr["text"],
                        "status": tr["status"],
                        "warning": tr["warning"],
                        "term_issues": json.loads(tr["term_issues"] or "[]"),
                        "provider": tr["provider"],
                        "model": tr["model"],
                        "created_at": tr["created_at"],
                    }
                    if tr
                    else None
                ),
            }
        )
    resp: dict[str, Any] = {"items": items, "provider": target_provider}
    if engine is not None:
        resp["engine"] = engine
    return resp


@router.get("/papers/{paper_id}/translate-preview")
async def get_translate_preview(
    paper_id: str,
    request: Request,
    scope: Literal["chapter", "paper"] = "paper",
    chapter_id: str | None = None,
    engine: Literal["default", "ai"] | None = None,
) -> dict[str, Any]:
    db: Database = request.app.state.db
    settings = request.app.state.settings
    if engine == "default":
        provider_name = resolve_translation_provider(settings, "default")
        is_cloud = False
    else:
        try:
            adapter = get_adapter(settings)
            is_cloud = adapter.is_cloud
            provider_name = adapter.name
        except AppError:
            is_cloud = settings.provider.strip().lower() != "mock"
            provider_name = settings.provider.strip().lower() or "mock"

    with db.read_conn() as conn:
        paper = conn.execute("SELECT id, title FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)

        if scope == "chapter":
            if not chapter_id:
                raise AppError("VALIDATION", "缺少 chapter_id。", status_code=422)
            ch = conn.execute(
                "SELECT title, page_start, page_end FROM chapters WHERE id = ? AND paper_id = ?",
                (chapter_id, paper_id),
            ).fetchone()
            if not ch:
                raise AppError("CHAPTER_NOT_FOUND", "未找到指定章节。", status_code=404)
            subtree = get_chapter_subtree_ids(conn, paper_id, chapter_id)
            placeholders = ",".join("?" for _ in subtree)
            rows = conn.execute(
                f"SELECT id, text FROM paragraphs WHERE paper_id = ? AND chapter_id IN ({placeholders}) AND kind != 'reference'",
                [paper_id, *subtree],
            ).fetchall()
            scope_label = f"当前章节：{ch['title']}（p{ch['page_start']}–{ch['page_end']}）"
        else:
            rows = conn.execute(
                "SELECT id, text FROM paragraphs WHERE paper_id = ? AND kind != 'reference'",
                (paper_id,),
            ).fetchall()
            scope_label = f"全文：{paper['title']}"

        if engine is not None:
            row_pids = [str(r["id"]) for r in rows]
            if row_pids:
                pid_placeholders = ",".join("?" for _ in row_pids)
                translated_count = conn.execute(
                    f"SELECT COUNT(*) FROM translations WHERE paper_id = ? AND target = 'zh' AND provider = ? AND paragraph_id IN ({pid_placeholders})",
                    [paper_id, provider_name, *row_pids],
                ).fetchone()[0]
            else:
                translated_count = 0
        else:
            translated_count = conn.execute(
                "SELECT COUNT(*) FROM translations WHERE paper_id = ? AND target = 'zh' AND provider = ?",
                (paper_id, provider_name),
            ).fetchone()[0]

    char_count = sum(len(str(r["text"])) for r in rows)
    resp: dict[str, Any] = {
        "scope": scope,
        "chapter_id": chapter_id,
        "scope_label": scope_label,
        "paragraph_count": len(rows),
        "char_count": char_count,
        "already_translated_count": int(translated_count),
        "is_cloud": is_cloud,
        "confirm_chars": settings.confirm_chars,
        "needs_extra_confirm": bool(is_cloud and char_count > settings.confirm_chars),
    }
    if engine is not None:
        resp["engine"] = engine
        resp["provider"] = provider_name
    return resp


@router.patch("/papers/{paper_id}/translations/{paragraph_id}")
async def update_paragraph_translation(
    paper_id: str,
    paragraph_id: str,
    payload: UpdateTranslationRequest,
    request: Request,
    engine: Literal["default", "ai"] | None = None,
) -> dict[str, Any]:
    """Save user-edited Chinese translation for a paragraph and re-check terminology consistency."""
    db: Database = request.app.state.db
    settings = request.app.state.settings
    active_provider = resolve_translation_provider(settings, engine)

    new_text = payload.text.strip()
    if not new_text:
        raise AppError("VALIDATION", "译文内容不能为空。", status_code=422)

    with db.read_conn() as conn:
        para = conn.execute(
            "SELECT * FROM paragraphs WHERE id = ? AND paper_id = ?",
            (paragraph_id, paper_id),
        ).fetchone()
        if not para:
            raise AppError("PARAGRAPH_NOT_FOUND", "未找到指定的段落。", status_code=404)
        glossary_rows = conn.execute(
            "SELECT term_en, term_zh FROM glossary_terms WHERE paper_id = ? ORDER BY created_at ASC",
            (paper_id,),
        ).fetchall()
        glossary = [(r["term_en"], r["term_zh"]) for r in glossary_rows]

    status, warning_str, term_issues = check_terminology_and_quality(
        source_text=str(para["text"]),
        translated_text=new_text,
        glossary=glossary,
        has_formula=bool(para["has_formula"]),
    )
    ts = now()
    tr_id = new_id()
    with db.write_tx() as conn:
        conn.execute(
            """
            INSERT INTO translations(
              id, paper_id, paragraph_id, target, text, status, warning, term_issues,
              provider, model, job_id, created_at
            ) VALUES (?, ?, ?, 'zh', ?, ?, ?, ?, ?, 'user_edited', NULL, ?)
            ON CONFLICT(paragraph_id, target, provider) DO UPDATE SET
              text = excluded.text,
              status = excluded.status,
              warning = excluded.warning,
              term_issues = excluded.term_issues,
              model = 'user_edited',
              created_at = excluded.created_at
            """,
            (
                tr_id,
                paper_id,
                paragraph_id,
                new_text,
                status,
                warning_str,
                json.dumps(term_issues, ensure_ascii=False),
                active_provider,
                ts,
            ),
        )
        saved = conn.execute(
            """
            SELECT * FROM translations
             WHERE paper_id = ? AND paragraph_id = ? AND target = 'zh' AND provider = ?
            """,
            (paper_id, paragraph_id, active_provider),
        ).fetchone()
        assert saved is not None

    return {
        "translation": {
            "id": saved["id"],
            "text": saved["text"],
            "status": saved["status"],
            "warning": saved["warning"],
            "term_issues": json.loads(saved["term_issues"] or "[]"),
            "provider": saved["provider"],
            "model": saved["model"],
            "created_at": saved["created_at"],
        }
    }


@router.get("/papers/{paper_id}/translated-pdf")
async def get_translated_pdf(
    paper_id: str,
    request: Request,
    download: int = 0,
    engine: Literal["default", "ai"] | None = None,
) -> Response:
    """Generate and serve a Chinese-replaced PDF overlaying all translated paragraphs onto original layout."""
    db: Database = request.app.state.db
    settings = request.app.state.settings
    target_provider = resolve_translation_provider(settings, engine)

    with db.read_conn() as conn:
        paper = conn.execute(
            "SELECT id, title FROM papers WHERE id = ?", (paper_id,)
        ).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)

        para_rows = conn.execute(
            "SELECT id, page, kind, has_formula, text, bboxes FROM paragraphs WHERE paper_id = ? AND kind != 'reference' ORDER BY ord ASC",
            (paper_id,),
        ).fetchall()
        if engine is not None:
            tr_rows = conn.execute(
                "SELECT paragraph_id, provider, model, text FROM translations WHERE paper_id = ? AND target = 'zh' AND provider = ? ORDER BY rowid DESC",
                (paper_id, target_provider),
            ).fetchall()
        else:
            tr_rows = conn.execute(
                "SELECT paragraph_id, provider, model, text FROM translations WHERE paper_id = ? AND target = 'zh' ORDER BY rowid DESC",
                (paper_id,),
            ).fetchall()

    orig_path = settings.papers_dir / paper_id / "original.pdf"
    if not orig_path.is_file():
        raise AppError(
            "PAPER_FILE_MISSING",
            "原始 PDF 文件已丢失，无法生成译文 PDF。",
            status_code=409,
        )

    if engine is not None:
        tr_by_pid = {}
        for tr in tr_rows:
            tr_by_pid.setdefault(tr["paragraph_id"], tr)
    else:
        tr_by_pid = select_preferred_translations(tr_rows, target_provider)

    translated_paras: list[dict[str, Any]] = []
    for p in para_rows:
        tr = tr_by_pid.get(p["id"])
        if not tr or not str(tr["text"] or "").strip():
            continue
        translated_paras.append(
            {
                "page": int(p["page"]),
                "kind": str(p["kind"]),
                "has_formula": bool(p["has_formula"]),
                "source_text": str(p["text"] or ""),
                "bboxes": json.loads(p["bboxes"]),
                "translation_text": str(tr["text"]),
                "user_edited": str(tr["model"] or "") == "user_edited",
            }
        )

    pdf_bytes = await asyncio.to_thread(render_translated_pdf, orig_path, translated_paras)
    safe_title = str(paper["title"] or "translated").strip().replace("/", "_")[:60]
    encoded_name = quote(f"{safe_title}-中文译文.pdf")
    disposition = "attachment" if download else "inline"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f"{disposition}; filename*=UTF-8''{encoded_name}",
            "Cache-Control": "no-store",
        },
    )


@router.get("/papers/{paper_id}/answers")
async def list_answers(paper_id: str, request: Request) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        paper = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not paper:
            raise AppError("PAPER_NOT_FOUND", "未找到指定的论文。", status_code=404)
        rows = conn.execute(
            "SELECT * FROM answers WHERE paper_id = ? ORDER BY rowid DESC",
            (paper_id,),
        ).fetchall()
        answers = [_serialize_answer(conn, r) for r in rows]
    return {"answers": answers}


@router.get("/answers/{answer_id}")
async def get_answer(answer_id: str, request: Request) -> dict[str, Any]:
    db: Database = request.app.state.db
    with db.read_conn() as conn:
        row = conn.execute("SELECT * FROM answers WHERE id = ?", (answer_id,)).fetchone()
        if not row:
            raise AppError("ANSWER_NOT_FOUND", "未找到指定的回答记录。", status_code=404)
        return {"answer": _serialize_answer(conn, row)}
