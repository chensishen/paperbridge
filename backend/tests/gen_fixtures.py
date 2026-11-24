from __future__ import annotations

import base64
import json
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parent
FIXTURES = ROOT / "fixtures"
PAGE_SIZE = pymupdf.paper_rect("letter")

CONTENT = {
    1: ("Abstract", [
        "BridgeNet is a compact translation architecture designed for constrained edge devices.",
        "The model combines a shared vocabulary with a staged encoder to reduce memory pressure.",
        "Experiments show that BridgeNet keeps strong accuracy while lowering inference cost.",
    ]),
    2: ("1 Introduction", [
        "Neural translation systems often require large amounts of memory during inference.",
        "This paper asks whether a staged representation can preserve contextual information.",
        "We focus on deployment settings where network access and accelerator memory are limited.",
    ]),
    3: ("1 Introduction", [
        "Prior work improves accuracy by increasing model width and attention depth.",
        "Those gains are difficult to reproduce on inexpensive consumer hardware.",
        "BridgeNet instead separates context discovery from token generation.",
    ]),
    4: ("2 Method", [
        "The method uses two cooperating modules and a lightweight routing controller.",
        "Figure 1. BridgeNet routes each token through a compact shared representation.",
        "The controller selects an encoder path according to the estimated ambiguity of a token.",
    ]),
    5: ("2.1 Encoder", [
        "The encoder stacks twelve identical layers with residual connections. "
        "Each layer applies self-attention before a feed-forward network.",
        "Self-attention allows distant tokens to exchange information without recurrent state.",
        "The feed-forward network expands each representation and then projects it back.",
    ]),
    6: ("2.1 Encoder", [
        "The layer computation can be summarized by the following equation.",
        "E = LayerNorm(x + SelfAttention(x)) + FeedForward(x)",
        "Residual connections keep gradients stable when the model becomes deeper.",
    ]),
    7: ("2.2 Decoder", [
        "The decoder consumes the encoded representation one step at a time.",
        "Self-attention is masked so that future tokens cannot influence the current prediction.",
        "The feed-forward network introduces nonlinear transformations at every decoder layer.",
    ]),
    8: ("2.2 Decoder", [
        "A shared output projection maps hidden states to the target vocabulary.",
        "The decoder uses four layers in our default configuration.",
        "A small cache stores earlier keys and values during generation.",
    ]),
    9: ("3 Experiments", [
        "We evaluate BridgeNet on three synthetic translation benchmarks.",
        "Table 1. Accuracy and latency for the baseline and compact models.",
        "Each experiment uses a fixed random seed and three repeated runs.",
    ]),
    10: ("3 Experiments", [
        "BridgeNet improves latency by seventeen percent over the dense baseline.",
        "Accuracy remains within one point of the larger reference model.",
        "Memory usage peaks when the encoder processes the longest input sequence.",
    ]),
    11: ("4 Conclusion", [
        "BridgeNet shows that staged representations can support practical translation.",
        "The architecture is most useful when inference memory is the main constraint.",
        "Future work will test the method on multilingual retrieval and summarization.",
    ]),
    12: ("References", [
        "[1] A. Author. Compact Translation Models. Journal of Synthetic Systems, 2025.",
        "[2] B. Builder. Attention for Edge Devices. Proceedings of TestConf, 2024.",
        "[3] C. Chen. Efficient Language Inference. Technical Report 42, 2023.",
    ]),
}


def _insert_paragraph(page: pymupdf.Page, rect: pymupdf.Rect, text: str, size: float = 9.5) -> None:
    page.insert_textbox(
        rect,
        text,
        fontsize=size,
        fontname="helv",
        color=(0.08, 0.10, 0.12),
        lineheight=1.35,
    )


def _write_page(page_number: int, title: str, paragraphs: list[str]) -> None:
    doc = _write_page.doc
    page = doc.new_page(width=PAGE_SIZE.width, height=PAGE_SIZE.height)
    page.insert_text(
        (54, 34),
        "BridgeNet: A Synthetic Test Paper",
        fontsize=7.5,
        fontname="helv",
        color=(0.35, 0.38, 0.40),
    )
    page.draw_line((54, 45), (558, 45), color=(0.72, 0.75, 0.77), width=0.5)
    page.insert_text(
        (300, 777),
        str(page_number),
        fontsize=8,
        fontname="helv",
        color=(0.35, 0.38, 0.40),
    )
    column_top = 62
    width = 236
    left = pymupdf.Rect(54, column_top, 54 + width, 735)
    right = pymupdf.Rect(322, column_top, 322 + width, 735)
    heading = title
    _insert_paragraph(page, pymupdf.Rect(54, 54, 558, 82), heading, size=13.5)
    split = 1 if paragraphs else 0
    _insert_paragraph(page, pymupdf.Rect(54, 92, 54 + width, 735), paragraphs[0], size=9.5)
    if len(paragraphs) > 1:
        cursor = 92
        for index, paragraph in enumerate(paragraphs[1:]):
            rect = right if index == 0 else left
            top = 92 if rect == right else 150 + (index - 1) * 150
            _insert_paragraph(page, pymupdf.Rect(rect.x0, top, rect.x1, top + 140), paragraph)
            cursor += 1
        del cursor, split


