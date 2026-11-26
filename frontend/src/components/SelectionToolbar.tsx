import React, { useEffect, useRef, useState } from "react";
import { SelectionState } from "../store/appStore";
import { SelectionUnit } from "../utils/selectionSnap";

interface SelectionToolbarProps {
  selection: SelectionState;
  onAction: (action: "explain" | "ask" | "translate" | "save") => void;
  onCreateMark: (annotation: string) => Promise<void>;
  onChangeUnit: (unit: SelectionUnit) => void;
  onClose: () => void;
}

export function SelectionToolbar({
  selection,
  onAction,
  onCreateMark,
  onChangeUnit,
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
        const firstBtn = toolbarRef.current.querySelector<HTMLButtonElement>("button");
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

  // Position safely without covering focused element or going off-screen (§9.5)
  const rect = selection.rect;
  let top = 76;
  let left = 24;
  if (rect) {
    const placeAbove = rect.top > 150;
    top = placeAbove ? Math.max(62, rect.top - 96) : Math.min(window.innerHeight - 130, rect.bottom + 10);
    left = Math.max(12, Math.min(window.innerWidth - 410, rect.left));
  }

  const btnStyle = (disabled: boolean, variant: "default" | "primary" | "mark" = "default"): React.CSSProperties => ({
    minHeight: "32px",
    minWidth: "52px",
    padding: "4px 10px",
    borderRadius: "7px",
    border:
      disabled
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
    fontSize: "0.82rem",
  });

  const activeUnit = selection.unit ?? "sentence";
  const unitLabels: { key: SelectionUnit; label: string }[] = [
    { key: "word", label: "词" },
    { key: "sentence", label: "句" },
    { key: "paragraph", label: "段" },
  ];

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
        position: "fixed",
        top: `${top}px`,
        left: `${left}px`,
        zIndex: 900,
        background: "var(--pb-surface)",
        border: "1px solid var(--pb-border-light)",
        borderRadius: "10px",
        boxShadow: "var(--pb-shadow-md)",
        padding: "8px 10px",
        maxWidth: "min(410px, calc(100vw - 24px))",
        display: "flex",
        flexDirection: "column",
        gap: "7px",
      }}
    >
      {/* Row 1: Primary action buttons */}
      <div style={{ display: "flex", gap: "5px", flexWrap: "wrap", alignItems: "center" }}>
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
        <button
          type="button"
          data-pb-toolbar-primary="1"
          aria-label="关闭选区工具条"
          onClick={onClose}
          style={{
            minHeight: "30px",
            minWidth: "28px",
            padding: "4px 6px",
            borderRadius: "6px",
            border: "1px solid transparent",
            background: "transparent",
            color: "var(--pb-text-muted)",
            cursor: "pointer",
            marginLeft: "auto",
          }}
        >
          ×
        </button>
      </div>

      {/* Inline Mark Composer when user clicked "标记" */}
      {markingMode && (
        <form
          onSubmit={(e) => void handleSubmitMark(e)}
          data-testid="pb-mark-composer"
          style={{
            display: "flex",
            gap: "6px",
            alignItems: "center",
            paddingTop: "6px",
            borderTop: "1px solid var(--pb-border-subtle)",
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
              flex: 1,
              minHeight: "30px",
              padding: "4px 8px",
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
              padding: "4px 10px",
              borderRadius: "6px",
              border: "none",
              background: "var(--pb-accent)",
              color: "var(--pb-accent-contrast)",
              fontWeight: 600,
              fontSize: "0.8rem",
              cursor: submittingMark ? "wait" : "pointer",
              flexShrink: 0,
            }}
          >
            {submittingMark ? "标记中…" : "确定标记"}
          </button>
        </form>
      )}

      {/* Row 2: Smart selection granularity switcher (词 / 句 / 段) + snippet preview */}
      {selection.unitCandidates && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            paddingTop: "5px",
            borderTop: "1px solid var(--pb-border-subtle)",
            fontSize: "0.75rem",
          }}
        >
          <div role="group" aria-label="选区粒度" style={{ display: "inline-flex", alignItems: "center", gap: "3px", flexShrink: 0 }}>
            <span style={{ color: "var(--pb-text-muted)", marginRight: "2px" }}>选区</span>
            {unitLabels.map((u) => {
              const active = activeUnit === u.key;
              return (
                <button
                  key={u.key}
                  type="button"
                  data-testid={`pb-unit-${u.key}`}
                  aria-pressed={active}
                  onClick={() => onChangeUnit(u.key)}
                  style={{
                    minHeight: "24px",
                    minWidth: "28px",
                    padding: "1px 7px",
                    borderRadius: "5px",
                    border: active ? "1px solid var(--pb-accent)" : "1px solid var(--pb-border-subtle)",
                    background: active ? "var(--pb-ai-bg)" : "var(--pb-surface)",
                    color: active ? "var(--pb-accent)" : "var(--pb-text-muted)",
                    fontWeight: active ? 600 : 400,
                    fontSize: "0.74rem",
                    cursor: "pointer",
                  }}
                >
                  {u.label}
                </button>
              );
            })}
          </div>
          <span
            data-testid="pb-selection-preview-text"
            style={{
              color: "var(--pb-text-muted)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontFamily: "var(--pb-font-serif)",
            }}
          >
            “{selection.text.slice(0, 38)}
            {selection.text.length > 38 ? "…" : ""}”
          </span>
        </div>
      )}

      {hasFormula && (
        <div
          data-testid="pb-formula-warning"
          style={{
            fontSize: "0.78rem",
            padding: "4px 7px",
            borderRadius: "5px",
            background: "var(--pb-warn-bg)",
            color: "var(--pb-warn)",
          }}
        >
          包含公式，AI 结果可能不准确
        </div>
      )}

      {unresolved && (
        <div
          role="alert"
          data-testid="pb-selection-unresolved"
          style={{
            fontSize: "0.78rem",
            color: "var(--pb-danger)",
          }}
        >
          {selection.error ?? "无法定位所选文本，请重新选择"}
        </div>
      )}
    </div>
  );
}
