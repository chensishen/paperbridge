import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnchorObject } from "../api/client";
import { SelectionState } from "../store/appStore";
import { TranslateEngine } from "../utils/defaultTranslator";

export interface InlineTranslationResult {
  text: string;
  demo: boolean;
  provider: string;
  engine: TranslateEngine;
}

interface SelectionToolbarProps {
  selection: SelectionState;
  translateEngine: TranslateEngine;
  onChangeTranslateEngine: (engine: TranslateEngine) => void;
  onAction: (action: "explain" | "ask") => void;
  onTranslateInline: (
    anchor: AnchorObject,
    engine: TranslateEngine
  ) => Promise<InlineTranslationResult>;
  onCreateMark: (
    annotation: string,
    translation?: InlineTranslationResult | null
  ) => Promise<void>;
  onClose: () => void;
}

export function SelectionToolbar({
  selection,
  translateEngine,
  onChangeTranslateEngine,
  onAction,
  onTranslateInline,
  onCreateMark,
  onClose,
}: SelectionToolbarProps): React.ReactElement {
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const markInputRef = useRef<HTMLInputElement | null>(null);
  const [markingMode, setMarkingMode] = useState(false);
  const [markNote, setMarkNote] = useState("");
  const [submittingMark, setSubmittingMark] = useState(false);

  // Inline quick-translation dropdown state (never enters AI Q&A panel!)
  const [translating, setTranslating] = useState(false);
  const [translationResult, setTranslationResult] = useState<InlineTranslationResult | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [copiedTr, setCopiedTr] = useState(false);
  const translateReqSeqRef = useRef(0);

  // Floating position right below the selected text region
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 96, left: 320 });

  const unresolved = !selection.resolving && (Boolean(selection.error) || !selection.anchor);
  const hasFormula = Boolean(selection.anchor?.has_formula);

  // Reset inline states when selection changes
  useEffect(() => {
    setMarkingMode(false);
    setMarkNote("");
    setTranslating(false);
    setTranslationResult(null);
    setTranslationError(null);
    setCopiedTr(false);
  }, [selection.text, selection.page]);

  // Compute clamped floating dropdown coordinates right below `selection.rect`
  useLayoutEffect(() => {
    const computePos = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const el = toolbarRef.current;
      const cardW = el ? el.offsetWidth : 340;
      const cardH = el ? el.offsetHeight : 52;
      const margin = 12;

      if (selection.rect) {
        let left = selection.rect.left;
        left = Math.max(margin, Math.min(vw - cardW - margin, left));

        let top = selection.rect.bottom + 8;
        // Flip above selection only if dropdown would clip off the bottom of viewport
        if (top + cardH + margin > vh && selection.rect.top - cardH - 8 >= 56) {
          top = selection.rect.top - cardH - 8;
        }
        top = Math.max(56, Math.min(vh - cardH - margin, top));
        setPos({ top: Math.round(top), left: Math.round(left) });
      } else {
        setPos({
          top: 96,
          left: Math.max(margin, Math.round((vw - cardW) / 2)),
        });
      }
    };
    computePos();
    window.addEventListener("resize", computePos);
    return () => window.removeEventListener("resize", computePos);
  }, [selection.rect, markingMode, translationResult, translating, translationError]);

  useEffect(() => {
    if (markingMode) {
      markInputRef.current?.focus();
    }
  }, [markingMode]);

  useEffect(() => {
    if (
      !selection.resolving &&
      selection.anchor &&
      toolbarRef.current &&
      !markingMode &&
      !translating &&
      !translationResult
    ) {
      const active = document.activeElement;
      if (!active || !toolbarRef.current.contains(active)) {
        const firstBtn = toolbarRef.current.querySelector<HTMLButtonElement>(
          '[data-pb-toolbar-primary="1"]'
        );
        firstBtn?.focus({ preventScroll: true });
      }
    }
  }, [selection.resolving, selection.anchor, markingMode, translating, translationResult]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (markingMode) {
          setMarkingMode(false);
        } else if (translationResult || translationError) {
          setTranslationResult(null);
          setTranslationError(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, markingMode, translationResult, translationError]);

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

  const runTranslate = async (engine: TranslateEngine) => {
    if (!selection.anchor || unresolved || selection.resolving) return;
    setMarkingMode(false);
    setTranslationError(null);
    setCopiedTr(false);
    setTranslating(true);
    const seq = ++translateReqSeqRef.current;
    try {
      const res = await onTranslateInline(selection.anchor, engine);
      if (translateReqSeqRef.current === seq) {
        setTranslationResult(res);
      }
    } catch (err) {
      if (translateReqSeqRef.current === seq) {
        setTranslationError(err instanceof Error ? err.message : "翻译失败，请重试。");
      }
    } finally {
      if (translateReqSeqRef.current === seq) {
        setTranslating(false);
      }
    }
  };

  const handleSubmitMark = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (unresolved || selection.resolving || submittingMark) return;
    setSubmittingMark(true);
    try {
      await onCreateMark(markNote.trim(), translationResult);
    } finally {
      setSubmittingMark(false);
    }
  };

  const btnStyle = (
    disabled: boolean,
    variant: "default" | "primary" | "mark" | "active" = "default"
  ): React.CSSProperties => ({
    minHeight: "29px",
    minWidth: "46px",
    padding: "3px 10px",
    borderRadius: "7px",
    border: disabled
      ? "1px solid var(--pb-border-light)"
      : variant === "primary"
        ? "1px solid var(--pb-accent)"
        : variant === "mark"
          ? "1px solid #ca8a04"
          : variant === "active"
            ? "1px solid var(--pb-accent)"
            : "1px solid var(--pb-border-light)",
    background: disabled
      ? "var(--pb-surface-subtle)"
      : variant === "primary"
        ? "var(--pb-accent)"
        : variant === "mark"
          ? "var(--pb-warn-bg)"
          : variant === "active"
            ? "var(--pb-ai-bg)"
            : "var(--pb-surface)",
    color: disabled
      ? "var(--pb-text-muted)"
      : variant === "primary"
        ? "var(--pb-accent-contrast)"
        : variant === "mark"
          ? "var(--pb-warn)"
          : variant === "active"
            ? "var(--pb-accent)"
            : "var(--pb-text)",
    cursor: disabled ? "not-allowed" : "pointer",
    fontWeight: variant === "default" ? 500 : 600,
    fontSize: "0.8rem",
    whiteSpace: "nowrap",
  });

  const showTrDropdown = translating || translationResult !== null || translationError !== null;

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="选区操作工具条"
      data-testid="pb-selection-toolbar"
      onKeyDown={handleArrowNav}
      onMouseDown={(e) => {
        // Keep browser text selection highlight visible while interacting with dropdown buttons
        if ((e.target as HTMLElement)?.tagName !== "INPUT") {
          e.preventDefault();
        }
      }}
      style={{
        position: "fixed",
        top: `${pos.top}px`,
        left: `${pos.left}px`,
        zIndex: 950,
        maxWidth: "min(440px, calc(100vw - 24px))",
        background: "var(--pb-surface)",
        border: "1px solid var(--pb-border)",
        borderRadius: "10px",
        boxShadow: "0 10px 28px rgba(15, 23, 42, 0.16)",
        padding: "7px 9px",
        display: "flex",
        flexDirection: "column",
        gap: "7px",
      }}
    >
      {/* Row 1: Compact action buttons (Explain / Ask / Translate / Mark / Close) */}
      <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }}>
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
          data-testid="pb-toolbar-translate-btn"
          aria-expanded={showTrDropdown}
          aria-disabled={unresolved || selection.resolving}
          onClick={() => {
            if (unresolved || selection.resolving) return;
            void runTranslate(translateEngine);
          }}
          style={btnStyle(unresolved || selection.resolving, showTrDropdown ? "active" : "default")}
        >
          翻译
        </button>
        <button
          type="button"
          data-pb-toolbar-primary="1"
          data-testid="pb-toolbar-mark-btn"
          aria-expanded={markingMode}
          aria-disabled={unresolved || selection.resolving}
          onClick={() => {
            if (!unresolved && !selection.resolving) {
              setMarkingMode((v) => !v);
            }
          }}
          style={btnStyle(unresolved || selection.resolving, "mark")}
        >
          标记
        </button>

        <span
          data-testid="pb-selection-preview-text"
          title={selection.text}
          style={{
            flex: 1,
            minWidth: "48px",
            maxWidth: "150px",
            fontSize: "0.74rem",
            color: "var(--pb-text-muted)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            paddingLeft: "4px",
            fontFamily: "var(--pb-font-serif)",
          }}
        >
          “{selection.text.slice(0, 48)}
          {selection.text.length > 48 ? "…" : ""}”
        </span>

        <button
          type="button"
          data-pb-toolbar-primary="1"
          aria-label="关闭选区工具条"
          onClick={onClose}
          style={{
            minHeight: "26px",
            minWidth: "26px",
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

      {/* Formula / unresolved compact notices */}
      {(hasFormula || unresolved) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
          {hasFormula && (
            <span
              data-testid="pb-formula-warning"
              style={{
                fontSize: "0.72rem",
                padding: "2px 7px",
                borderRadius: "5px",
                background: "var(--pb-warn-bg)",
                color: "var(--pb-warn)",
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
                fontSize: "0.74rem",
                color: "var(--pb-danger)",
              }}
            >
              {selection.error ?? "无法定位所选文本，请重新选择"}
            </span>
          )}
        </div>
      )}

      {/* Dropdown Panel A: Consolidated Mark & Save composer */}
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
            placeholder="输入标记说明（可留空直接标记并保存到笔记）…"
            value={markNote}
            onChange={(e) => setMarkNote(e.target.value)}
            style={{
              flex: 1,
              minWidth: "160px",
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
              padding: "3px 11px",
              borderRadius: "6px",
              border: "none",
              background: "var(--pb-accent)",
              color: "var(--pb-accent-contrast)",
              fontWeight: 600,
              fontSize: "0.8rem",
              cursor: submittingMark ? "wait" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {submittingMark ? "标记中…" : "确定标记"}
          </button>
        </form>
      )}

      {/* Dropdown Panel B: Inline Translation Card (uses Default Translation System or optional AI Translation; never enters AI Q&A!) */}
      {showTrDropdown && (
        <div
          data-testid="pb-selection-translation-card"
          style={{
            paddingTop: "7px",
            borderTop: "1px solid var(--pb-border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "6px",
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
              <span
                style={{
                  fontSize: "0.72rem",
                  padding: "1px 6px",
                  borderRadius: "4px",
                  background: "var(--pb-surface-subtle)",
                  color: "var(--pb-accent)",
                  fontWeight: 600,
                }}
              >
                p.{selection.page}
              </span>
              <div
                role="group"
                aria-label="翻译引擎切换"
                style={{
                  display: "inline-flex",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border-light)",
                  overflow: "hidden",
                  background: "var(--pb-surface-subtle)",
                }}
              >
                {(
                  [
                    { id: "default", label: "默认翻译" },
                    { id: "ai", label: "AI 翻译" },
                  ] as const
                ).map((eng) => {
                  const active = translateEngine === eng.id;
                  return (
                    <button
                      key={eng.id}
                      type="button"
                      data-testid={`pb-tr-engine-${eng.id}`}
                      aria-pressed={active}
                      disabled={translating}
                      onClick={() => {
                        onChangeTranslateEngine(eng.id);
                        void runTranslate(eng.id);
                      }}
                      style={{
                        minHeight: "24px",
                        padding: "1px 8px",
                        border: "none",
                        background: active ? "var(--pb-accent)" : "transparent",
                        color: active ? "var(--pb-accent-contrast)" : "var(--pb-text)",
                        fontSize: "0.73rem",
                        fontWeight: active ? 600 : 500,
                        cursor: translating ? "wait" : "pointer",
                      }}
                    >
                      {eng.label}
                    </button>
                  );
                })}
              </div>
              {translationResult?.demo && (
                <span
                  style={{
                    fontSize: "0.7rem",
                    padding: "1px 5px",
                    borderRadius: "4px",
                    border: "1px solid var(--pb-border-light)",
                    color: "var(--pb-text-muted)",
                  }}
                >
                  演示模式
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setTranslationResult(null);
                setTranslationError(null);
              }}
              style={{
                minHeight: "24px",
                padding: "1px 6px",
                borderRadius: "4px",
                border: "none",
                background: "transparent",
                color: "var(--pb-text-muted)",
                fontSize: "0.74rem",
                cursor: "pointer",
              }}
            >
              收起
            </button>
          </div>

          {translating ? (
            <div
              aria-busy="true"
              style={{
                padding: "8px 10px",
                borderRadius: "6px",
                background: "var(--pb-surface-subtle)",
                color: "var(--pb-text-muted)",
                fontSize: "0.82rem",
              }}
            >
              正在使用{translateEngine === "ai" ? " AI " : "默认翻译系统"}翻译…
            </div>
          ) : translationError ? (
            <div
              role="alert"
              style={{
                padding: "8px 10px",
                borderRadius: "6px",
                background: "var(--pb-danger-bg)",
                color: "var(--pb-danger)",
                fontSize: "0.8rem",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "8px",
              }}
            >
              <span>{translationError}</span>
              <button
                type="button"
                onClick={() => void runTranslate(translateEngine)}
                style={{
                  minHeight: "24px",
                  padding: "2px 8px",
                  borderRadius: "4px",
                  border: "1px solid var(--pb-danger)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-danger)",
                  fontSize: "0.74rem",
                  cursor: "pointer",
                }}
              >
                重试
              </button>
            </div>
          ) : translationResult ? (
            <>
              <div
                data-testid="pb-selection-translation-text"
                style={{
                  padding: "8px 10px",
                  borderRadius: "6px",
                  background: "var(--pb-ai-bg)",
                  color: "var(--pb-text)",
                  fontSize: "0.84rem",
                  lineHeight: 1.58,
                  maxHeight: "180px",
                  overflowY: "auto",
                  whiteSpace: "pre-wrap",
                }}
              >
                {translationResult.text}
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "6px" }}>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(translationResult.text);
                      setCopiedTr(true);
                    } catch {
                      // ignore clipboard restrictions
                    }
                  }}
                  style={{
                    minHeight: "26px",
                    padding: "2px 8px",
                    borderRadius: "5px",
                    border: "1px solid var(--pb-border-light)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    fontSize: "0.75rem",
                    cursor: "pointer",
                  }}
                >
                  {copiedTr ? "已复制" : "复制译文"}
                </button>
                <button
                  type="button"
                  data-testid="pb-tr-save-mark-btn"
                  disabled={submittingMark}
                  onClick={() => void handleSubmitMark()}
                  style={{
                    minHeight: "26px",
                    padding: "2px 9px",
                    borderRadius: "5px",
                    border: "1px solid #ca8a04",
                    background: "var(--pb-warn-bg)",
                    color: "var(--pb-warn)",
                    fontWeight: 600,
                    fontSize: "0.75rem",
                    cursor: submittingMark ? "wait" : "pointer",
                  }}
                >
                  记为标记
                </button>
              </div>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
