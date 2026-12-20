"""Exercise scoped retrieval on rows from the existing import schema."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.clock import now
from app.db import Database
from app.models.mock import MockAdapter
from app.pdf.normalize import normalize_text, text_sha256
from app.qa.retriever import MAX_CHARS_PER_PASSAGE, MAX_PASSAGES
from tests.helpers import make_test_app, wait_for_job

PAPER = "synthetic-paper"
PARAGRAPHS = [
    (
        "permission",
        "preface",
        1,
        "body",
        "Provided proper attribution is given, permission to reproduce these tables is granted.",
    ),
    (
        "authors",
        "preface",
        1,
        "body",
        "Authors: Ada Example and Lin Sample are listed as authors on this manuscript.",
    ),
    *[
        (f"contact-{i}", "preface", 1, "body", f"Research Lab member{i}@example.invalid")
        for i in range(12)
    ],
    ("abstract-title", "preface", 1, "heading", "Abstract"),
    (
        "abstract",
        "preface",
        1,
        "body",
        "We test whether small rain gardens reduce runoff after summer storms.",
    ),
    (
        "contribution",
        "preface",
        1,
        "body",
        "∗Equal contribution. Both authors discussed procedures and wrote this synthetic manuscript.",
    ),
    ("venue", "preface", 1, "body", "12th Conference on Simulated Studies, Fictional City, 2025."),
    ("contributions-title", "preface", 1, "heading", "Author Contributions"),
    (
        "contributions-text",
        "preface",
        1,
        "body",
        "Ada Example designed the experiment and Lin Sample wrote the manuscript.",
    ),
    ("intro-title", "intro", 2, "heading", "1 Introduction"),
    (
        "intro-text",
        "intro",
        2,
        "body",
        "Street flooding motivates a comparison of planted and unplanted surfaces.",
    ),
    ("method-title", "method", 3, "heading", "2 Methods"),
    (
        "method-text",
        "method",
        3,
        "body",
        "We constructed paired plots with identical slopes and simulated summer storms.",
    ),
    ("sample-title", "sampling", 4, "heading", "2.1 Sampling"),
    (
        "sample-text",
        "sampling",
        4,
        "body",
        "A calibrated flume recorded the flow for each experimental plot after every storm.",
    ),
    *[
        (
            f"detail-{i}",
            "sampling",
            4,
            "body",
            f"Plot {i} used a separate sensor to record rainfall at one minute intervals. " * 28,
        )
        for i in range(12)
    ],
    ("results-title", "results", 5, "heading", "3 Results"),
    ("runoff-title", "results", 5, "heading", "3.1 Runoff"),
    (
        "results-text",
        "results",
        5,
        "body",
        "Planted plots reduced peak runoff by more than one third in the simulated storms.",
    ),
    ("conclusion-title", "conclusion", 6, "heading", "4 Conclusion"),
    (
        "conclusion-text",
        "conclusion",
        6,
        "body",
        "The results support testing planted plots on streets with repeated summer flooding.",
    ),
    ("refs-title", "conclusion", 6, "heading", "References"),
    *[
        (
            f"reference-{i}",
            "conclusion",
            7,
            "body",
            f"[{i}] A. Sample and L. Example. A long unrelated reference entry in a fictional journal.",
        )
        for i in range(12)
    ],
    ("empty-contact", "empty", 1, "body", "Correspondence: Ada Example, ada@example.invalid."),
    ("empty-rights", "empty", 1, "body", "Copyright by the Example Press. All rights reserved."),
]


@pytest.fixture
def stored_paper(tmp_path: Path) -> Iterator[tuple[TestClient, Database]]:
    app = make_test_app(tmp_path)
    with TestClient(app) as client:
        db = app.state.db
        with db.write_tx() as conn:
            conn.execute(
                """
                INSERT INTO papers(id, title, file_sha256, file_path, page_count, size_bytes, created_at)
                VALUES (?, 'A Synthetic Runoff Study', 'fixture', 'absent.pdf', 7, 0, ?)
                """,
                (PAPER, now()),
            )
            chapters = [
                ("preface", None, "前言", 1, 1, 1),
                ("intro", None, "Introduction", 1, 2, 2),
                ("method", None, "Methods", 1, 3, 4),
                ("sampling", "method", "Sampling", 2, 4, 4),
                ("results", None, "Results", 1, 5, 5),
                ("conclusion", None, "Conclusion", 1, 6, 7),
                ("empty", None, "Publication information", 1, 1, 1),
            ]
            conn.executemany(
                """
                INSERT INTO chapters(id, paper_id, parent_id, title, level, ord, page_start, page_end, source)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'outline')
                """,
                [
                    (cid, PAPER, parent, title, level, i, start, end)
                    for i, (cid, parent, title, level, start, end) in enumerate(chapters)
                ],
            )
            conn.executemany(
                """
                INSERT INTO paragraphs(id, paper_id, chapter_id, ord, page, kind, text, norm_text, text_hash, bboxes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]')
                """,
                [
                    (
                        pid,
                        PAPER,
                        chapter,
                        i,
                        page,
                        kind,
                        text,
                        normalize_text(text),
                        text_sha256(text),
                    )
                    for i, (pid, chapter, page, kind, text) in enumerate(PARAGRAPHS)
                ],
            )
        # No PDF is present and no import job ran.
        yield client, db


def _ask(client: TestClient, question: str, chapter: str | None = None) -> dict:
    response = client.post(
        f"/api/papers/{PAPER}/ask",
        json={
            "scope_type": "chapter" if chapter else "paper",
            "chapter_id": chapter,
            "question": question,
        },
    )
    assert response.status_code == 202
    job = wait_for_job(client, response.json()["job_id"])
    assert job["status"] == "succeeded", job
    return client.get(f"/api/answers/{job['result']['answer_id']}").json()["answer"]


@pytest.mark.parametrize(
    "question",
    [
        "这篇论文主要讲了什么？",
        "本文主要讲了什么？",
        "概括一下本文",
        "What is this paper about?",
        "Could you summarize this paper?",
    ],
)
def test_overview_uses_research_passages_even_if_rewrite_would_match_metadata(
    stored_paper: tuple[TestClient, Database], monkeypatch: pytest.MonkeyPatch, question: str
) -> None:
    client, _ = stored_paper
    rewrites = []

    async def noisy_rewrite(self: MockAdapter, text: str) -> list[str]:
        rewrites.append(text)
        return ["authors", "conference", "copyright"]

    monkeypatch.setattr(MockAdapter, "rewrite_query", noisy_rewrite)
    sent = []
    original_answer = MockAdapter.answer

    async def capture(self, question, passages, *args, **kwargs):
        sent.extend(passages)
        return await original_answer(self, question, passages, *args, **kwargs)

    monkeypatch.setattr(MockAdapter, "answer", capture)
    answer = _ask(client, question)
    ids = set(answer["scope_paragraph_ids"])
    research = {
        pid: text
        for pid, chapter, _, kind, text in PARAGRAPHS
        if kind == "body"
        and chapter not in {"preface", "empty"}
        and not pid.startswith("reference-")
    }
    research["abstract"] = next(text for pid, _, _, _, text in PARAGRAPHS if pid == "abstract")
    assert {"abstract", "intro-text", "method-text", "results-text", "conclusion-text"} <= ids
    assert ids <= research.keys()
    assert rewrites == []
    assert len(sent) <= MAX_PASSAGES
    assert all(p.text == research[p.paragraph_id][:MAX_CHARS_PER_PASSAGE] for p in sent)
    assert answer["support_status"] == "supported"
    for ev in answer["evidence"]:
        assert ev["paragraph_id"] in ids
        assert ev["quote"] == research[ev["paragraph_id"]][ev["start_offset"] : ev["end_offset"]]
    scopes = client.get(f"/api/papers/{PAPER}/scopes", params={"chapter_id": "method"}).json()
    assert sum(len(p.text) for p in sent) <= scopes["paper"]["char_count"]
    assert scopes["chapter"]["char_count"] == MAX_PASSAGES * MAX_CHARS_PER_PASSAGE


def test_chapter_overview_stays_inside_scope_and_works_without_an_abstract(
    stored_paper: tuple[TestClient, Database],
) -> None:
    client, _ = stored_paper
    preface = _ask(client, "讲了什么", "preface")
    assert preface["scope_paragraph_ids"] == ["abstract"]
    method = _ask(client, "Summarize this chapter", "method")
    ids = set(method["scope_paragraph_ids"])
    assert {"method-text", "sample-text"} <= ids
    assert ids <= {pid for pid, chapter, _, _, _ in PARAGRAPHS if chapter in {"method", "sampling"}}
    conclusion = _ask(client, "概括一下本节", "conclusion")
    assert conclusion["scope_paragraph_ids"] == ["conclusion-text"]
    method_zh = _ask(client, "这一章主要讲了什么？", "method")
    assert {"method-text", "sample-text"} <= set(method_zh["scope_paragraph_ids"])
    conclusion_zh = _ask(client, "这一节主要讲了什么？", "conclusion")
    assert conclusion_zh["scope_paragraph_ids"] == ["conclusion-text"]


def test_specific_queries_keep_bm25_and_the_miss_fallback_spans_the_scope(
    stored_paper: tuple[TestClient, Database], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = stored_paper
    rewrites = {"请概括作者贡献": ["equal contribution"], "未命中的查询": ["spectrophotometer"]}

    async def rewrite(self: MockAdapter, question: str) -> list[str]:
        return rewrites[question]

    monkeypatch.setattr(MockAdapter, "rewrite_query", rewrite)
    author = _ask(client, "Who are the authors?")
    assert "authors" in author["scope_paragraph_ids"]
    detail = _ask(client, "请概括作者贡献")
    assert detail["scope_paragraph_ids"] == ["contribution", "contributions-title"]
    fallback = _ask(client, "未命中的查询")
    assert {"abstract", "method-text", "results-text", "conclusion-text"} <= set(
        fallback["scope_paragraph_ids"]
    )


def test_paper_without_an_abstract_still_covers_the_body(
    stored_paper: tuple[TestClient, Database],
) -> None:
    client, db = stored_paper
    with db.write_tx() as conn:
        conn.execute("DELETE FROM paragraphs WHERE id IN ('abstract-title', 'abstract')")
    answer = _ask(client, "概括全文")
    assert {"intro-text", "method-text", "results-text", "conclusion-text"} <= set(
        answer["scope_paragraph_ids"]
    )
    assert answer["support_status"] == "supported"


def test_overview_with_no_prose_returns_an_unsupported_answer_locally(
    stored_paper: tuple[TestClient, Database], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = stored_paper

    async def forbid(self, *args, **kwargs):
        pytest.fail("An overview without prose must not call the model")

    monkeypatch.setattr(MockAdapter, "rewrite_query", forbid)
    monkeypatch.setattr(MockAdapter, "answer", forbid)
    answer = _ask(client, "这节主要讲了什么？", "empty")
    assert "未找到足以支持回答的相关原文" in answer["answer_text"]
    assert answer["support_status"] == "unsupported"
    assert answer["scope_paragraph_ids"] == []
    assert answer["evidence"] == []


def test_unsegmented_abstract_gets_priority_without_breaking_scope_or_evidence(
    stored_paper: tuple[TestClient, Database],
) -> None:
    client, db = stored_paper
    unsegmented_text = (
        "Abstract We propose a compact rain garden sensor design that cuts peak urban runoff."
    )
    later_false_positive = (
        "Abstract Concepts are discussed here only inside the methods chapter without an abstract."
    )
    with db.write_tx() as conn:
        conn.execute("DELETE FROM paragraphs WHERE id = 'abstract-title'")
        conn.execute(
            "UPDATE paragraphs SET text = ? WHERE id = 'abstract'",
            (unsegmented_text,),
        )
        conn.execute(
            "UPDATE paragraphs SET text = ? WHERE id = 'method-text'",
            (later_false_positive,),
        )

    # Full-paper overview prioritizes the unsegmented Abstract body paragraph and keeps verbatim evidence
    paper_answer = _ask(client, "本文主要讲了什么？")
    assert "abstract" in paper_answer["scope_paragraph_ids"]
    assert paper_answer["support_status"] == "supported"
    assert any(
        ev["paragraph_id"] == "abstract"
        and ev["quote"] == unsegmented_text[ev["start_offset"] : ev["end_offset"]]
        for ev in paper_answer["evidence"]
    )

    # Preface-only chapter overview still isolates scope and matches the unsegmented abstract
    preface_answer = _ask(client, "概括一下本节", "preface")
    assert preface_answer["scope_paragraph_ids"] == ["abstract"]

    # Method chapter overview stays strictly inside method subtree and never pulls page-1 abstract
    method_answer = _ask(client, "Summarize this chapter", "method")
    assert "abstract" not in method_answer["scope_paragraph_ids"]
    assert "method-text" in method_answer["scope_paragraph_ids"]

    # Lowercase "Abstract algebra ..." must not steal the abstract slot
    with db.write_tx() as conn:
        conn.execute(
            "UPDATE paragraphs SET text = ? WHERE id = 'abstract'",
            ("Abstract algebra studies algebraic structures such as groups and rings.",),
        )
    lowercase_answer = _ask(client, "Summarize this chapter", "preface")
    assert lowercase_answer["scope_paragraph_ids"] == ["abstract"]
    with db.write_tx() as conn:
        # Insert real abstract after lowercase prose-like paragraph; lowercase prose must remain ordinary
        abstract_ord = conn.execute("SELECT ord FROM paragraphs WHERE id = 'abstract'").fetchone()[0]
        conn.execute(
            "UPDATE paragraphs SET ord = ord + 1 WHERE paper_id = ? AND ord > ?",
            (PAPER, abstract_ord),
        )
        real_text = "Abstract: We evaluate real urban basins across ten summer storms."
        conn.execute(
            """
            INSERT INTO paragraphs(id, paper_id, chapter_id, ord, page, kind, text, norm_text, text_hash, bboxes)
            VALUES ('real-abstract', ?, 'preface', ?, 1, 'body', ?, ?, ?, '[[50, 50, 500, 80, 1]]')
            """,
            (PAPER, abstract_ord + 1, real_text, normalize_text(real_text), text_sha256(real_text)),
        )
    real_over_fake = _ask(client, "本文主要讲了什么？")
    assert "real-abstract" in real_over_fake["scope_paragraph_ids"]
