import React, { useEffect, useState } from "react";
import { NoteItem } from "../api/client";

interface MarkPopoverProps {
  note: NoteItem;
  rect: { top: number; left: number; bottom: number };
  onSaveAnnotation: (noteId: string, annotation: string) => Promise<void>;
  onDeleteMark: (note: NoteItem) => Promise<void>;
  onOpenInNotes: (noteId: string) => void;
  onClose: () => void;
}

export function MarkPopover({
  note,
  rect,
  onSaveAnnotation,
  onDeleteMark,
  onOpenInNotes,
  onClose,
}: MarkPopoverProps): React.ReactElement {
  const [text, setText] = useState(note.annotation);
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    setText(note.annotation);
    setConfirmingDelete(false);
  }, [note.id, note.annotation]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const popoverW = 340;
  const maxLeft = Math.max(12, window.innerWidth - popoverW - 16);
  const left = Math.max(12, Math.min(maxLeft, rect.left));
  const placeAbove = rect.bottom + 260 > window.innerHeight && rect.top > 240;
  const top = placeAbove ? Math.max(62, rect.top - 230) : Math.min(window.innerHeight - 240, rect.bottom + 8);
  const isDirty = text !== note.annotation;

  return (
    <div
      role="dialog"
      aria-label="标记详情"
      data-testid="pb-mark-popover"
      style={{
        position: "fixed",
        top: `${top}px`,
        left: `${left}px`,
        width: `min(${popoverW}px, calc(100vw - 24px))`,
        zIndex: 950,
        background: "var(--pb-surface)",
        border: "1px solid var(--pb-border-light)",
        borderRadius: "12px",
        boxShadow: "var(--pb-shadow-md)",
        padding: "12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
          <span
            style={{
              fontSize: "0.74rem",
              fontWeight: 700,
              padding: "2px 7px",
              borderRadius: "999px",
              background: "var(--pb-warn-bg)",
              color: "var(--pb-warn)",
              border: "1px solid var(--pb-warn)",
              flexShrink: 0,
            }}
          >
            标记 · p.{note.page}
          </span>
          <span
            style={{
              fontSize: "0.78rem",
              color: "var(--pb-text-muted)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {note.chapter_title}
          </span>
        </div>
        <button
          type="button"
          aria-label="关闭标记详情"
          onClick={onClose}
          style={{
            minHeight: "26px",
            minWidth: "26px",
            borderRadius: "6px",
            border: "none",
            background: "transparent",
            color: "var(--pb-text-muted)",
            cursor: "pointer",
          }}
        >
          ×
        </button>
      </div>

      {/* Marked original text */}
      <blockquote
        data-testid="pb-mark-popover-quote"
        style={{
          margin: 0,
          padding: "7px 10px",
          borderLeft: "3px solid #eab308",
          borderRadius: "0 6px 6px 0",
          background: "var(--pb-surface-subtle)",
          fontFamily: "var(--pb-font-serif)",
          fontSize: "0.82rem",
          lineHeight: 1.5,
          maxHeight: "96px",
          overflowY: "auto",
        }}
      >
        {note.quote}
      </blockquote>

      {/* AI assist preview if attached */}
      {note.assist_text && (
        <div
          style={{
            padding: "7px 9px",
            borderRadius: "6px",
            background: "var(--pb-ai-bg)",
            fontSize: "0.8rem",
            lineHeight: 1.5,
            maxHeight: "90px",
            overflowY: "auto",
          }}
        >
          <div style={{ fontSize: "0.72rem", fontWeight: 600, color: "var(--pb-accent)", marginBottom: "3px" }}>
            AI 辅助记录
          </div>
          {note.assist_text}
        </div>
      )}

      {/* User mark note */}
      <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
        <label htmlFor="pb-mark-popover-textarea" style={{ fontSize: "0.76rem", fontWeight: 600, color: "var(--pb-text-muted)" }}>
          我的标记说明
        </label>
        <textarea
          id="pb-mark-popover-textarea"
          data-testid="pb-mark-popover-textarea"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="记录你对这段原文的理解或疑问…"
          style={{
            width: "100%",
            padding: "7px 9px",
            borderRadius: "7px",
            border: "1px solid var(--pb-border-light)",
            background: "var(--pb-surface)",
            color: "var(--pb-text)",
            fontSize: "0.84rem",
            lineHeight: 1.5,
            resize: "vertical",
          }}
        />
      </div>

      {/* Footer actions */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px", flexWrap: "wrap" }}>
        <div style={{ display: "inline-flex", gap: "6px" }}>
          <button
            type="button"
            data-testid="pb-mark-open-notes-btn"
            onClick={() => {
              onOpenInNotes(note.id);
              onClose();
            }}
            style={{
              minHeight: "28px",
              padding: "3px 9px",
              borderRadius: "6px",
              border: "1px solid var(--pb-border-light)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              fontSize: "0.78rem",
              cursor: "pointer",
            }}
          >
            在笔记栏查看
          </button>

          {confirmingDelete ? (
            <button
              type="button"
              data-testid="pb-mark-confirm-delete-btn"
              onClick={async () => {
                await onDeleteMark(note);
                onClose();
              }}
              style={{
                minHeight: "28px",
                padding: "3px 9px",
                borderRadius: "6px",
                border: "none",
                background: "var(--pb-danger)",
                color: "#ffffff",
                fontSize: "0.78rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              确认删除
            </button>
          ) : (
            <button
              type="button"
              data-testid="pb-mark-delete-btn"
              onClick={() => setConfirmingDelete(true)}
              style={{
                minHeight: "28px",
                padding: "3px 9px",
                borderRadius: "6px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-danger)",
                fontSize: "0.78rem",
                cursor: "pointer",
              }}
            >
              删除标记
            </button>
          )}
        </div>

        <button
          type="button"
          data-testid="pb-mark-save-btn"
          disabled={!isDirty || saving}
          onClick={async () => {
            setSaving(true);
            try {
              await onSaveAnnotation(note.id, text);
            } finally {
              setSaving(false);
            }
          }}
          style={{
            minHeight: "28px",
            padding: "4px 12px",
            borderRadius: "6px",
            border: "none",
            background: !isDirty || saving ? "var(--pb-surface-subtle)" : "var(--pb-accent)",
            color: !isDirty || saving ? "var(--pb-text-muted)" : "var(--pb-accent-contrast)",
            fontSize: "0.8rem",
            fontWeight: 600,
            cursor: !isDirty || saving ? "not-allowed" : "pointer",
          }}
        >
          {saving ? "保存中…" : "保存修改"}
        </button>
      </div>
    </div>
  );
}
