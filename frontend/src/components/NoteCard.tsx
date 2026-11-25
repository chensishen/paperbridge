import React, { useEffect, useRef } from "react";
import { NoteItem } from "../api/client";

export function formatNoteAssistScopeLine(note: NoteItem): string {
  const parts: string[] = [];
  const st = note.assist_scope_type || "";
  const sl = note.assist_scope_label || "";

  if (st === "selection") {
    const label = sl && sl.startsWith("选中文本") ? sl : `选中文本 · 第 ${note.page} 页`;
    parts.push(`使用范围：${label}`);
  } else if (st === "chapter") {
    const label = sl ? sl.replace("当前章节：", "当前章节 · ") : "当前章节";
    parts.push(`使用范围：${label.startsWith("当前章节") ? label : `当前章节 · ${label}`}`);
  } else if (st === "paper") {
    parts.push("使用范围：全文");
  } else if (sl) {
    parts.push(`使用范围：${sl}`);
  }

  if (note.assist_kind === "explain" && note.assist_level) {
    parts.push(`级别：${note.assist_level === "academic" ? "学术" : "入门"}`);
  }
  if (note.assist_language) {
    parts.push(`回答语言：${note.assist_language === "en" ? "English" : "简体中文"}`);
  }
  if (note.assist_demo || note.assist_provider === "mock") {
    parts.push("提供方：演示模式");
  } else if (note.assist_provider) {
    parts.push(`提供方：${note.assist_provider}`);
  }
  return parts.join(" ｜ ");
}

interface NoteCardProps {
  note: NoteItem;
  expanded: boolean;
  draftText: string;
  isDirty: boolean;
  restoredDraftHint: boolean;
  saving: boolean;
  saveError: string | null;
  autoFocusTextarea: boolean;
  onToggleExpand: () => void;
  onLocate: (triggerEl: HTMLElement) => void;
  onDraftChange: (value: string) => void;
  onSaveAnnotation: () => void;
  onRequestDelete: () => void;
}

