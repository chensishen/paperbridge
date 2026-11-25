import React, { useEffect, useRef } from "react";

export interface ConfirmDialogAction {
  id: string;
  label: string;
  variant?: "primary" | "danger" | "secondary";
  autoFocus?: boolean;
  onClick: () => void;
}

interface ConfirmDialogProps {
  title: string;
  description: React.ReactNode;
  actions: ConfirmDialogAction[];
  onCancel: () => void;
  testId?: string;
}

export function ConfirmDialog({
  title,
  description,
  actions,
  onCancel,
  testId = "pb-confirm-dialog",
}: ConfirmDialogProps): React.ReactElement {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const prevFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    prevFocusedRef.current = document.activeElement as HTMLElement | null;
    const autoBtn = dialogRef.current?.querySelector<HTMLButtonElement>('[data-autofocus="true"]');
    const firstBtn = dialogRef.current?.querySelector<HTMLButtonElement>("button");
    (autoBtn ?? firstBtn)?.focus();

    return () => {
      if (prevFocusedRef.current && document.contains(prevFocusedRef.current)) {
        prevFocusedRef.current.focus();
      }
    };
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key === "Tab" && dialogRef.current) {
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
      onKeyDown={handleKeyDown}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1500,
        background: "rgba(15, 23, 42, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div
        ref={dialogRef}
        style={{
          width: "100%",
          maxWidth: "460px",
          background: "var(--pb-surface)",
          border: "1px solid var(--pb-border)",
          borderRadius: "10px",
          padding: "20px",
          boxShadow: "0 10px 28px rgba(0, 0, 0, 0.22)",
        }}
      >
        <h2 style={{ marginTop: 0, marginBottom: "10px", fontSize: "1.08rem" }}>{title}</h2>
        <div style={{ fontSize: "0.9rem", lineHeight: 1.55, color: "var(--pb-text)" }}>
          {description}
        </div>
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            flexWrap: "wrap",
            gap: "8px",
            marginTop: "18px",
          }}
        >
          {actions.map((act) => {
            const bg =
              act.variant === "danger"
                ? "var(--pb-danger)"
                : act.variant === "primary"
                  ? "var(--pb-accent)"
                  : "var(--pb-surface)";
            const color =
              act.variant === "danger" || act.variant === "primary"
                ? "#ffffff"
                : "var(--pb-text)";
            return (
              <button
                key={act.id}
                type="button"
                data-autofocus={act.autoFocus ? "true" : undefined}
                data-testid={`pb-dialog-action-${act.id}`}
                onClick={act.onClick}
                style={{
                  minHeight: "34px",
                  minWidth: "72px",
                  padding: "6px 14px",
                  borderRadius: "6px",
                  border:
                    act.variant === "danger" || act.variant === "primary"
                      ? "none"
                      : "1px solid var(--pb-border)",
                  background: bg,
                  color,
                  fontWeight: act.variant === "primary" || act.variant === "danger" ? 600 : 500,
                  cursor: "pointer",
                }}
              >
                {act.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
