from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable

_LIGATURES = {
    "ﬁ": "fi",
    "ﬂ": "fl",
    "ﬀ": "ff",
    "ﬃ": "ffi",
    "ﬄ": "ffl",
    "\u00ad": "",
}
_QUOTES = str.maketrans(
    {
        "“": '"',
        "”": '"',
        "‘": "'",
        "’": "'",
        "–": "-",
        "—": "-",
        "−": "-",
    }
)
_SPACE_RE = re.compile(r"\s+")


def normalize_text(value: str) -> str:
    value = unicodedata.normalize("NFKC", value)
    for old, new in _LIGATURES.items():
        value = value.replace(old, new)
    value = value.translate(_QUOTES)
    return _SPACE_RE.sub(" ", value).strip().lower()


def normalize_with_map(value: str) -> tuple[str, list[int]]:
    out: list[str] = []
    mapping: list[int] = []
    pending_space = False
    for index, char in enumerate(value):
        if char in _LIGATURES:
            expanded = _LIGATURES[char]
            for part in expanded:
                out.append(part)
                mapping.append(index)
            continue
        normalized = unicodedata.normalize("NFKC", char).translate(_QUOTES)
        if normalized.isspace():
            pending_space = bool(out)
            continue
        if pending_space:
            out.append(" ")
            mapping.append(index)
            pending_space = False
        for part in normalized:
            out.append(part.lower())
            mapping.append(index)
    while out and out[-1] == " ":
        out.pop()
        mapping.pop()
    return "".join(out), mapping


def map_normalized_span(text: str, start: int, end: int) -> tuple[int, int] | None:
    normalized, mapping = normalize_with_map(text)
    if start < 0 or end > len(normalized) or start >= end:
        return None
    original_start = mapping[start]
    original_end = mapping[end - 1] + 1
    while original_end < len(text) and text[original_end].isspace() and end < len(normalized):
        if normalized[end : end + 1] != " ":
            break
        original_end += 1
    return original_start, original_end


def fold_lines(lines: Iterable[str]) -> str:
    value = ""
    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        if value.endswith("-") and line[:1].islower():
            value = value[:-1] + line
        else:
            value = f"{value} {line}" if value else line
    return _SPACE_RE.sub(" ", value).strip()


def quote_matches_page(text: str, paragraphs: list[dict]) -> bool:
    query = normalize_text(text)
    return any(query in item["norm_text"] for item in paragraphs)