def _base_document(with_outline: bool = True, headings: bool = True) -> pymupdf.Document:
    doc = pymupdf.open()
    _write_page.doc = doc
    for page_number, (title, paragraphs) in CONTENT.items():
        page_title = title if headings else ""
        _write_page(page_number, page_title, paragraphs)
    if with_outline:
        doc.set_toc(
            [
                [1, "Abstract", 1],
                [1, "1 Introduction", 2],
                [1, "2 Method", 4],
                [2, "2.1 Encoder", 5],
                [2, "2.2 Decoder", 7],
                [1, "3 Experiments", 9],
                [1, "4 Conclusion", 11],
                [1, "References", 12],
            ]
        )
    else:
        doc.set_toc([])
    doc.set_metadata(
        {
            "title": "BridgeNet: A Synthetic Test Paper",
            "author": "PaperBridge Fixtures",
            "subject": "Offline deterministic PDF fixture",
            "keywords": "BridgeNet,fixture,translation",
            "creator": "PaperBridge",
            "producer": "PyMuPDF",
            "creationDate": "D:20260101000000Z",
            "modDate": "D:20260101000000Z",
        }
    )
    return doc


def _save(doc: pymupdf.Document, path: Path) -> None:
    try:
        doc.save(path, garbage=4, deflate=True, clean=True, no_new_id=True)
    except TypeError:
        doc.save(path, garbage=4, deflate=True, clean=True)
    doc.close()


def _write_manifest() -> None:
    paragraphs = []
    for page, (chapter, texts) in CONTENT.items():
        for index, text in enumerate(texts):
            paragraphs.append(
                {
                    "page": page,
                    "chapter": chapter,
                    "paragraph_ord": index,
                    "text": text,
                    "terms": [
                        term
                        for term in ("self-attention", "feed-forward network")
                        if term in text.lower()
                    ],
                }
            )
    manifest = {
        "fixture": "paper_outline.pdf",
        "pages": 12,
        "chapter_pages": {
            "Abstract": [1, 1],
            "1 Introduction": [2, 3],
            "2 Method": [4, 4],
            "2.1 Encoder": [5, 6],
            "2.2 Decoder": [7, 8],
            "3 Experiments": [9, 10],
            "4 Conclusion": [11, 11],
            "References": [12, 12],
        },
        "paragraphs": paragraphs,
    }
    (FIXTURES / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def _long_document(path: Path, pages: int) -> None:
    doc = pymupdf.open()
    doc.set_toc([])
    doc.set_metadata({"title": f"BridgeNet {pages} Page Fixture", "creator": "PaperBridge"})
    for number in range(1, pages + 1):
        page = doc.new_page(width=PAGE_SIZE.width, height=PAGE_SIZE.height)
        page.insert_text((54, 50), f"BridgeNet long fixture page {number}", fontsize=14)
        page.insert_textbox(
            pymupdf.Rect(54, 84, 558, 250),
            (
                f"Page {number} studies compact translation inference. "
                "The synthetic model uses a shared vocabulary and staged encoder. "
                "This paragraph exists for page limits and performance checks."
            ),
            fontsize=10,
            fontname="helv",
        )
    _save(doc, path)


def _scanned(path: Path) -> None:
    source = _base_document()
    image_doc = pymupdf.open()
    image_doc.set_toc([])
    for page_number in (1, 2):
        pixmap = source[page_number - 1].get_pixmap(matrix=pymupdf.Matrix(1.4, 1.4))
        page = image_doc.new_page(width=PAGE_SIZE.width, height=PAGE_SIZE.height)
        page.insert_image(page.rect, pixmap=pixmap)
    image_doc.set_metadata({"title": "Scanned fixture", "creator": "PaperBridge"})
    source.close()
    _save(image_doc, path)


def main() -> None:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for item in FIXTURES.iterdir():
        if item.is_file():
            item.unlink()

    outline = _base_document(with_outline=True)
    _save(outline, FIXTURES / "paper_outline.pdf")

    no_outline = _base_document(with_outline=False)
    _save(no_outline, FIXTURES / "paper_no_outline.pdf")

    flat = _base_document(with_outline=False, headings=False)
    pages = flat.page_count
    flat.close()
    flat_doc = pymupdf.open()
    flat_doc.set_toc([])
    for number in [1, 2, 3, 4, 5, 6]:
        source_page = pymupdf.open(FIXTURES / "paper_outline.pdf")[number - 1]
        page = flat_doc.new_page(width=PAGE_SIZE.width, height=PAGE_SIZE.height)
        pixmap = source_page.get_pixmap(matrix=pymupdf.Matrix(1.4, 1.4))
        page.insert_image(page.rect, pixmap=pixmap)
        page.insert_text(
            (54, 70),
            f"BridgeNet synthetic content page {number}",
            fontsize=9.5,
            fontname="helv",
        )
    flat_doc.set_metadata({"title": "Flat fixture", "creator": "PaperBridge"})
    _save(flat_doc, FIXTURES / "paper_flat.pdf")
    del pages

    _long_document(FIXTURES / "paper_200.pdf", 200)
    _long_document(FIXTURES / "paper_201.pdf", 201)

    (FIXTURES / "big_21mb.pdf").write_bytes(b"%PDF-1.7\n" + b"0" * (21 * 1024 * 1024))
    (FIXTURES / "fake.pdf").write_text("This is not a PDF.\n", encoding="utf-8")
    original = FIXTURES / "paper_outline.pdf"
    corrupt = FIXTURES / "corrupt.pdf"
    raw = original.read_bytes()
    corrupt.write_bytes(raw[: len(raw) // 2])

    encrypted_source = (ROOT / "data" / "encrypted_fixture.b64").read_text(
        encoding="ascii"
    )
    (FIXTURES / "encrypted.pdf").write_bytes(
        base64.b64decode("".join(encrypted_source.split()))
    )
    _scanned(FIXTURES / "scanned.pdf")
    _write_manifest()
    print(f"Generated 10 fixtures in {FIXTURES}")


if __name__ == "__main__":
    main()
