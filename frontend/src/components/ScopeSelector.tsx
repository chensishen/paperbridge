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
        padding: "10px 12px",
        borderBottom: "1px solid var(--pb-border-light)",
        background: "var(--pb-surface)",
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        flexShrink: 0,
      }}
    >
      {/* Row 1: Explain level (入门/学术) + Answer language (简体中文/English) (§9.7) */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
        <div role="group" aria-label="解释级别" style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
          <span style={{ fontSize: "0.76rem", color: "var(--pb-text-muted)" }}>解释级别</span>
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
                  minHeight: "28px",
                  padding: "2px 9px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border)",
                  background: active ? "var(--pb-accent)" : "var(--pb-surface)",
                  color: active ? "var(--pb-accent-contrast)" : "var(--pb-text)",
                  fontWeight: active ? 600 : 400,
                  fontSize: "0.78rem",
                  cursor: "pointer",
                }}
              >
                {lvl === "intro" ? "入门" : "学术"}
              </button>
            );
          })}
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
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
              padding: "2px 6px",
              borderRadius: "5px",
              border: "1px solid var(--pb-border)",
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

      {/* Row 2: Scope Radio Group (disabled items remain focusable with aria-disabled=true & visible reason, §9.7 T-58) */}
      <div role="radiogroup" aria-label="问答范围选择" style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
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
                  padding: "4px 10px",
                  borderRadius: "5px",
                  border: checked ? "2px solid var(--pb-accent)" : "1px solid var(--pb-border-light)",
                  background: !available
                    ? "var(--pb-surface-subtle)"
                    : checked
                      ? "var(--pb-ai-bg)"
                      : "var(--pb-surface)",
                  color: !available ? "var(--pb-text-muted)" : "var(--pb-text)",
                  fontWeight: checked ? 600 : 400,
                  fontSize: "0.8rem",
                  cursor: available ? "pointer" : "not-allowed",
                  opacity: available ? 1 : 0.78,
                }}
              >
                {opt.title}
              </button>
            );
          })}
        </div>

        {/* Permanently visible disable reasons for unavailable scopes (§9.7, T-58) */}
        {scopes &&
          options
            .filter((opt) => !scopes[opt.key].available && scopes[opt.key].reason)
            .map((opt) => (
              <div
                key={`reason-${opt.key}`}
                data-testid={`pb-scope-reason-${opt.key}`}
                style={{ fontSize: "0.75rem", color: "var(--pb-text-muted)" }}
              >
                {opt.title}不可用：{scopes[opt.key].reason}
              </div>
            ))}

        <div
          data-testid="pb-scope-preview"
          style={{
            fontSize: "0.78rem",
            padding: "4px 8px",
            borderRadius: "4px",
            background: "var(--pb-surface-subtle)",
            color: "var(--pb-text)",
          }}
        >
          本次范围：{previewText}
        </div>
      </div>

      {scopes && !scopes.provider.ready && (
        <div
          role="alert"
          data-testid="pb-provider-unconfigured"
          style={{
            fontSize: "0.8rem",
            padding: "6px 8px",
            borderRadius: "5px",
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
