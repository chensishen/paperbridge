"""M3 backend tests: T-17(B), T-18(B), T-20(B), T-21, T-22, T-63(B)."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.clock import now, set_override_now
from app.db import new_id
from app.export.markdown import parse_exported_markdown
from tests.gen_fixtures import FIXTURES_DIR
from tests.helpers import ensure_fixtures, import_pdf_file, make_test_app


def test_t17_t18_t63_notes_crud_and_immutability(tmp_path: Path) -> None:
    ensure_fixtures()
    app = make_test_app(tmp_path)
    db = app.state.db
    set_override_now("2026-11-24T10:00:00Z")

    try:
        with TestClient(app) as client:
            _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
            pid = job["result"]["paper_id"]

            # Resolve an anchor on page 5
            r_anc = client.post(
                f"/api/papers/{pid}/anchors/resolve",
                json={"page": 5, "text": "The encoder stacks twelve identical layers in sequence"},
            )
            assert r_anc.status_code == 200
            anchor = r_anc.json()["anchor"]

            # T-17: create plain note -> quote, assist_text, annotation strictly separated
            r_create = client.post(
                f"/api/papers/{pid}/notes",
                json={"anchor": anchor, "annotation": "初始批注 📝"},
            )
            assert r_create.status_code == 201
            note = r_create.json()["note"]
            assert note["quote"] == anchor["quote"]
            assert note["assist_text"] is None
            assert note["annotation"] == "初始批注 📝"
            assert note["anchor_valid"] is True
            assert note["chapter_title"] == "2.1 Encoder"

            # T-18 & T-63: PATCH allows annotation <= 5000 chars, rejects > 5000 or quote/assist edits
            r_patch_ok = client.patch(
                f"/api/notes/{note['id']}",
                json={"annotation": "更新后的中文批注，保留 emoji 🚀"},
            )
            assert r_patch_ok.status_code == 200
            assert r_patch_ok.json()["note"]["annotation"] == "更新后的中文批注，保留 emoji 🚀"
            assert r_patch_ok.json()["note"]["quote"] == anchor["quote"]

            r_patch_quote = client.patch(
                f"/api/notes/{note['id']}",
                json={"annotation": "ok", "quote": "tampered quote"},
            )
            assert r_patch_quote.status_code == 422
            assert r_patch_quote.json()["error"]["code"] == "VALIDATION"

            r_patch_assist = client.patch(
                f"/api/notes/{note['id']}",
                json={"annotation": "ok", "assist_scope_label": "tampered"},
            )
            assert r_patch_assist.status_code == 422

            r_patch_long = client.patch(
                f"/api/notes/{note['id']}",
                json={"annotation": "x" * 5001},
            )
            assert r_patch_long.status_code == 422

            # T-63(R36): when assist_ref is given, backend copies from answers & ignores client assist fields
            ans_id = new_id()
            ts = now()
            with db.write_tx() as conn:
                conn.execute(
                    """
                    INSERT INTO answers(
                      id, paper_id, kind, question, scope_type, scope_label, scope_paragraph_ids,
                      explain_level, answer_language, answer_text, support_status, provider, created_at
                    ) VALUES (?, ?, 'explain', '解释所选文本', 'selection', '选中文本 · 第 5 页', '[]',
                              'intro', 'zh', '后端真实解释内容', 'supported', 'mock', ?)
                    """,
                    (ans_id, pid, ts),
                )

            r_from_ans = client.post(
                f"/api/papers/{pid}/notes",
                json={
                    "anchor": anchor,
                    "assist_ref": ans_id,
                    "assist_text": "客户端伪造的辅助文本",
                    "assist_kind": "answer",
                    "assist_meta": {
                        "scope_type": "paper",
                        "scope_label": "伪造全文",
                        "level": "academic",
                        "language": "en",
                        "provider": "openai_compat",
                        "demo": False,
                    },
                    "annotation": "附带解释的笔记",
                },
            )
            assert r_from_ans.status_code == 201
            n2 = r_from_ans.json()["note"]
            assert n2["assist_text"] == "后端真实解释内容"
            assert n2["assist_kind"] == "explain"
            assert n2["assist_scope_type"] == "selection"
            assert n2["assist_level"] == "intro"
            assert n2["assist_language"] == "zh"
            assert n2["assist_demo"] is True

            # Selection translation without assist_ref uses assist_meta and requires assist_kind='translation'
            r_bad_kind = client.post(
                f"/api/papers/{pid}/notes",
                json={"anchor": anchor, "assist_text": "foo", "assist_kind": "explain"},
            )
            assert r_bad_kind.status_code == 422

            r_tr = client.post(
                f"/api/papers/{pid}/notes",
                json={
                    "anchor": anchor,
                    "assist_text": "【演示译文】编码器堆叠十二层",
                    "assist_kind": "translation",
                    "assist_meta": {"scope_type": "selection", "provider": "mock", "demo": True},
                },
            )
            assert r_tr.status_code == 201
            n3 = r_tr.json()["note"]
            assert n3["assist_kind"] == "translation"
            assert n3["assist_language"] == "zh"

            # Delete note
            r_del = client.delete(f"/api/notes/{n3['id']}")
            assert r_del.status_code == 204
            assert len(client.get(f"/api/papers/{pid}/notes").json()["notes"]) == 2
    finally:
        set_override_now(None)


def test_t20_t21_t22_broken_anchor_and_markdown_export_roundtrip(tmp_path: Path) -> None:
    ensure_fixtures()
    app = make_test_app(tmp_path)
    db = app.state.db
    set_override_now("2026-11-24T10:00:00Z")

    try:
        with TestClient(app) as client:
            _, job = import_pdf_file(client, FIXTURES_DIR / "paper_outline.pdf")
            pid = job["result"]["paper_id"]

            # T-21: Zero notes exports valid UTF-8 LF Markdown with notes: 0 and "暂无笔记"
            r_empty = client.get(f"/api/papers/{pid}/notes/export.md")
            assert r_empty.status_code == 200
            assert "text/markdown" in r_empty.headers["content-type"]
            assert "charset=utf-8" in r_empty.headers["content-type"].lower()
            assert "attachment" in r_empty.headers["content-disposition"].lower()
            raw_empty = r_empty.content
            assert not raw_empty.startswith(b"\xef\xbb\xbf")  # no BOM
            txt_empty = raw_empty.decode("utf-8")
            assert "\r\n" not in txt_empty
            assert "notes: 0" in txt_empty
            assert "暂无笔记" in txt_empty

            # Seed 3 notes: p1 plain, p5 with answer + evidence, p7 broken anchor
            anc_p1 = client.post(
                f"/api/papers/{pid}/anchors/resolve",
                json={"page": 1, "text": "BridgeNet introduces a deterministic neural sequence architecture"},
            ).json()["anchor"]
            anc_p5 = client.post(
                f"/api/papers/{pid}/anchors/resolve",
                json={"page": 5, "text": "The encoder stacks twelve identical layers in sequence"},
            ).json()["anchor"]
            anc_p7 = client.post(
                f"/api/papers/{pid}/anchors/resolve",
                json={"page": 7, "text": "The decoder comprises ten stacked layers"},
            ).json()["anchor"]

            # Seed an answer + evidence row for p5 note
            ans_id = new_id()
            ts = now()
            with db.write_tx() as conn:
                conn.execute(
                    """
                    INSERT INTO answers(
                      id, paper_id, kind, question, scope_type, scope_label, scope_paragraph_ids,
                      answer_language, answer_text, support_status, provider, created_at
                    ) VALUES (?, ?, 'ask', 'How many layers?', 'chapter', '当前章节 · 2.1 Encoder（p5–6）', '[]',
                              'zh', '【演示模式】编码器共 12 层。', 'supported', 'mock', ?)
                    """,
                    (ans_id, pid, ts),
                )
                conn.execute(
                    """
                    INSERT INTO evidence(id, answer_id, paragraph_id, page, quote, start_offset, end_offset, ord)
                    VALUES (?, ?, ?, 5, ?, 0, 42, 0)
                    """,
                    (new_id(), ans_id, anc_p5["paragraph_id"], anc_p5["quote"]),
                )

            n1 = client.post(
                f"/api/papers/{pid}/notes",
                json={"anchor": anc_p1, "annotation": "摘要批注：中文 & emoji ✨"},
            ).json()["note"]
            n2 = client.post(
                f"/api/papers/{pid}/notes",
                json={"anchor": anc_p5, "assist_ref": ans_id, "annotation": "关键结构记录"},
            ).json()["note"]
            n3 = client.post(
                f"/api/papers/{pid}/notes",
                json={"anchor": anc_p7, "annotation": "即将失效的锚点笔记"},
            ).json()["note"]

            # T-20: break anchor on n3 via test hook
            r_brk = client.post(f"/api/_test/break-anchor/{n3['id']}")
            assert r_brk.status_code == 200
            notes_after = client.get(f"/api/papers/{pid}/notes").json()["notes"]
            broken_note = next(x for x in notes_after if x["id"] == n3["id"])
            assert broken_note["anchor_valid"] is False
            assert broken_note["quote"] == anc_p7["quote"]

            # T-21 & T-22: export Markdown and re-parse
            r_md = client.get(f"/api/papers/{pid}/notes/export.md")
            assert r_md.status_code == 200
            md_text = r_md.content.decode("utf-8")
            assert "\r\n" not in md_text
            assert "exported_at: '2026-11-24T10:00:00Z'" in md_text
            assert "notes: 3" in md_text
            assert "摘要批注：中文 & emoji ✨" in md_text
            assert "使用范围：当前章节 · 2.1 Encoder（p5–6） ｜ 回答语言：简体中文 ｜ 提供方：演示模式" in md_text
            assert f"- p.5：「{anc_p5['quote']}」" in md_text
            assert "第 7 页（锚点失效）" in md_text

            # Parse back and verify exact count, pages, and quotes match DB (T-22)
            parsed = parse_exported_markdown(md_text)
            assert parsed["meta"]["notes"] == "3"
            assert len(parsed["notes"]) == 3
            assert [x["page"] for x in parsed["notes"]] == [1, 5, 7]
            assert [x["quote"] for x in parsed["notes"]] == [n1["quote"], n2["quote"], n3["quote"]]
            assert parsed["notes"][2]["anchor_invalid"] is True
            # Plain note (n1) must NOT have a scope line
            assert parsed["notes"][0]["scope_line"] is None
    finally:
        set_override_now(None)
