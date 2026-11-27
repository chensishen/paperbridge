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

  const activeInfo = scopes ? scopes[selectedScope] : null;
  const previewText =
    activeInfo && activeInfo.available
      ? `${activeInfo.label ?? selectedScope}（共 ${activeInfo.paragraph_count} 段）`
      : activeInfo?.reason ?? "正在计算范围…";

  return (
    <div
      data-testid="pb-scope-controls"
      style={{
        padding: "10px 12px",
        borderBottom: "1px solid var(--pb-border-subtle)",
        background: "var(--pb-surface)",
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        flexShrink: 0,
      }}
    >
      {/* Scope Segmented Control */}
      <div role="radiogroup" aria-label="问答范围选择" style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, 1fr)",
            gap: "4px",
            padding: "3px",
            borderRadius: "8px",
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
                title={!available && info?.reason ? info.reason : undefined}
                data-testid={`pb-scope-radio-${opt.key}`}
                onClick={() => {
                  if (available) onChangeScope(opt.key);
                }}
                style={{
                  minHeight: "30px",
                  padding: "4px 6px",
                  borderRadius: "6px",
                  border: checked ? "1px solid var(--pb-accent)" : "1px solid transparent",
                  background: checked ? "var(--pb-surface)" : "transparent",
                  color: !available
                    ? "var(--pb-text-muted)"
                    : checked
                      ? "var(--pb-accent)"
                      : "var(--pb-text)",
                  fontWeight: checked ? 600 : 500,
                  fontSize: "0.8rem",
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

        {/* Active context summary chip */}
        <div
          data-testid="pb-scope-preview"
          style={{
            fontSize: "0.78rem",
            padding: "6px 9px",
            borderRadius: "6px",
            background: "var(--pb-ai-bg)",
            border: "1px solid var(--pb-border-subtle)",
            color: "var(--pb-text)",
            lineHeight: 1.4,
          }}
        >
          <span style={{ color: "var(--pb-text-muted)", fontWeight: 500 }}>本次范围：</span>
          <strong>{previewText}</strong>
        </div>
      </div>

      {scopes && !scopes.provider.ready && (
        <div
          role="alert"
          data-testid="pb-provider-unconfigured"
          style={{
            fontSize: "0.8rem",
            padding: "7px 10px",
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
