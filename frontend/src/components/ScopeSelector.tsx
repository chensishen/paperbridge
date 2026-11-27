import React from "react";
import { ScopesResponse } from "../api/client";

export type ScopeType = "selection" | "chapter" | "paper";
export type ExplainLevel = "intro" | "academic";
export type AnswerLanguage = "zh" | "en";

interface ScopeSelectorProps {
  selectedScope: ScopeType;
  scopes: ScopesResponse | null;
  onChangeScope: (scope: ScopeType) => void;
}

export function ScopeSelector({
  selectedScope,
  scopes,
  onChangeScope,
}: ScopeSelectorProps): React.ReactElement {
  const options: { key: ScopeType; title: string }[] = [
    { key: "selection", title: "选中文本" },
    { key: "chapter", title: "当前章节" },
    { key: "paper", title: "全文" },
  ];

  return (
    <div
      data-testid="pb-scope-controls"
      style={{
        display: "inline-flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "4px",
      }}
    >
      {/* Compact Scope Segmented Control — sits directly before 入门/学术 in the ask toolbar */}
      <div
        role="radiogroup"
        aria-label="问答范围选择"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "2px",
          padding: "2px",
          borderRadius: "6px",
          background: "var(--pb-surface-subtle)",
          border: "1px solid var(--pb-border-subtle)",
        }}
      >
        {options.map((opt) => {
          const info = scopes?.[opt.key];
          const available = info ? info.available : opt.key !== "selection";
          const checked = selectedScope === opt.key && available;
          return (
            <button
              key={opt.key}
              type="button"
              role="radio"
              tabIndex={0}
              aria-checked={checked}
              aria-disabled={!available}
              title={!available && info?.reason ? info.reason : info?.label ?? undefined}
              data-testid={`pb-scope-radio-${opt.key}`}
              onClick={() => {
                if (available) onChangeScope(opt.key);
              }}
              style={{
                minHeight: "26px",
                padding: "2px 6px",
                borderRadius: "5px",
                border: checked ? "1px solid var(--pb-accent)" : "1px solid transparent",
                background: checked ? "var(--pb-surface)" : "transparent",
                color: !available
                  ? "var(--pb-text-muted)"
                  : checked
                    ? "var(--pb-accent)"
                    : "var(--pb-text)",
                fontWeight: checked ? 600 : 400,
                fontSize: "0.74rem",
                whiteSpace: "nowrap",
                boxShadow: checked ? "var(--pb-shadow-sm)" : "none",
                cursor: available ? "pointer" : "not-allowed",
                opacity: available ? 1 : 0.72,
              }}
            >
              {opt.title}
            </button>
          );
        })}
      </div>

      {scopes && !scopes.provider.ready && (
        <div
          role="alert"
          data-testid="pb-provider-unconfigured"
          style={{
            width: "100%",
            fontSize: "0.78rem",
            padding: "6px 8px",
            borderRadius: "6px",
            background: "var(--pb-warn-bg)",
            color: "var(--pb-warn)",
            border: "1px solid var(--pb-warn)",
          }}
        >
          {scopes.provider.reason ?? "尚未配置模型，见设置"}
        </div>
      )}
    </div>
  );
}
