from __future__ import annotations

import re
import uuid
from collections.abc import Iterable
from typing import Any

import fitz


def _new_id() -> str:
    return uuid.uuid4().hex


def _outline(doc: fitz.Document) -> list[dict[str, Any]]:
    entries = doc.get_toc(simple=True)
    if len(entries) < 3:
        return []
    chapters: list[dict[str, Any]] = []
    stack: list[tuple[int, str]] = []
    for index, (level, title, page) in enumerate(entries):
        while stack and stack[-1][0] >= level:
            stack.pop()
        parent_id = stack[-1][1] if stack else None
        chapter_id = _new_id()
        stack.append((level, chapter_id))
        chapters.append(
            {
                "id": chapter_id,
                "parent_id": parent_id,
                "title": title.strip(),
                "level": level,
                "ord": index,
                "page_start": max(1, int(page)),
                "page_end": max(1, int(page)),
                "source": "outline",
            }
        )
    for index, chapter in enumerate(chapters):
        later = next(
            (
                item["page_start"]
                for item in chapters[index + 1 :]
                if item["level"] <= chapter["level"]
            ),
            doc.page_count + 1,
        )
        chapter["page_end"] = max(chapter["page_start"], min(doc.page_count, later - 1))
    return chapters


def _heuristic(paragraphs: list[dict[str, Any]], page_count: int) -> list[dict[str, Any]]:
    headings = [
        item
        for item in paragraphs
        if item["kind"] == "heading" and len(item["text"]) < 120
    ]
    if len(headings) < 3:
        return []
    numbered = re.compile(r"^(\d+(?:\.\d+)*)\s+\S")
    chapters: list[dict[str, Any]] = []
    stack: list[tuple[int, str]] = []
    for index, heading in enumerate(headings):
        title = heading["text"]
        match = numbered.match(title)
        level = len(match.group(1).split(".")) if match else 1
        while stack and stack[-1][0] >= level:
            stack.pop()
        parent_id = stack[-1][1] if stack else None
        chapter_id = _new_id()
        stack.append((level, chapter_id))
        chapters.append(
            {
                "id": chapter_id,
                "parent_id": parent_id,
                "title": title,
                "level": level,
                "ord": index,
                "page_start": heading["page"],
                "page_end": heading["page"],
                "source": "heuristic",
            }
        )
    for index, chapter in enumerate(chapters):
        later = next(
            (
                item["page_start"]
                for item in chapters[index + 1 :]
                if item["level"] <= chapter["level"]
            ),
            page_count + 1,
        )
        chapter["page_end"] = max(chapter["page_start"], min(page_count, later - 1))
    return chapters


def _pagerange(page_count: int) -> list[dict[str, Any]]:
    chapters = []
    for index, start in enumerate(range(1, page_count + 1, 5)):
        end = min(page_count, start + 4)
        chapters.append(
            {
                "id": _new_id(),
                "parent_id": None,
                "title": f"第 {start}–{end} 页",
                "level": 1,
                "ord": index,
                "page_start": start,
                "page_end": end,
                "source": "pagerange",
            }
        )
    return chapters


def build_chapters(
    doc: fitz.Document,
    paragraphs: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    chapters = _outline(doc) or _heuristic(paragraphs, doc.page_count) or _pagerange(doc.page_count)
    if chapters and chapters[0]["page_start"] > 1:
        chapters.insert(
            0,
            {
                "id": _new_id(),
                "parent_id": None,
                "title": "前言",
                "level": 1,
                "ord": -1,
                "page_start": 1,
                "page_end": chapters[0]["page_start"] - 1,
                "source": chapters[0]["source"],
            },
        )
        for chapter in chapters[1:]:
            chapter["ord"] += 1
    return chapters


def assign_chapter(chapter: dict[str, Any], chapters: list[dict[str, Any]]) -> str:
    page = chapter["page"]
    candidates = [item for item in chapters if item["page_start"] <= page]
    return max(candidates, key=lambda item: (item["page_start"], item["level"]))["id"]


def chapter_with_children(chapter_id: str, chapters: list[dict[str, Any]]) -> set[str]:
    result = {chapter_id}
    changed = True
    while changed:
        changed = False
        for chapter in chapters:
            if chapter["parent_id"] in result and chapter["id"] not in result:
                result.add(chapter["id"])
                changed = True
    return result


def scope_chapter_ids(chapter_id: str, rows: Iterable[dict[str, Any]]) -> set[str]:
    return chapter_with_children(chapter_id, list(rows))