export function NoteCard({
  note,
  expanded,
  draftText,
  isDirty,
  restoredDraftHint,
  saving,
  saveError,
  autoFocusTextarea,
  onToggleExpand,
  onLocate,
  onDraftChange,
  onSaveAnnotation,
  onRequestDelete,
}: NoteCardProps): React.ReactElement {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (expanded && autoFocusTextarea) {
      textareaRef.current?.focus();
    }
  }, [expanded, autoFocusTextarea]);

  const assistKindLabel =
    note.assist_kind === "explain"
      ? "解释"
      : note.assist_kind === "answer"
        ? "问答"
        : note.assist_kind === "translation"
          ? "翻译"
          : "辅助";

  const scopeLine = note.assist_text ? formatNoteAssistScopeLine(note) : "";

  return (
    <article
      data-testid={`pb-note-card-${note.id}`}
      data-note-id={note.id}
      style={{
        border: `1px solid ${expanded ? "var(--pb-accent)" : "var(--pb-border-light)"}`,
        borderRadius: "8px",
        background: "var(--pb-surface)",
        padding: "8px 10px",
      }}
    >
      {/* Header row */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
        <button
          type="button"
          data-testid={`pb-note-toggle-${note.id}`}
          aria-expanded={expanded}
          onClick={onToggleExpand}
          style={{
            flex: 1,
            textAlign: "left",
            border: "none",
            background: "transparent",
            color: "var(--pb-text)",
            padding: "2px 0",
            cursor: "pointer",
            fontWeight: 600,
            fontSize: "0.84rem",
          }}
        >
          <span>
            p.{note.page}
            {note.anchor_valid && note.chapter_title ? ` · ${note.chapter_title}` : ""}
          </span>
          {!note.anchor_valid && (
            <span
              data-testid={`pb-note-broken-badge-${note.id}`}
              style={{
                marginLeft: "6px",
                fontSize: "0.74rem",
                padding: "1px 5px",
                borderRadius: "4px",
                background: "var(--pb-warn-bg)",
                color: "var(--pb-warn)",
                border: "1px solid var(--pb-warn)",
              }}
            >
              ⚠ 锚点失效
            </span>
          )}
          {isDirty && (
            <span
              style={{
                marginLeft: "6px",
                fontSize: "0.72rem",
                color: "var(--pb-accent)",
              }}
            >
              ● 未保存
            </span>
          )}
        </button>

        <div style={{ display: "inline-flex", gap: "4px", flexShrink: 0 }}>
          <button
            type="button"
            data-testid={`pb-note-locate-${note.id}`}
            aria-disabled={!note.anchor_valid}
            onClick={(e) => {
              if (note.anchor_valid) onLocate(e.currentTarget);
            }}
            style={{
              minHeight: "28px",
              padding: "2px 8px",
              borderRadius: "4px",
              border: "1px solid var(--pb-border-light)",
              background: note.anchor_valid ? "var(--pb-surface)" : "var(--pb-surface-subtle)",
              color: note.anchor_valid ? "var(--pb-accent)" : "var(--pb-text-muted)",
              cursor: note.anchor_valid ? "pointer" : "not-allowed",
              fontSize: "0.78rem",
            }}
          >
            定位
          </button>
          <button
            type="button"
            data-testid={`pb-note-delete-${note.id}`}
            onClick={onRequestDelete}
            style={{
              minHeight: "28px",
              padding: "2px 8px",
              borderRadius: "4px",
              border: "1px solid var(--pb-border-light)",
              background: "var(--pb-surface)",
              color: "var(--pb-danger)",
              cursor: "pointer",
              fontSize: "0.78rem",
            }}
          >
            删除
          </button>
        </div>
      </div>

      {/* Collapsed preview */}
      {!expanded && (
        <div style={{ marginTop: "6px", fontSize: "0.82rem", color: "var(--pb-text-muted)" }}>
          <div style={{ fontFamily: "var(--pb-font-serif)", fontStyle: "italic" }}>
            “{note.quote.slice(0, 72)}
            {note.quote.length > 72 ? "…" : ""}”
          </div>
          {note.annotation && (
            <div style={{ marginTop: "4px", color: "var(--pb-text)" }}>
              {note.annotation.slice(0, 60)}
              {note.annotation.length > 60 ? "…" : ""}
            </div>
          )}
        </div>
      )}

      {/* Expanded body */}
      {expanded && (
        <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "8px" }}>
          {/* Read-only original quote (§9.8, T-63) */}
          <div data-testid="pb-note-quote-readonly">
            <div
              style={{
                fontSize: "0.75rem",
                color: "var(--pb-text-muted)",
                marginBottom: "3px",
              }}
            >
              🔒 原文引文，不可编辑
            </div>
            <blockquote
              style={{
                margin: 0,
                padding: "6px 10px",
                borderLeft: "3px solid var(--pb-quote-border)",
                background: "var(--pb-surface-subtle)",
                fontFamily: "var(--pb-font-serif)",
                fontSize: "0.84rem",
                lineHeight: 1.5,
                userSelect: "text",
              }}
            >
              {note.quote}
            </blockquote>
          </div>

          {/* Read-only AI assist content (§9.8, §10.1, T-63) */}
          {note.assist_text && (
            <div
              data-testid="pb-note-assist-readonly"
              style={{
                padding: "8px 10px",
                borderRadius: "6px",
                background: "var(--pb-ai-bg)",
                border: "1px solid var(--pb-border-light)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  flexWrap: "wrap",
                  marginBottom: "4px",
                }}
              >
                <span
                  style={{
                    fontSize: "0.72rem",
                    fontWeight: 600,
                    padding: "1px 5px",
                    borderRadius: "4px",
                    background: "var(--pb-accent)",
                    color: "var(--pb-accent-contrast)",
                  }}
                >
                  AI 生成 · {assistKindLabel}
                </span>
                {note.assist_demo && (
                  <span
                    style={{
                      fontSize: "0.72rem",
                      padding: "1px 5px",
                      borderRadius: "4px",
                      border: "1px solid var(--pb-border)",
                      background: "var(--pb-surface)",
                    }}
                  >
                    演示模式
                  </span>
                )}
              </div>
              {scopeLine && (
                <div
                  data-testid="pb-note-assist-scope"
                  style={{
                    fontSize: "0.75rem",
                    color: "var(--pb-text-muted)",
                    marginBottom: "6px",
                  }}
                >
                  {scopeLine}
                </div>
              )}
              <div style={{ fontSize: "0.84rem", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                {note.assist_text}
              </div>
            </div>
          )}

          {/* Editable annotation (§9.8, T-18, T-63, T-64) */}
          <div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "4px",
              }}
            >
              <label htmlFor={`pb-note-annot-${note.id}`} style={{ fontSize: "0.78rem", fontWeight: 600 }}>
                我的批注
              </label>
              <span style={{ fontSize: "0.74rem", color: "var(--pb-text-muted)" }}>
                {draftText.length} / 5000
              </span>
            </div>

            {restoredDraftHint && (
              <div
                data-testid="pb-draft-restored-hint"
                style={{
                  fontSize: "0.76rem",
                  padding: "4px 8px",
                  marginBottom: "6px",
                  borderRadius: "4px",
                  background: "var(--pb-warn-bg)",
                  color: "var(--pb-warn)",
                }}
              >
                已恢复上次未保存的批注
              </div>
            )}

            <textarea
              id={`pb-note-annot-${note.id}`}
              ref={textareaRef}
              data-testid={`pb-note-annotation-input-${note.id}`}
              rows={3}
              maxLength={5000}
              value={draftText}
              onChange={(e) => onDraftChange(e.target.value)}
              placeholder="写下你的理解、疑问或结论…"
              style={{
                width: "100%",
                padding: "6px 8px",
                borderRadius: "6px",
                border: "1px solid var(--pb-border)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                resize: "vertical",
              }}
            />

            {saveError && (
              <div
                role="alert"
                style={{
                  marginTop: "6px",
                  fontSize: "0.78rem",
                  color: "var(--pb-danger)",
                }}
              >
                {saveError}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "6px", marginTop: "6px" }}>
              <button
                type="button"
                data-testid={`pb-note-save-${note.id}`}
                disabled={saving}
                onClick={onSaveAnnotation}
                style={{
                  minHeight: "30px",
                  padding: "4px 12px",
                  borderRadius: "5px",
                  border: "none",
                  background: "var(--pb-accent)",
                  color: "var(--pb-accent-contrast)",
                  fontWeight: 600,
                  cursor: saving ? "wait" : "pointer",
                }}
              >
                {saving ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
