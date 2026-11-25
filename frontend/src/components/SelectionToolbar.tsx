import React, { useEffect, useRef } from "react";
import { SelectionState } from "../store/appStore";

interface SelectionToolbarProps {
  selection: SelectionState;
  onAction: (action: "explain" | "ask" | "translate" | "save") => void;
  onClose: () => void;
}

export function SelectionToolbar({
  selection,
  onAction,
  onClose,
}: SelectionToolbarProps): React.ReactElement {
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const unresolved = !selection.resolving && (Boolean(selection.error) || !selection.anchor);
  const hasFormula = Boolean(selection.anchor?.has_formula);

  useEffect(() => {
    if (!selection.resolving && selection.anchor && toolbarRef.current) {
      const active = document.activeElement;
      if (!active || !toolbarRef.current.contains(active)) {
        const firstBtn = toolbarRef.current.querySelector<HTMLButtonElement>("button");
        firstBtn?.focus();
      }
    }
  }, [selection.resolving, selection.anchor]);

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

  const handleArrowNav = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const buttons = Array.from(
      toolbarRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []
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
    const placeAbove = rect.top > 120;
    top = placeAbove ? Math.max(62, rect.top - 56) : Math.min(window.innerHeight - 80, rect.bottom + 10);
    left = Math.max(12, Math.min(window.innerWidth - 310, rect.left));
  }

  const btnStyle = (disabled: boolean, primary = false): React.CSSProperties => ({
    minHeight: "32px",
    minWidth: "56px",
    padding: "4px 11px",
    borderRadius: "7px",
    border: primary && !disabled ? "1px solid var(--pb-accent)" : "1px solid var(--pb-border-light)",
    background: disabled
      ? "var(--pb-surface-subtle)"
      : primary
        ? "var(--pb-accent)"
        : "var(--pb-surface)",
    color: disabled
      ? "var(--pb-text-muted)"
      : primary
        ? "var(--pb-accent-contrast)"
        : "var(--pb-text)",
    cursor: disabled ? "not-allowed" : "pointer",
    fontWeight: primary ? 600 : 500,
    fontSize: "0.82rem",
  });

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
        padding: "7px 9px",
        maxWidth: "min(380px, calc(100vw - 24px))",
      }}
    >
      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
        <button
          type="button"
          aria-disabled={unresolved || selection.resolving}
          onClick={() => {
            if (!unresolved && !selection.resolving) onAction("explain");
          }}
          style={btnStyle(unresolved || selection.resolving, true)}
        >
          解释
        </button>
        <button
          type="button"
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
          aria-label="关闭选区工具条"
          onClick={onClose}
          style={{
            minHeight: "30px",
            minWidth: "30px",
            padding: "4px 8px",
            borderRadius: "5px",
            border: "1px solid transparent",
            background: "transparent",
            color: "var(--pb-text-muted)",
            cursor: "pointer",
          }}
        >
          ×
        </button>
      </div>

      {hasFormula && (
        <div
          data-testid="pb-formula-warning"
          style={{
            marginTop: "6px",
            fontSize: "0.78rem",
            padding: "3px 6px",
            borderRadius: "4px",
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
            marginTop: "6px",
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
