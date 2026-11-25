"""Pre-import PDF validation (checks 1–5 in §5.1)."""

from __future__ import annotations

import pymupdf as fitz

from app.errors import AppError


def validate_pdf_precheck(data: bytes, max_pdf_bytes: int, max_pages: int) -> fitz.Document:
    """Validate PDF bytes against checks 1–5 in exact §5.1 order and return open Document.

    Caller must close the returned Document when done.
    """
    # 1. File size > PB_MAX_PDF_MB -> 413 FILE_TOO_LARGE
    if len(data) > max_pdf_bytes:
        max_mb = max_pdf_bytes // (1024 * 1024)
        raise AppError(
            "FILE_TOO_LARGE",
            f"文件过大：已超过 {max_mb} MB 上限，请压缩或拆分 PDF 后再导入。",
            status_code=413,
            details={"max_bytes": max_pdf_bytes},
        )

    # 2. Header magic %PDF- -> 415 NOT_A_PDF
    if len(data) < 5 or data[:5] != b"%PDF-":
        raise AppError(
            "NOT_A_PDF",
            "文件格式无效：所选文件不是有效的 PDF 文档，请选择标准 .pdf 文件。",
            status_code=415,
        )

    # 3. PyMuPDF open & truncation/structure integrity -> 422 PDF_CORRUPT
    if b"%%EOF" not in data[-4096:]:
        raise AppError(
            "PDF_CORRUPT",
            "PDF 文件不完整或已截断损坏（缺少文件尾标记），请重新获取完整文件后再试。",
            status_code=422,
        )

    fitz.TOOLS.mupdf_warnings(reset=True)
    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:
        raise AppError(
            "PDF_CORRUPT",
            "PDF 文件已损坏或无法解析，请重新获取完整文件后再试。",
            status_code=422,
        ) from exc

    warnings_text = fitz.TOOLS.mupdf_warnings() or ""
    if "non-page object in page tree" in warnings_text:
        doc.close()
        raise AppError(
            "PDF_CORRUPT",
            "PDF 页面树结构已损坏，请重新下载完整文档后再试。",
            status_code=422,
        )

    try:
        # 4. Encrypted -> 422 PDF_ENCRYPTED
        if doc.needs_pass:
            doc.close()
            raise AppError(
                "PDF_ENCRYPTED",
                "该 PDF 文件受密码保护，请先解除密码加密后再导入。",
                status_code=422,
            )

        page_count = doc.page_count
        if page_count <= 0:
            doc.close()
            raise AppError(
                "PDF_CORRUPT",
                "PDF 文件不包含任何有效页面，请检查文件是否完整。",
                status_code=422,
            )

        # 5. Page count > PB_MAX_PAGES -> 422 TOO_MANY_PAGES
        if page_count > max_pages:
            doc.close()
            raise AppError(
                "TOO_MANY_PAGES",
                f"PDF 页数过多（共 {page_count} 页，上限 {max_pages} 页），请仅保留正文相关部分后再导入。",
                status_code=422,
                details={"page_count": page_count, "max_pages": max_pages},
            )
    except AppError:
        raise
    except Exception as exc:
        doc.close()
        raise AppError(
            "PDF_CORRUPT",
            "PDF 文件结构损坏，无法读取页面信息，请更换正常文件后重试。",
            status_code=422,
        ) from exc

    return doc
