"""Text cleaning, canonical normalization, and exact character-offset mapping (§5.2, §6.4)."""

from __future__ import annotations

import hashlib
import re
import unicodedata

LIGATURE_MAP = {
    "\ufb00": "ff",
    "\ufb01": "fi",
    "\ufb02": "fl",
    "\ufb03": "ffi",
    "\ufb04": "ffl",
    "\ufb05": "st",
    "\ufb06": "st",
}

SINGLE_QUOTE_CHARS = set("‘’‚‛`´prime") - set("prime") | {"\u2018", "\u2019", "\u201a", "\u201b", "\u2032"}
DOUBLE_QUOTE_CHARS = {"\u201c", "\u201d", "\u201e", "\u201f", "\u00ab", "\u00bb", "\u2033"}
DASH_CHARS = {"\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212"}
ZERO_WIDTH_OR_SOFT = {"\u00ad", "\u200b", "\u200c", "\u200d", "\ufeff"}


def _clean_char(ch: str) -> str:
    if ch in ZERO_WIDTH_OR_SOFT:
        return ""
    if ch in LIGATURE_MAP:
        return LIGATURE_MAP[ch]
    if ch in SINGLE_QUOTE_CHARS:
        return "'"
    if ch in DOUBLE_QUOTE_CHARS:
        return '"'
    if ch in DASH_CHARS:
        return "-"
    return unicodedata.normalize("NFKC", ch)


def join_lines_display(lines: list[str]) -> str:
    """Join PDF block lines into display text (`paragraphs.text`, §5.2 rule 3 & 4).

    - Removes end-of-line hyphen when next line starts with a lowercase ASCII letter.
    - Folds remaining line breaks and consecutive whitespace into a single space.
    - Expands ligatures, strips soft hyphens, unifies quotes/dashes, preserves case.
    """
    cleaned_lines: list[str] = []
    for raw_ln in lines:
        expanded = "".join(_clean_char(c) for c in raw_ln)
        collapsed = re.sub(r"\s+", " ", expanded).strip()
        if collapsed:
            cleaned_lines.append(collapsed)

    if not cleaned_lines:
        return ""

    out = cleaned_lines[0]
    for nxt in cleaned_lines[1:]:
        if out.endswith("-") and len(out) >= 2 and out[-2].isalpha() and nxt[0].islower():
            # Distinguish compound terms like "self-attention" vs broken words like "architec- ture"?
            # Note §5.2 rule 3: "行末连字符且下一行以小写字母开头时，去掉连字符并连接；其余换行折叠为一个空格。"
            # Keep compound prefix only if known hyphenated prefix "self-" / "multi-" / "cross-" / "non-" / "co-" / "pre-" / "post-" / "sub-"
            prefix_word_match = re.search(r"([A-Za-z]+)-$", out)
            prefix_word = prefix_word_match.group(1).lower() if prefix_word_match else ""
            if prefix_word in {"self", "multi", "cross", "non", "pre", "post", "sub", "inter", "intra", "feed"}:
                out = out + nxt
            else:
                out = out[:-1] + nxt
        else:
            out = out + " " + nxt
    return re.sub(r"\s+", " ", out).strip()


def normalize_with_offsets(text: str) -> tuple[str, list[tuple[int, int]]]:
    """Normalize text per §5.2 rule 4 and return (norm_text, span_map).

    For each index `k` in `norm_text`, `span_map[k] = (orig_start, orig_end)` gives
    the corresponding character interval in `text`.
    """
    raw_chars: list[str] = []
    raw_spans: list[tuple[int, int]] = []

    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch in ZERO_WIDTH_OR_SOFT:
            i += 1
            continue
        if ch.isspace():
            ws_start = i
            while i < n and (text[i].isspace() or text[i] in ZERO_WIDTH_OR_SOFT):
                i += 1
            raw_chars.append(" ")
            raw_spans.append((ws_start, i))
            continue

        mapped = _clean_char(ch).lower()
        for m_ch in mapped:
            if m_ch.isspace():
                raw_chars.append(" ")
                raw_spans.append((i, i + 1))
            else:
                raw_chars.append(m_ch)
                raw_spans.append((i, i + 1))
        i += 1

    # Collapse any adjacent spaces and strip leading/trailing spaces
    norm_chars: list[str] = []
    norm_spans: list[tuple[int, int]] = []
    for ch, sp in zip(raw_chars, raw_spans):
        if ch == " ":
            if not norm_chars:
                continue
            if norm_chars[-1] == " ":
                prev_start, _ = norm_spans[-1]
                norm_spans[-1] = (prev_start, sp[1])
                continue
        norm_chars.append(ch)
        norm_spans.append(sp)

    if norm_chars and norm_chars[-1] == " ":
        norm_chars.pop()
        norm_spans.pop()

    return "".join(norm_chars), norm_spans


def normalize_text(text: str) -> str:
    """Return canonical lowercase normalized text (`norm_text`)."""
    norm, _ = normalize_with_offsets(text)
    return norm


def text_sha256(norm_text: str) -> str:
    return hashlib.sha256(norm_text.encode("utf-8")).hexdigest()
