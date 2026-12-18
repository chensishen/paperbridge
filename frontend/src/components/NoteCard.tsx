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
  const clickTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
    };
  }, []);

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
      {/* Header row: single-click locates in PDF, double-click opens editor, small icon button deletes */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "6px" }}>
        <button
          type="button"
          data-testid={`pb-note-toggle-${note.id}`}
          aria-expanded={expanded}
          aria-disabled={!note.anchor_valid && !expanded ? "true" : undefined}
          title={
            note.anchor_valid
              ? "单击定位到原文，双击编辑批注"
              : "锚点失效（双击仍可编辑或删除批注）"
          }
          onClick={(e) => {
            if (clickTimerRef.current !== null) {
              window.clearTimeout(clickTimerRef.current);
              clickTimerRef.current = null;
            }
            if (e.detail >= 2 || !note.anchor_valid) return;
            const targetEl = e.currentTarget;
            clickTimerRef.current = window.setTimeout(() => {
              clickTimerRef.current = null;
              onLocate(targetEl);
            }, 180);
          }}
          onDoubleClick={(e) => {
            e.preventDefault();
            if (clickTimerRef.current !== null) {
              window.clearTimeout(clickTimerRef.current);
              clickTimerRef.current = null;
            }
            onToggleExpand();
          }}
          style={{
            flex: 1,
            textAlign: "left",
            border: "none",
            background: "transparent",
            color: "var(--pb-text)",
            padding: "2px 0",
            cursor: "pointer",
          }}
        >
          <div style={{ fontWeight: 600, fontSize: "0.84rem", lineHeight: 1.35 }}>
            <span>
              p.{note.page}
              {note.anchor_valid && note.chapter_title ? ` · ${note.chapter_title}` : ""}
            </span>
            {!note.anchor_valid && (
              <span
                data-testid={`pb-note-broken-badge-${note.id}`}
                style={{
                  marginLeft: "6px",
                  fontSize: "0.72rem",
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
          </div>

          {!expanded && (
            <div style={{ marginTop: "5px", fontSize: "0.8rem", color: "var(--pb-text-muted)", fontWeight: 400 }}>
              <div style={{ fontFamily: "var(--pb-font-serif)", fontStyle: "italic", lineHeight: 1.4 }}>
                “{note.quote.slice(0, 72)}
                {note.quote.length > 72 ? "…" : ""}”
              </div>
              {note.annotation && (
                <div style={{ marginTop: "4px", color: "var(--pb-text)", lineHeight: 1.4 }}>
                  {note.annotation.slice(0, 60)}
                  {note.annotation.length > 60 ? "…" : ""}
                </div>
              )}
            </div>
          )}
        </button>

        <button
          type="button"
          data-testid={`pb-note-delete-${note.id}`}
          aria-label="删除笔记"
          title="删除笔记"
          onClick={(e) => {
            e.stopPropagation();
            onRequestDelete();
          }}
          style={{
            minHeight: "28px",
            minWidth: "28px",
            width: "28px",
            height: "28px",
            padding: 0,
            borderRadius: "6px",
            border: "1px solid transparent",
            background: "transparent",
            color: "var(--pb-text-muted)",
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <svg
            aria-hidden="true"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
          </svg>
        </button>
      </div>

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
                onClick={onToggleExpand}
                style={{
                  minHeight: "30px",
                  padding: "4px 10px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text-muted)",
                  cursor: "pointer",
                  fontSize: "0.8rem",
                }}
              >
                收起
              </button>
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
