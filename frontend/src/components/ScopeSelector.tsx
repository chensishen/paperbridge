import React from "react";
import { ScopesResponse } from "../api/client";

export type ScopeType = "selection" | "chapter" | "paper";
export type ExplainLevel = "intro" | "academic";
export type AnswerLanguage = "zh" | "en";

interface ScopeSelectorProps {
  explainLevel: ExplainLevel;
  answerLanguage: AnswerLanguage;
  selectedScope: ScopeType;
  scopes: ScopesResponse | null;
  onChangeExplainLevel: (lvl: ExplainLevel) => void;
  onChangeAnswerLanguage: (lang: AnswerLanguage) => void;
  onChangeScope: (scope: ScopeType) => void;
}

export function ScopeSelector({
  explainLevel,
  answerLanguage,
  selectedScope,
  scopes,
  onChangeExplainLevel,
  onChangeAnswerLanguage,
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
        padding: "12px",
        borderBottom: "1px solid var(--pb-border-subtle)",
        background: "var(--pb-surface)",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
        flexShrink: 0,
      }}
    >
      {/* Row 1: Scope Segmented Control — primary mental model (disabled items remain focusable with aria-disabled=true & visible reason, §9.7 T-58) */}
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

        {/* Permanently visible disable reasons for unavailable scopes (§9.7, T-58) */}
        {scopes &&
          options
            .filter((opt) => !scopes[opt.key].available && scopes[opt.key].reason)
            .map((opt) => (
              <div
                key={`reason-${opt.key}`}
                data-testid={`pb-scope-reason-${opt.key}`}
                style={{ fontSize: "0.75rem", color: "var(--pb-text-muted)", paddingLeft: "2px" }}
              >
                • {opt.title}不可用：{scopes[opt.key].reason}
              </div>
            ))}
      </div>

      {/* Row 2: Compact Explain Level + Answer Language bar (§9.7) */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          flexWrap: "wrap",
          paddingTop: "4px",
          borderTop: "1px solid var(--pb-border-subtle)",
        }}
      >
        <div role="group" aria-label="解释级别" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <span style={{ fontSize: "0.76rem", color: "var(--pb-text-muted)" }}>解释级别</span>
          <div
            style={{
              display: "inline-flex",
              padding: "2px",
              borderRadius: "6px",
              background: "var(--pb-surface-subtle)",
              border: "1px solid var(--pb-border-subtle)",
              gap: "2px",
            }}
          >
            {(["intro", "academic"] as ExplainLevel[]).map((lvl) => {
              const active = explainLevel === lvl;
              return (
                <button
                  key={lvl}
                  type="button"
                  data-testid={`pb-level-${lvl}`}
                  aria-pressed={active}
                  onClick={() => onChangeExplainLevel(lvl)}
                  style={{
                    minHeight: "26px",
                    padding: "2px 9px",
                    borderRadius: "5px",
                    border: active ? "1px solid var(--pb-accent)" : "1px solid transparent",
                    background: active ? "var(--pb-accent)" : "transparent",
                    color: active ? "var(--pb-accent-contrast)" : "var(--pb-text)",
                    fontWeight: active ? 600 : 400,
                    fontSize: "0.76rem",
                    cursor: "pointer",
                  }}
                >
                  {lvl === "intro" ? "入门" : "学术"}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
          <label htmlFor="pb-answer-lang" style={{ fontSize: "0.76rem", color: "var(--pb-text-muted)" }}>
            回答语言
          </label>
          <select
            id="pb-answer-lang"
            data-testid="pb-answer-lang-select"
            value={answerLanguage}
            onChange={(e) => onChangeAnswerLanguage(e.target.value as AnswerLanguage)}
            style={{
              minHeight: "28px",
              padding: "2px 8px",
              borderRadius: "6px",
              border: "1px solid var(--pb-border-light)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              fontSize: "0.78rem",
            }}
          >
            <option value="zh">简体中文</option>
            <option value="en">English</option>
          </select>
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
