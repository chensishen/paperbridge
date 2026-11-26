import React, { useEffect, useRef, useState } from "react";
import { SelectionState } from "../store/appStore";

interface SelectionToolbarProps {
  selection: SelectionState;
  onAction: (action: "explain" | "ask" | "translate" | "save") => void;
  onCreateMark: (annotation: string) => Promise<void>;
  onClose: () => void;
}

export function SelectionToolbar({
  selection,
  onAction,
  onCreateMark,
  onClose,
}: SelectionToolbarProps): React.ReactElement {
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const markInputRef = useRef<HTMLInputElement | null>(null);
  const [markingMode, setMarkingMode] = useState(false);
  const [markNote, setMarkNote] = useState("");
  const [submittingMark, setSubmittingMark] = useState(false);

  const unresolved = !selection.resolving && (Boolean(selection.error) || !selection.anchor);
  const hasFormula = Boolean(selection.anchor?.has_formula);

  // Reset inline mark composer when selection changes
  useEffect(() => {
    setMarkingMode(false);
    setMarkNote("");
  }, [selection.text, selection.page]);

  useEffect(() => {
    if (markingMode) {
      markInputRef.current?.focus();
    }
  }, [markingMode]);

  useEffect(() => {
    if (!selection.resolving && selection.anchor && toolbarRef.current && !markingMode) {
      const active = document.activeElement;
      if (!active || !toolbarRef.current.contains(active)) {
        const firstBtn = toolbarRef.current.querySelector<HTMLButtonElement>(
          '[data-pb-toolbar-primary="1"]'
        );
        firstBtn?.focus();
      }
    }
  }, [selection.resolving, selection.anchor, markingMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (markingMode) {
          setMarkingMode(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, markingMode]);

  const handleArrowNav = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (markingMode) return;
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const buttons = Array.from(
      toolbarRef.current?.querySelectorAll<HTMLButtonElement>('[data-pb-toolbar-primary="1"]') ?? []
    );
    if (!buttons.length) return;
    const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (idx === -1) return;
    e.preventDefault();
    const nextIdx =
      e.key === "ArrowRight"
        ? (idx + 1) % buttons.length
        : (idx - 1 + buttons.length) % buttons.length;
    buttons[nextIdx]?.focus();
  };

  const btnStyle = (
    disabled: boolean,
    variant: "default" | "primary" | "mark" = "default"
  ): React.CSSProperties => ({
    minHeight: "30px",
    minWidth: "48px",
    padding: "3px 10px",
    borderRadius: "7px",
    border: disabled
      ? "1px solid var(--pb-border-light)"
      : variant === "primary"
        ? "1px solid var(--pb-accent)"
        : variant === "mark"
          ? "1px solid #ca8a04"
          : "1px solid var(--pb-border-light)",
    background: disabled
      ? "var(--pb-surface-subtle)"
      : variant === "primary"
        ? "var(--pb-accent)"
        : variant === "mark"
          ? "var(--pb-warn-bg)"
          : "var(--pb-surface)",
    color: disabled
      ? "var(--pb-text-muted)"
      : variant === "primary"
        ? "var(--pb-accent-contrast)"
        : variant === "mark"
          ? "var(--pb-warn)"
          : "var(--pb-text)",
    cursor: disabled ? "not-allowed" : "pointer",
    fontWeight: variant === "default" ? 500 : 600,
    fontSize: "0.8rem",
  });

  const handleSubmitMark = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (unresolved || selection.resolving || submittingMark) return;
    setSubmittingMark(true);
    try {
      await onCreateMark(markNote.trim());
    } finally {
      setSubmittingMark(false);
    }
  };

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="选区操作工具条"
      data-testid="pb-selection-toolbar"
      onKeyDown={handleArrowNav}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: "8px",
        padding: "6px 14px",
        background: "var(--pb-ai-bg)",
        borderBottom: "1px solid var(--pb-border-light)",
        flexShrink: 0,
        zIndex: 85,
      }}
    >
      {/* Left: Action buttons */}
      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
        <span
          style={{
            fontSize: "0.76rem",
            fontWeight: 600,
            color: "var(--pb-accent)",
            marginRight: "2px",
          }}
        >
          已选（p.{selection.page}）
        </span>
        <button
          type="button"
          data-pb-toolbar-primary="1"
          aria-disabled={unresolved || selection.resolving}
          onClick={() => {
            if (!unresolved && !selection.resolving) onAction("explain");
          }}
          style={btnStyle(unresolved || selection.resolving, "primary")}
        >
          解释
        </button>
        <button
          type="button"
          data-pb-toolbar-primary="1"
          aria-disabled={unresolved || selection.resolving}
          onClick={() => {
            if (!unresolved && !selection.resolving) onAction("ask");
          }}
          style={btnStyle(unresolved || selection.resolving)}
        >
          提问
        </button>
        <button
          type="button"
          data-pb-toolbar-primary="1"
          aria-disabled={unresolved || selection.resolving}
          onClick={() => {
            if (!unresolved && !selection.resolving) onAction("translate");
          }}
          style={btnStyle(unresolved || selection.resolving)}
        >
          翻译
        </button>
        <button
          type="button"
          data-pb-toolbar-primary="1"
          data-testid="pb-toolbar-mark-btn"
          aria-disabled={unresolved || selection.resolving}
          onClick={() => {
            if (!unresolved && !selection.resolving) setMarkingMode((v) => !v);
          }}
          style={btnStyle(unresolved || selection.resolving, "mark")}
        >
          标记
        </button>
        <button
          type="button"
          data-pb-toolbar-primary="1"
          aria-disabled={unresolved || selection.resolving}
          onClick={() => {
            if (!unresolved && !selection.resolving) onAction("save");
          }}
          style={btnStyle(unresolved || selection.resolving)}
        >
          保存
        </button>

        {markingMode && (
          <form
            onSubmit={(e) => void handleSubmitMark(e)}
            data-testid="pb-mark-composer"
            style={{
              display: "inline-flex",
              gap: "6px",
              alignItems: "center",
              marginLeft: "4px",
            }}
          >
            <input
              ref={markInputRef}
              data-testid="pb-mark-note-input"
              type="text"
              aria-label="标记备注"
              placeholder="输入标记说明（可留空直接高亮）…"
              value={markNote}
              onChange={(e) => setMarkNote(e.target.value)}
              style={{
                width: "210px",
                minHeight: "30px",
                padding: "3px 8px",
                borderRadius: "6px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                fontSize: "0.8rem",
              }}
            />
            <button
              type="submit"
              data-testid="pb-mark-submit-btn"
              disabled={submittingMark}
              style={{
                minHeight: "30px",
                padding: "3px 10px",
                borderRadius: "6px",
                border: "none",
                background: "var(--pb-accent)",
                color: "var(--pb-accent-contrast)",
                fontWeight: 600,
                fontSize: "0.8rem",
                cursor: submittingMark ? "wait" : "pointer",
              }}
            >
              {submittingMark ? "标记中…" : "确定标记"}
            </button>
          </form>
        )}
      </div>

      {/* Right: Selection preview, warnings & close */}
      <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, maxWidth: "46%" }}>
        <span
          data-testid="pb-selection-preview-text"
          style={{
            fontSize: "0.78rem",
            color: "var(--pb-text-muted)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontFamily: "var(--pb-font-serif)",
          }}
        >
          “{selection.text.slice(0, 64)}
          {selection.text.length > 64 ? "…" : ""}”
        </span>

        {hasFormula && (
          <span
            data-testid="pb-formula-warning"
            style={{
              fontSize: "0.75rem",
              padding: "2px 7px",
              borderRadius: "5px",
              background: "var(--pb-warn-bg)",
              color: "var(--pb-warn)",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            包含公式，AI 结果可能不准确
          </span>
        )}

        {unresolved && (
          <span
            role="alert"
            data-testid="pb-selection-unresolved"
            style={{
              fontSize: "0.76rem",
              color: "var(--pb-danger)",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {selection.error ?? "无法定位所选文本，请重新选择"}
          </span>
        )}

        <button
          type="button"
          data-pb-toolbar-primary="1"
          aria-label="关闭选区工具条"
          onClick={onClose}
          style={{
            minHeight: "28px",
            minWidth: "28px",
            padding: "2px 6px",
            borderRadius: "6px",
            border: "1px solid transparent",
            background: "transparent",
            color: "var(--pb-text-muted)",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          ×
        </button>
      </div>
    </div>
  );
}
