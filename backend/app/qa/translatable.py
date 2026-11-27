"""Heuristics to skip non-translatable PDF blocks (formulas, charts, tables, URLs, emails, authors)
and sanitize LLM translation output from unwanted meta-commentary."""

from __future__ import annotations

import re

# Recognized short academic section titles that SHOULD be translated even if 1-2 words
_SECTION_HEADING_RE = re.compile(
    r"^(?:(?:\d+(?:\.\d+)*|[A-Z](?:\.\d+)*)\s+)?"
    r"(?:abstract|introduction|background|related work|method|methods|methodology|"
    r"model|model architecture|architecture|encoder|decoder|attention|experiments?|"
    r"results?|evaluation|discussion|analysis|ablation|limitations?|conclusion|conclusions|"
    r"future work|acknowledgments?|acknowledgements?|appendix|training|setup|overview|"
    r"problem formulation|preliminaries|implementation|datasets?|benchmarks?)\b",
    re.IGNORECASE,
)

_URL_OR_EMAIL_RE = re.compile(
    r"(?:https?://\S+|www\.\S+|[\w.+-]+@[\w-]+\.[\w.-]+|\barxiv:\s*\d{4}\.\d+|\bdoi:\s*\S+|\bgithub\.com/\S+)",
    re.IGNORECASE,
)

_MATH_SYMBOL_RE = re.compile(r"[=∑∫∏≈≠≤≥∈∉∀∃ℝℕℤ→←↔±×÷√∞∂∇λμσθφψωαβγδ^_|<>~]")
_AUTHOR_MARK_RE = re.compile(r"[*∗†‡§¶]")
_DATE_LINE_RE = re.compile(
    r"^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}$",
    re.IGNORECASE,
)
_AFFILIATION_RE = re.compile(
    r"\b(?:university|institute|department|college|school of|laboratory|lab\b|"
    r"google brain|google research|deepmind|openai|microsoft research|meta ai|facebook ai|"
    r"stanford|mit\b|berkeley|cmu\b|eth zurich|toronto|oxford|cambridge)\b",
    re.IGNORECASE,
)
_FIGURE_TABLE_CAPTION_RE = re.compile(
    r"^(?:fig(?:ure)?\.?\s*\d+|table\s*\d+|algorithm\s*\d+)\s*[:.]",
    re.IGNORECASE,
)

# LLM meta-commentary / refusal patterns to strip or reject
_META_NOTE_TAIL_RE = re.compile(
    r"(?:\s*\n+\s*|\s*)(?:（(?:说明|注|备注|提示|注意|译注)[：:][^）]{0,240}）"
    r"|\((?:Note|Explanation|说明|注|备注)[：:][^)]{0,240}\))\s*$",
    re.IGNORECASE,
)
_META_LINE_TAIL_RE = re.compile(
    r"\n+\s*(?:说明|注|备注|提示)[：:][^\n]{0,240}\s*$",
    re.IGNORECASE,
)
_REFUSAL_PHRASES = (
    "您提供的待翻译内容",
    "提供的待翻译内容",
    "此处仅提供了",
    "没有可供翻译的正文",
    "未包含需要翻译的正文",
    "未提供需要翻译的正文",
    "消息中只包含",
    "你只提供了署名",
    "您只提供了署名",
    "所提供的文本仅为",
    "请提供需要翻译",
    "请把该段落",
    "按惯例保留原文",
    "无需翻译",
)


def _english_words(text: str) -> list[str]:
    return re.findall(r"[A-Za-z]{2,}", text)


def _prose_words(text: str) -> list[str]:
    """Words of >= 3 ASCII letters excluding URLs/emails and common math/code tokens."""
    stripped = _URL_OR_EMAIL_RE.sub(" ", text)
    words = re.findall(r"[A-Za-z]{3,}", stripped)
    return [w for w in words if w.lower() not in {"sin", "cos", "exp", "log", "max", "min", "arg", "dim", "mod"}]


