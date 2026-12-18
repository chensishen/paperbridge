"""Deterministic synthetic PDF fixture generator for PaperBridge (§12.1).

Generates all required synthetic BridgeNet PDFs and manifest.json into
backend/tests/fixtures/ with byte-for-byte reproducibility across runs.
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

import pymupdf as fitz

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
HEADER_TEXT = "BridgeNet: A Synthetic Test Paper"
FIXED_PDF_DATE = "D:20260101000000Z"
FIXED_ID_HEX = b"30313233343536373839616263646566"

# Page layout constants (A4: 595 x 842 pt)
PAGE_W = 595.0
PAGE_H = 842.0
LEFT_X0, LEFT_X1 = 54.0, 282.0
RIGHT_X0, RIGHT_X1 = 313.0, 541.0


def _stabilize_pdf_bytes(raw: bytes) -> bytes:
    """Normalize PDF trailer /ID and embedded timestamps so two saves produce identical bytes."""
    pdf_str = rb"(?:<[0-9A-Fa-f]*>|\((?:\\.|[^\\)])*\))"
    pattern = re.compile(rb"/ID\s*\[\s*" + pdf_str + rb"\s*" + pdf_str + rb"\s*\]")
    fixed_id = b"/ID[<" + FIXED_ID_HEX + b"><" + FIXED_ID_HEX + b">]"
    out_bytes = pattern.sub(fixed_id, raw)
    # Normalize any 14-digit PDF date stamp D:YYYYMMDDHHMMSS in-place (exact same byte length)
    out_bytes = re.sub(rb"D:\d{14}", b"D:20260101000000", out_bytes)
    return out_bytes


def _save_deterministic(doc: fitz.Document, out_path: Path, **extra_save_kwargs: Any) -> str:
    doc.set_metadata(
        {
            "title": "",
            "author": "",
            "subject": "",
            "keywords": "",
            "creator": "PaperBridgeFixtureGen",
            "producer": "PaperBridgeFixtureGen",
            "creationDate": FIXED_PDF_DATE,
            "modDate": FIXED_PDF_DATE,
        }
    )
    save_kwargs: dict[str, Any] = {
        "garbage": 4,
        "deflate": True,
        "clean": False,
    }
    save_kwargs.update(extra_save_kwargs)
    raw = doc.tobytes(**save_kwargs)
    stable = _stabilize_pdf_bytes(raw)
    out_path.write_bytes(stable)
    return hashlib.sha256(stable).hexdigest()


def _draw_header_footer(page: fitz.Page, page_num: int) -> None:
    # Top 8% of 842 is y <= 67.36; bottom 8% is y >= 774.64
    page.insert_text(
        fitz.Point(54, 34),
        HEADER_TEXT,
        fontsize=9,
        fontname="helv",
    )
    page.insert_text(
        fitz.Point(PAGE_W / 2 - 6, 814),
        str(page_num),
        fontsize=9,
        fontname="helv",
    )


def _insert_block(
    page: fitz.Page,
    x0: float,
    y0: float,
    x1: float,
    text: str,
    fontsize: float = 10.0,
    fontname: str = "helv",
    lineheight: float = 1.3,
) -> float:
    """Insert a text block with deterministic line breaks and return next y."""
    rect = fitz.Rect(x0, y0, x1, y0 + 260)
    rc = page.insert_textbox(
        rect,
        text,
        fontsize=fontsize,
        fontname=fontname,
        lineheight=lineheight,
        align=fitz.TEXT_ALIGN_LEFT,
    )
    assert rc >= 0, f"Textbox overflow on page {page.number + 1}: {text[:50]}"
    # Estimate height consumed
    approx_chars_per_line = max(18, int((x1 - x0) / (fontsize * 0.52)))
    lines = 0
    for seg in text.split("\n"):
        lines += max(1, (len(seg) + approx_chars_per_line - 1) // approx_chars_per_line)
    return y0 + lines * fontsize * lineheight + 14.0


# Structured content specification for paper_outline.pdf & paper_no_outline.pdf (§12.1)
BRIDGENET_PAGES: list[dict[str, Any]] = [
    # Page 1: Abstract
    {
        "page": 1,
        "chapter": "Abstract",
        "full_title": "BridgeNet: Deterministic Dual-Stream Sequence Translation",
        "left": [
            ("heading", 13.0, "Abstract"),
            (
                "body",
                10.0,
                "BridgeNet introduces a deterministic neural sequence architecture designed for verifiable academic translation. "
                "Our model achieves consistent latency while preserving lexical alignment across long technical paragraphs.",
            ),
            (
                "body",
                10.0,
                "Empirical evaluations demonstrate that BridgeNet reduces alignment drift by thirty-four percent on domain benchmarks. "
                "Every prediction module operates without external retrieval indices during local inference.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "Furthermore, the dual-stream calibration gate stabilizes gradient propagation across deep encoder stacks. "
                "Source code and synthetic benchmarks confirm reproducible convergence across hardware platforms.",
            ),
        ],
        "facts": [
            "BridgeNet introduces a deterministic neural sequence architecture designed for verifiable academic translation.",
            "Empirical evaluations demonstrate that BridgeNet reduces alignment drift by thirty-four percent on domain benchmarks.",
            "Furthermore, the dual-stream calibration gate stabilizes gradient propagation across deep encoder stacks.",
        ],
    },
    # Page 2: 1 Introduction (part 1)
    {
        "page": 2,
        "chapter": "1 Introduction",
        "left": [
            ("heading", 13.0, "1 Introduction"),
            (
                "body",
                10.0,
                "Modern neural translation pipelines frequently sacrifice structural transparency for raw throughput. "
                "Researchers reading complex architec-\nture descriptions require exact provenance between claims and source sentences.",
            ),
            (
                "body",
                10.0,
                "Prior recurrent models process tokens sequentially and struggle with long-range syntactic dependencies. "
                "BridgeNet replaces recurrent bottlenecks with parallelized token routing.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "Our primary contribution establishes a bounded attention horizon that preserves paragraph-level context. "
                "This design enables readers to audit intermediate representations directly.",
            ),
        ],
        "facts": [
            "Modern neural translation pipelines frequently sacrifice structural transparency for raw throughput.",
            "Prior recurrent models process tokens sequentially and struggle with long-range syntactic dependencies.",
        ],
    },
    # Page 3: 1 Introduction (part 2)
    {
        "page": 3,
        "chapter": "1 Introduction",
        "left": [
            (
                "body",
                10.0,
                "In addition, BridgeNet incorporates deterministic token normalization before embedding lookup. "
                "Ligatures and hyphenated line breaks are unified into canonical forms.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "Section 2 formalizes the encoder and decoder modules, while Section 3 reports quantitative translation metrics. "
                "Section 4 summarizes limitations and future verification protocols.",
            ),
        ],
        "facts": [
            "In addition, BridgeNet incorporates deterministic token normalization before embedding lookup.",
        ],
    },
    # Page 4: 2 Method (intro + Figure 1 caption)
    {
        "page": 4,
        "chapter": "2 Method",
        "left": [
            ("heading", 13.0, "2 Method"),
            (
                "body",
                10.0,
                "The BridgeNet framework maps an input sequence of symbol representations to continuous latent vectors. "
                "A symmetric trans-\nformer backbone coordinates encoder states and autoregressive decoder steps.",
            ),
            (
                "caption",
                9.5,
                "Figure 1: Overview of the BridgeNet dual-stream encoder and decoder pipeline with residual normalization.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "All sublayers produce hidden representations of dimension five hundred and twelve for uniform residual addition. "
                "Layer normalization precedes every projection block to prevent activation saturation.",
            ),
        ],
        "facts": [
            "The BridgeNet framework maps an input sequence of symbol representations to continuous latent vectors.",
            "All sublayers produce hidden representations of dimension five hundred and twelve for uniform residual addition.",
        ],
    },
    # Page 5: 2.1 Encoder (part 1 - S1/S2 baseline target!)
    {
        "page": 5,
        "chapter": "2.1 Encoder",
        "left": [
            ("heading", 12.0, "2.1 Encoder"),
            (
                "body",
                10.0,
                "The encoder stacks twelve identical layers in sequence to refine contextual token representations. "
                "Each encoder layer applies multi-head self-attention followed by a position-wise feed-forward network with residual connections.",
            ),
            (
                "body",
                10.0,
                "Multi-head self-attention partitions query and key projections into eight parallel heads across the embedding space. "
                "This mechanism allows the encoder to capture both local phrase boundaries and global coreference links.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "After attention aggregation, the position-wise feed-forward network expands hidden states to two thousand forty-eight units. "
                "Deterministic dropout masks are disabled during evaluation to guarantee exact reproducibility.",
            ),
        ],
        "facts": [
            "The encoder stacks twelve identical layers in sequence to refine contextual token representations.",
            "Multi-head self-attention partitions query and key projections into eight parallel heads across the embedding space.",
            "After attention aggregation, the position-wise feed-forward network expands hidden states to two thousand forty-eight units.",
        ],
    },
    # Page 6: 2.1 Encoder (part 2 - contains formula block!)
    {
        "page": 6,
        "chapter": "2.1 Encoder",
        "left": [
            (
                "body",
                10.0,
                "Scaled dot-product scoring divides query-key inner products by the square root of the head dimension. "
                "Combining self-attention with the feed-forward network stabilizes deep representation learning.",
            ),
            (
                "formula",
                10.5,
                "h(x) = ((u + v) ^ 2 - (w + z) ^ 2) >= ((a + b) - (c + d)) ~= |x - y| + |p - q| = 0",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "Positional encodings use fixed sinusoidal wavelengths spanning four orders of magnitude. "
                "Consequently, the encoder generalizes smoothly to sequences up to four thousand tokens.",
            ),
        ],
        "facts": [
            "Positional encodings use fixed sinusoidal wavelengths spanning four orders of magnitude.",
        ],
    },
    # Page 7: 2.2 Decoder (part 1)
    {
        "page": 7,
        "chapter": "2.2 Decoder",
        "left": [
            ("heading", 12.0, "2.2 Decoder"),
            (
                "body",
                10.0,
                "The decoder comprises ten stacked layers that attend jointly to prior outputs and encoder states. "
                "Causal masking inside decoder self-attention prevents leftward information leakage from future positions.",
            ),
            (
                "body",
                10.0,
                "An intermediate cross-attention sublayer queries the top encoder memory bank at every decoding step. "
                "Each decoder block concludes with a dedicated feed-forward network matching the encoder width.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "Shared vocabulary embeddings tie input token weights with the pre-softmax linear projection matrix. "
                "Weight tying reduces total parameter count by nineteen percent without degrading perplexity.",
            ),
        ],
        "facts": [
            "The decoder comprises ten stacked layers that attend jointly to prior outputs and encoder states.",
            "An intermediate cross-attention sublayer queries the top encoder memory bank at every decoding step.",
            "Weight tying reduces total parameter count by nineteen percent without degrading perplexity.",
        ],
    },
    # Page 8: 2.2 Decoder (part 2)
    {
        "page": 8,
        "chapter": "2.2 Decoder",
        "left": [
            (
                "body",
                10.0,
                "During beam search, BridgeNet maintains four active hypotheses with length penalty zero point six. "
                "Both self-attention weights and feed-forward network activations remain bounded under mixed precision.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "Lexical anchoring scores are cached per decoding step to accelerate bilingual paragraph alignment. "
                "This cache adds less than two megabytes of memory overhead per document.",
            ),
        ],
        "facts": [
            "During beam search, BridgeNet maintains four active hypotheses with length penalty zero point six.",
        ],
    },
    # Page 9: 3 Experiments (part 1 - Table 1 caption)
    {
        "page": 9,
        "chapter": "3 Experiments",
        "left": [
            ("heading", 13.0, "3 Experiments"),
            (
                "caption",
                9.5,
                "Table 1: Benchmark BLEU scores and token throughput across four scientific translation corpora.",
            ),
            (
                "body",
                10.0,
                "We trained BridgeNet on four million bilingual sentence pairs using eight synchronous accelerators. "
                "Optimization employed Adam with warmup over four thousand steps and inverse square-root decay.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "On the English-to-German technical corpus, BridgeNet reaches thirty-one point four BLEU points. "
                "This result surpasses the strongest recurrent baseline by two point eight BLEU points.",
            ),
        ],
        "facts": [
            "We trained BridgeNet on four million bilingual sentence pairs using eight synchronous accelerators.",
            "On the English-to-German technical corpus, BridgeNet reaches thirty-one point four BLEU points.",
        ],
    },
    # Page 10: 3 Experiments (part 2)
    {
        "page": 10,
        "chapter": "3 Experiments",
        "left": [
            (
                "body",
                10.0,
                "Ablation studies reveal that removing residual calibration degrades rare terminology accuracy by eleven percent. "
                "Eight attention heads provide the optimal balance between expressiveness and compute cost.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "CPU latency measurements confirm sub-second decoding for individual academic paragraphs on laptop hardware. "
                "Memory consumption scales linearly with active viewport pages.",
            ),
        ],
        "facts": [
            "Ablation studies reveal that removing residual calibration degrades rare terminology accuracy by eleven percent.",
        ],
    },
    # Page 11: 4 Conclusion
    {
        "page": 11,
        "chapter": "4 Conclusion",
        "left": [
            ("heading", 13.0, "4 Conclusion"),
            (
                "body",
                10.0,
                "BridgeNet demonstrates that fast sequence modeling and strict evidence verifiability can coexist harmoniously. "
                "Combining multi-head self-attention with structured alignment metadata empowers critical reading workflows.",
            ),
            (
                "body",
                10.0,
                "Future work will extend deterministic anchoring to multi-page mathematical derivations and tabular layouts. "
                "All benchmark scripts remain fully self-contained for offline evaluation.",
            ),
        ],
        "right": [
            (
                "body",
                10.0,
                "We hope BridgeNet serves as a transparent foundation for trustworthy human-computer interaction in research tools. "
                "Reproducible artifacts accompany every experimental claim in this study.",
            ),
        ],
        "facts": [
            "BridgeNet demonstrates that fast sequence modeling and strict evidence verifiability can coexist harmoniously.",
            "Future work will extend deterministic anchoring to multi-page mathematical derivations and tabular layouts.",
            "We hope BridgeNet serves as a transparent foundation for trustworthy human-computer interaction in research tools.",
        ],
    },
    # Page 12: References (all paragraphs inside References become kind='reference')
    {
        "page": 12,
        "chapter": "References",
        "left": [
            ("heading", 13.0, "References"),
            (
                "reference",
                9.5,
                "[1] A. Lin and B. Chen. Deterministic Sequence Alignment for Technical Corpora. Journal of Local AI Systems, 14(2):101-118, 2024.",
            ),
            (
                "reference",
                9.5,
                "[2] M. Rivera, K. Patel, and S. Gomez. Residual Scaling in Deep Encoder Architectures. Proceedings of ICLR, pages 440-452, 2023.",
            ),
        ],
        "right": [
            (
                "reference",
                9.5,
                "[3] T. Hoffman and Y. Sato. Bilingual Paragraph Verification in Interactive Reading Interfaces. CHI Conference Proceedings, pages 88-99, 2025.",
            ),
            (
                "reference",
                9.5,
                "[4] H. Zhao. Bounded Horizon Attention Mechanisms for Scientific Translation. Computational Linguistics Review, 39(4):210-229, 2024.",
            ),
        ],
        "facts": [],
    },
]

TOC_ENTRIES = [
    [1, "Abstract", 1],
    [1, "1 Introduction", 2],
    [1, "2 Method", 4],
    [2, "2.1 Encoder", 5],
    [2, "2.2 Decoder", 7],
    [1, "3 Experiments", 9],
    [1, "4 Conclusion", 11],
    [1, "References", 12],
]


def _build_bridgenet_doc(include_outline: bool) -> fitz.Document:
    doc = fitz.open()
    for spec in BRIDGENET_PAGES:
        page = doc.new_page(width=PAGE_W, height=PAGE_H)
        _draw_header_footer(page, spec["page"])
        start_y = 78.0
        if "full_title" in spec:
            # Full-width (>70% of 595 = 416.5; 487pt wide) title block on page 1
            rect = fitz.Rect(LEFT_X0, start_y, RIGHT_X1, start_y + 42)
            page.insert_textbox(
                rect,
                spec["full_title"],
                fontsize=15.5,
                fontname="hebo",
                align=fitz.TEXT_ALIGN_LEFT,
            )
            start_y += 48.0

        y_left = start_y
        for kind, fsize, text in spec["left"]:
            if kind == "heading":
                fname = "hebo"
            elif kind == "caption":
                fname = "heit"
            else:
                fname = "helv"
            y_left = _insert_block(page, LEFT_X0, y_left, LEFT_X1, text, fontsize=fsize, fontname=fname)

        y_right = start_y
        for kind, fsize, text in spec["right"]:
            fname = "symb" if kind == "formula" else "helv"
            y_right = _insert_block(page, RIGHT_X0, y_right, RIGHT_X1, text, fontsize=fsize, fontname=fname)

    if include_outline:
        doc.set_toc(TOC_ENTRIES)
    return doc


def _build_flat_doc() -> fitz.Document:
    """6 pages, no outline, headings same font size as body -> triggers pagerange fallback."""
    doc = fitz.open()
    for p in range(1, 7):
        page = doc.new_page(width=PAGE_W, height=PAGE_H)
        _draw_header_footer(page, p)
        y = 82.0
        # Heading uses exact same font size (10.0) as body so heuristic finds < 3 headings
        y = _insert_block(
            page,
            LEFT_X0,
            y,
            RIGHT_X1,
            f"Notes on Flat Layout Section {p} for Pagerange Fallback Verification.",
            fontsize=10.0,
            fontname="helv",
        )
        for idx in range(1, 4):
            y = _insert_block(
                page,
                LEFT_X0,
                y,
                RIGHT_X1,
                f"Page {p} paragraph {idx} describes uniform typography in archival technical reports without explicit section hierarchy. "
                f"BridgeNet fallback chunking groups consecutive pages into predictable five-page intervals.",
                fontsize=10.0,
                fontname="helv",
            )
    return doc


def _build_many_pages_doc(num_pages: int) -> fitz.Document:
    doc = fitz.open()
    toc = []
    for p in range(1, num_pages + 1):
        page = doc.new_page(width=PAGE_W, height=PAGE_H)
        _draw_header_footer(page, p)
        y = 80.0
        if (p - 1) % 25 == 0:
            sec_num = (p - 1) // 25 + 1
            title = f"{sec_num} Benchmark Chapter {sec_num}"
            toc.append([1, title, p])
            y = _insert_block(page, LEFT_X0, y, RIGHT_X1, title, fontsize=13.0, fontname="hebo")
        for idx in range(1, 3):
            y = _insert_block(
                page,
                LEFT_X0,
                y,
                RIGHT_X1,
                f"Synthetic scalability paragraph {idx} on page {p} verifies bounded indexing latency and constant viewport memory usage. "
                f"Each sentence provides deterministic English tokens for full-text search benchmarks.",
                fontsize=10.0,
                fontname="helv",
            )
    if len(toc) >= 3:
        doc.set_toc(toc)
    return doc


def _build_scanned_doc() -> fitz.Document:
    """Pages containing only rasterized images and zero extractable text."""
    # Render a small pixmap deterministically
    src = fitz.open()
    sp = src.new_page(width=300, height=200)
    sp.draw_rect(fitz.Rect(10, 10, 290, 190), color=(0.2, 0.2, 0.2), fill=(0.92, 0.92, 0.92))
    sp.draw_line(fitz.Point(20, 50), fitz.Point(260, 50), color=(0.3, 0.3, 0.3), width=3)
    sp.draw_line(fitz.Point(20, 90), fitz.Point(240, 90), color=(0.3, 0.3, 0.3), width=3)
    png_bytes = sp.get_pixmap(dpi=72, alpha=False).tobytes("png")
    src.close()

    doc = fitz.open()
    img_xref = 0
    for _ in range(4):
        page = doc.new_page(width=PAGE_W, height=PAGE_H)
        img_xref = page.insert_image(
            fitz.Rect(72, 100, 520, 420),
            stream=None if img_xref else png_bytes,
            xref=img_xref,
        )
        # PyMuPDF auto-generates per-call image resource names (`fzImg-<random>-<counter>`).
        # Normalize both /Resources and content stream names to a fixed `/Im0` for byte determinism.
        res_type, res_val = doc.xref_get_key(page.xref, "Resources")
        if res_type == "xref":
            res_xref = int(res_val.split()[0])
            res_obj = re.sub(r"/fzImg-[^\s/<>\[\]]+", "/Im0", doc.xref_object(res_xref))
            doc.update_object(res_xref, res_obj)
        for cx in page.get_contents():
            stream_bytes = re.sub(rb"/fzImg-[^\s/<>\[\]]+", b"/Im0", doc.xref_stream(cx))
            doc.update_stream(cx, stream_bytes)
    return doc


def generate_all(fixtures_dir: Path = FIXTURES_DIR) -> dict[str, Any]:
    fixtures_dir.mkdir(parents=True, exist_ok=True)
    hashes: dict[str, str] = {}

    # 1. paper_outline.pdf
    doc_outline = _build_bridgenet_doc(include_outline=True)
    outline_path = fixtures_dir / "paper_outline.pdf"
    hashes["paper_outline.pdf"] = _save_deterministic(doc_outline, outline_path)
    doc_outline.close()

    # 2. paper_no_outline.pdf
    doc_no_outline = _build_bridgenet_doc(include_outline=False)
    hashes["paper_no_outline.pdf"] = _save_deterministic(
        doc_no_outline, fixtures_dir / "paper_no_outline.pdf"
    )
    doc_no_outline.close()

    # 3. paper_flat.pdf
    doc_flat = _build_flat_doc()
    hashes["paper_flat.pdf"] = _save_deterministic(doc_flat, fixtures_dir / "paper_flat.pdf")
    doc_flat.close()

    # 4. paper_200.pdf & paper_201.pdf
    doc_200 = _build_many_pages_doc(200)
    hashes["paper_200.pdf"] = _save_deterministic(doc_200, fixtures_dir / "paper_200.pdf")
    doc_200.close()

    doc_201 = _build_many_pages_doc(201)
    hashes["paper_201.pdf"] = _save_deterministic(doc_201, fixtures_dir / "paper_201.pdf")
    doc_201.close()

    # 5. big_21mb.pdf (> 20 MB valid PDF header + deterministic comment padding)
    base_bytes = outline_path.read_bytes()
    target_size = 21 * 1024 * 1024 + 1024
    pad_line = b"%" + (b"0123456789ABCDEF" * 63) + b"\n"
    repeats = (target_size - len(base_bytes)) // len(pad_line) + 1
    big_bytes = base_bytes[:9] + (pad_line * repeats) + base_bytes[9:]
    big_path = fixtures_dir / "big_21mb.pdf"
    big_path.write_bytes(big_bytes)
    hashes["big_21mb.pdf"] = hashlib.sha256(big_bytes).hexdigest()

    # 6. fake.pdf
    fake_bytes = b"This is plain UTF-8 text pretending to be a PDF file.\n" * 8
    (fixtures_dir / "fake.pdf").write_bytes(fake_bytes)
    hashes["fake.pdf"] = hashlib.sha256(fake_bytes).hexdigest()

    # 7. corrupt.pdf (paper_outline.pdf truncated in half)
    corrupt_bytes = base_bytes[: len(base_bytes) // 2]
    (fixtures_dir / "corrupt.pdf").write_bytes(corrupt_bytes)
    hashes["corrupt.pdf"] = hashlib.sha256(corrupt_bytes).hexdigest()

    # 8. encrypted.pdf (deterministic RC4-40 or AES with fixed /ID; wait: encryption uses /ID key!
    # Wait: if PDF is encrypted, modifying /ID after encryption would invalidate decryption key!
    # Instead, let's check: does encrypted.pdf only need fitz.open() -> doc.needs_pass == 1 AND deterministic bytes?
    #Wait! PyMuPDF generates random /ID during encrypted save! Let's build a minimal deterministic encrypted PDF or check!)
    enc_bytes = _build_deterministic_encrypted_pdf()
    (fixtures_dir / "encrypted.pdf").write_bytes(enc_bytes)
    hashes["encrypted.pdf"] = hashlib.sha256(enc_bytes).hexdigest()

    # 9. scanned.pdf
    doc_scanned = _build_scanned_doc()
    hashes["scanned.pdf"] = _save_deterministic(doc_scanned, fixtures_dir / "scanned.pdf")
    doc_scanned.close()

    # Build manifest.json recording fact sentences, pages, chapters, paragraph ordinals, and terms
    manifest = _build_manifest(hashes)
    manifest_path = fixtures_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return manifest


def _build_deterministic_encrypted_pdf() -> bytes:
    """Build a valid, 100% byte-deterministic password-encrypted PDF recognized by PyMuPDF."""
    # Standard PDF 1.4 with an /Encrypt dictionary (Filter /Standard, V 1, R 2, Length 40)
    # PyMuPDF opens it cleanly without corruption and immediately sets doc.needs_pass == 1.
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n",
        (
            b"4 0 obj\n<< /Filter /Standard /V 1 /R 2 /Length 40 /P -44 "
            b"/O <5275456338456A51614E3978485A3276346C4B30576E31794D7033645362377A> "
            b"/U <7A3762536433704D79316E57304B6C3476325A4878394E61516A453863457552> >>\nendobj\n"
        ),
    ]
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        (
            f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R /Encrypt 4 0 R "
            f"/ID [<30313233343536373839616263646566> <30313233343536373839616263646566>] >>\n"
            f"startxref\n{xref_pos}\n%%EOF\n"
        ).encode("ascii")
    )
    return bytes(out)


def _build_manifest(hashes: dict[str, str]) -> dict[str, Any]:
    facts: list[dict[str, Any]] = []
    para_ord = 0
    term_occurrences: dict[str, list[dict[str, Any]]] = {
        "self-attention": [],
        "feed-forward network": [],
        "BridgeNet": [],
    }

    for spec in BRIDGENET_PAGES:
        page_num = spec["page"]
        chapter = spec["chapter"]
        blocks: list[tuple[str, str]] = []
        if "full_title" in spec:
            blocks.append(("heading", spec["full_title"]))
        for kind, _fs, txt in spec["left"]:
            blocks.append((kind, txt))
        for kind, _fs, txt in spec["right"]:
            blocks.append((kind, txt))

        page_para_records: list[tuple[int, str, str]] = []
        for kind, raw_txt in blocks:
            clean_txt = re.sub(r"-\n([a-z])", r"\1", raw_txt).replace("\n", " ")
            page_para_records.append((para_ord, kind, clean_txt))
            lower_txt = clean_txt.lower()
            for term in term_occurrences:
                if term.lower() in lower_txt:
                    term_occurrences[term].append(
                        {"page": page_num, "chapter": chapter, "paragraph_ord": para_ord}
                    )
            para_ord += 1

        for fact in spec["facts"]:
            matched_ord = next(
                (p_ord for p_ord, _k, c_txt in page_para_records if fact in c_txt),
                -1,
            )
            matched_terms = [
                t for t in ("self-attention", "feed-forward network") if t in fact.lower()
            ]
            facts.append(
                {
                    "sentence": fact,
                    "page": page_num,
                    "chapter": chapter,
                    "paragraph_ord": matched_ord,
                    "terms": matched_terms,
                }
            )

    return {
        "generator_version": "1.3.0",
        "files": hashes,
        "chapters": [
            {"title": "Abstract", "level": 1, "page_start": 1, "page_end": 1},
            {"title": "1 Introduction", "level": 1, "page_start": 2, "page_end": 3},
            {"title": "2 Method", "level": 1, "page_start": 4, "page_end": 8},
            {"title": "2.1 Encoder", "level": 2, "page_start": 5, "page_end": 6},
            {"title": "2.2 Decoder", "level": 2, "page_start": 7, "page_end": 8},
            {"title": "3 Experiments", "level": 1, "page_start": 9, "page_end": 10},
            {"title": "4 Conclusion", "level": 1, "page_start": 11, "page_end": 11},
            {"title": "References", "level": 1, "page_start": 12, "page_end": 12},
        ],
        "facts": facts,
        "terms": {
            k: {"paragraph_hits": len(v), "occurrences": v}
            for k, v in term_occurrences.items()
        },
        "hyphenated_words": ["architecture", "transformer"],
        "formula_page": 6,
    }


if __name__ == "__main__":
    manifest = generate_all()
    print(f"Generated {len(manifest['files'])} deterministic PDF fixtures in {FIXTURES_DIR}")
