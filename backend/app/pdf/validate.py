from __future__ import annotations

import hashlib
from pathlib import Path

import fitz

from ..config import Settings
from ..errors import ERROR_MESSAGES, AppError


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_pdf(path: Path, settings: Settings) -> tuple[fitz.Document, dict]:
    size = path.stat().st_size
    if size > settings.max_pdf_mb * 1024 * 1024:
        raise AppError("FILE_TOO_LARGE", ERROR_MESSAGES["FILE_TOO_LARGE"], 413)
    with path.open("rb") as stream:
        if stream.read(5) != b"%PDF-":
            raise AppError("NOT_A_PDF", ERROR_MESSAGES["NOT_A_PDF"], 415)
    try:
        doc = fitz.open(path)
    except Exception as exc:
        raise AppError("PDF_CORRUPT", ERROR_MESSAGES["PDF_CORRUPT"], 422) from exc
    if doc.is_repaired:
        doc.close()
        raise AppError("PDF_CORRUPT", ERROR_MESSAGES["PDF_CORRUPT"], 422)
    if doc.needs_pass:
        doc.close()
        raise AppError("PDF_ENCRYPTED", ERROR_MESSAGES["PDF_ENCRYPTED"])
    if doc.page_count > settings.max_pages:
        doc.close()
        raise AppError("TOO_MANY_PAGES", ERROR_MESSAGES["TOO_MANY_PAGES"])

    low_text_pages = 0
    for page in doc:
        if len(page.get_text("text").strip()) < 100:
            low_text_pages += 1
    if doc.page_count and low_text_pages / doc.page_count >= 0.5:
        doc.close()
        raise AppError(
            "SCANNED_PDF_UNSUPPORTED",
            ERROR_MESSAGES["SCANNED_PDF_UNSUPPORTED"],
        )
    return doc, {"sha256": sha256_file(path), "size": size, "pages": doc.page_count}