def should_skip_translation(
    text: str,
    kind: str = "body",
    page: int = 1,
    has_formula: bool = False,
) -> bool:
    """Return True if a PDF block should NOT be translated (formulas, charts, tables, URLs, emails, authors)."""
    cleaned = " ".join(text.split()).strip()
    if not cleaned:
        return True

    # 1) References & standalone formula blocks
    if kind in ("reference", "formula"):
        return True

    # 2) Pure arXiv vertical stamps / page numbers / single tokens
    if len(cleaned) <= 2:
        return True
    if re.fullmatch(r"[\d\s.,;:()\[\]{}\-+/=%*∗†‡§•·|]+", cleaned):
        return True

    # Preserve genuine section headings (e.g. "Abstract", "1 Introduction", "2.1 Encoder", "3 Model Architecture")
    if kind == "heading" and _SECTION_HEADING_RE.match(cleaned):
        return False

    # 3) URLs, emails, DOIs, arXiv IDs without surrounding prose sentences
    prose = _prose_words(cleaned)
    if _URL_OR_EMAIL_RE.search(cleaned):
        if len(prose) < 8 or not re.search(r"[.!?]\s+[A-Z]", cleaned):
            return True

    # 4) Standalone date lines
    if _DATE_LINE_RE.match(cleaned):
        return True

    # 5) Author names, affiliations & email lines (especially on page 1, or marked with *, †, ‡)
    has_sentence_structure = len(prose) >= 12 and bool(re.search(r"[.!?](?:\s|$)", cleaned))
    if not has_sentence_structure:
        if _AUTHOR_MARK_RE.search(cleaned) and len(prose) < 10:
            return True
        if page == 1 and _AFFILIATION_RE.search(cleaned) and len(prose) < 10:
            return True
        # Page-1 short capitalized author name lines (2-4 capitalized words, no verbs/punctuation)
        if page == 1 and kind != "heading" and len(prose) <= 4 and not _FIGURE_TABLE_CAPTION_RE.match(cleaned):
            tokens = cleaned.split()
            if 1 <= len(tokens) <= 5 and all(re.match(r"^[A-Z][\w.\-∗*†‡]*$", t) for t in tokens):
                return True

    # 6) Pure equations, algorithm lines, and formula-heavy blocks
    non_ws = re.sub(r"\s+", "", cleaned)
    non_ws_len = max(1, len(non_ws))
    alpha_count = sum(1 for c in non_ws if c.isascii() and c.isalpha())
    digit_count = sum(1 for c in non_ws if c.isdigit())
    math_count = len(_MATH_SYMBOL_RE.findall(non_ws))

    if has_formula:
        # Keep prose paragraphs that merely mention an inline formula, skip pure formula blocks
        if len(prose) < 7 or (math_count / non_ws_len) >= 0.14 or (alpha_count / non_ws_len) < 0.45:
            return True

    if math_count >= 3 and (math_count / non_ws_len) >= 0.15 and len(prose) < 6:
        return True

    # 7) Tables, charts, metrics, complexity rows, and short diagram labels
    # High digit/symbol ratio -> numeric table row or chart axis ticks
    if digit_count >= 3 and (digit_count / non_ws_len) >= 0.30 and len(prose) < 6:
        return True
    if (alpha_count / non_ws_len) < 0.40 and len(prose) < 5:
        return True

    # Short non-heading labels inside diagrams/tables (e.g. "Add & Norm", "Multi-Head Attention", "Layer Type", "O(n² · d)")
    if kind != "heading" and not _FIGURE_TABLE_CAPTION_RE.match(cleaned):
        eng_words = _english_words(cleaned)
        if len(eng_words) <= 3 and not re.search(r"[.!?]$", cleaned):
            return True

    # Algorithm pseudo-code lines (e.g. "1: Load Q_i, O_i from HBM...", "for 1 <= j <= T_c do", "end for")
    if re.match(r"^(?:\d+:\s*)?(?:for|while|if|else|end\s+for|end\s+if|return|require:|ensure:)\b", cleaned, re.IGNORECASE):
        return True

    return False


def clean_translation_output(source_text: str, translated_text: str) -> str | None:
    """Strip unwanted LLM meta-commentary; return None if the output is a refusal/complaint rather than a translation."""
    out = (translated_text or "").strip()
    if not out:
        return None

    # Remove trailing parenthetical / line explanations added by chatty LLMs
    prev = None
    while prev != out:
        prev = out
        out = _META_NOTE_TAIL_RE.sub("", out).strip()
        out = _META_LINE_TAIL_RE.sub("", out).strip()

    if not out:
        return None

    # If the remaining text is still primarily an LLM complaint/refusal about input being short/author/etc., drop it
    for phrase in _REFUSAL_PHRASES:
        if phrase in out:
            return None

    # If the model echoed the original text almost verbatim with no Chinese characters, no need to overlay
    has_cjk = any("\u4e00" <= ch <= "\u9fff" for ch in out)
    if not has_cjk and out.strip().lower() == source_text.strip().lower():
        return None

    return out
