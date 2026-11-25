import React from "react";
import { AnswerItem, EvidenceItem, SelectionTranslationItem } from "../api/client";
import { EvidenceCard } from "./EvidenceCard";

interface AnswerPanelProps {
  answers: AnswerItem[];
  selectionTranslations: SelectionTranslationItem[];
  paperFileMissing: boolean;
  onJumpToEvidence: (ev: EvidenceItem, triggerEl: HTMLElement) => void;
  onJumpToPage: (page: number, bboxes: number[][], quote: string, triggerEl: HTMLElement) => void;
  onSaveAnswerAsNote: (answer: AnswerItem) => void;
  onSaveTranslationAsNote: (tr: SelectionTranslationItem) => void;
  onPickStarterQuestion?: (q: string) => void;
}

const STARTER_QUESTIONS = [
  "总结本节的核心观点与主要贡献",
  "这一部分提出了什么方法或关键设计？",
  "文中给出了哪些关键实验结果或局限性？",
];

export function AnswerPanel({
  answers,
  selectionTranslations,
  paperFileMissing,
  onJumpToEvidence,
  onJumpToPage,
  onSaveAnswerAsNote,
  onSaveTranslationAsNote,
  onPickStarterQuestion,
}: AnswerPanelProps): React.ReactElement {
  const isEmpty = answers.length === 0 && selectionTranslations.length === 0;

  if (isEmpty) {
    return (
      <div
        data-testid="pb-assistant-empty"
        style={{
          padding: "16px 14px",
          borderRadius: "10px",
          border: "1px solid var(--pb-border-subtle)",
          background: "var(--pb-surface-subtle)",
          fontSize: "0.84rem",
          lineHeight: 1.6,
          color: "var(--pb-text-muted)",
          display: "flex",
          flexDirection: "column",
          gap: "12px",
        }}
      >
        <div>
          <p style={{ margin: "0 0 6px", fontWeight: 600, fontSize: "0.9rem", color: "var(--pb-text)" }}>
            围绕原文的可核验 AI 助手
          </p>
          <p style={{ margin: 0, fontSize: "0.81rem" }}>
            在左侧 PDF 中划选句子即可一键解释或翻译，也可以直接按“当前章节 / 全文”提问。所有依据均经后端逐字核验并标注页码。
          </p>
        </div>

        {onPickStarterQuestion && (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <span style={{ fontSize: "0.75rem", fontWeight: 600, color: "var(--pb-text-muted)" }}>
              试试快捷提问：
            </span>
            {STARTER_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                className="pb-starter-chip"
                onClick={() => onPickStarterQuestion(q)}
              >
                {q}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div data-testid="pb-answer-list" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      {/* Recent selection translation cards (§9.7, T-33, T-61) */}
      {selectionTranslations.map((tr) => (
        <article
          key={tr.id}
          data-testid="pb-selection-translation-card"
          style={{
            border: "1px solid var(--pb-border-light)",
            borderRadius: "8px",
            padding: "10px 12px",
            background: "var(--pb-surface)",
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center", marginBottom: "6px" }}>
            <span
              style={{
                fontSize: "0.74rem",
                padding: "2px 6px",
                borderRadius: "4px",
                background: "var(--pb-surface-subtle)",
                fontWeight: 600,
              }}
            >
              {tr.scope_label}
            </span>
            <button
              type="button"
              onClick={(e) => onJumpToPage(tr.page, [], tr.anchor.quote, e.currentTarget)}
              style={{
                minHeight: "24px",
                padding: "1px 6px",
                borderRadius: "4px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-accent)",
                fontSize: "0.74rem",
                cursor: "pointer",
              }}
            >
              p.{tr.page}
            </button>
            <span
              style={{
                fontSize: "0.72rem",
                padding: "1px 6px",
                borderRadius: "4px",
                background: "var(--pb-accent)",
                color: "var(--pb-accent-contrast)",
              }}
            >
              AI 生成 · 选区翻译
            </span>
            {tr.demo && (
              <span
                style={{
                  fontSize: "0.72rem",
                  padding: "1px 6px",
                  borderRadius: "4px",
                  border: "1px solid var(--pb-border)",
                }}
              >
                演示模式
              </span>
            )}
          </div>

          <div
            style={{
              padding: "8px 10px",
              borderRadius: "6px",
              background: "var(--pb-ai-bg)",
              fontSize: "0.86rem",
              lineHeight: 1.55,
              whiteSpace: "pre-wrap",
            }}
          >
            {tr.text}
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "8px" }}>
            <button
              type="button"
              data-testid={`pb-save-tr-note-${tr.id}`}
              onClick={() => onSaveTranslationAsNote(tr)}
              style={{
                minHeight: "30px",
                padding: "4px 10px",
                borderRadius: "5px",
                border: "1px solid var(--pb-border)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                fontSize: "0.8rem",
                cursor: "pointer",
              }}
            >
              保存为笔记
            </button>
          </div>
        </article>
      ))}

      {/* Verified Q&A / Explain answer cards (§6.4, §9.4, §9.7) */}
      {answers.map((ans) => {
        const statusInfo =
          ans.support_status === "supported"
            ? {
                icon: "✓",
                label: "已有证据",
                bg: "var(--pb-success-bg)",
                color: "var(--pb-success)",
              }
            : ans.support_status === "partial"
              ? {
                  icon: "⚠",
                  label: "部分证据已隐藏",
                  bg: "var(--pb-warn-bg)",
                  color: "var(--pb-warn)",
                }
              : {
                  icon: "✕",
                  label: "证据不足",
                  bg: "var(--pb-danger-bg)",
                  color: "var(--pb-danger)",
                };

        return (
          <article
            key={ans.id}
            data-testid={`pb-answer-card-${ans.id}`}
            data-support-status={ans.support_status}
            style={{
              border: "1px solid var(--pb-border-subtle)",
              borderRadius: "10px",
              padding: "12px",
              background: "var(--pb-surface)",
              boxShadow: "var(--pb-shadow-sm)",
              display: "flex",
              flexDirection: "column",
              gap: "9px",
            }}
          >
            {/* Scope + Metadata badges */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: "5px", alignItems: "center" }}>
              <span
                data-testid={`pb-answer-scope-${ans.id}`}
                style={{
                  fontSize: "0.75rem",
                  padding: "2px 7px",
                  borderRadius: "4px",
                  background: "var(--pb-surface-subtle)",
                  fontWeight: 600,
                }}
              >
                {ans.scope_label}
              </span>
              {ans.kind === "explain" && ans.explain_level && (
                <span
                  data-testid={`pb-answer-level-${ans.id}`}
                  style={{
                    fontSize: "0.72rem",
                    padding: "2px 6px",
                    borderRadius: "4px",
                    border: "1px solid var(--pb-border-light)",
                  }}
                >
                  {ans.explain_level === "academic" ? "学术" : "入门"}
                </span>
              )}
              <span
                style={{
                  fontSize: "0.72rem",
                  padding: "2px 6px",
                  borderRadius: "4px",
                  background: "var(--pb-accent)",
                  color: "var(--pb-accent-contrast)",
                }}
              >
                AI 生成
              </span>
              {ans.demo && (
                <span
                  data-testid={`pb-answer-demo-${ans.id}`}
                  style={{
                    fontSize: "0.72rem",
                    padding: "2px 6px",
                    borderRadius: "4px",
                    border: "1px solid var(--pb-border)",
                    background: "var(--pb-surface)",
                  }}
                >
                  演示模式
                </span>
              )}
              <span
                data-testid={`pb-answer-status-${ans.id}`}
                style={{
                  fontSize: "0.74rem",
                  fontWeight: 600,
                  padding: "2px 7px",
                  borderRadius: "4px",
                  background: statusInfo.bg,
                  color: statusInfo.color,
                  border: `1px solid ${statusInfo.color}`,
                }}
              >
                {statusInfo.icon} {statusInfo.label}
              </span>
            </div>

            {/* Question */}
            <div style={{ fontWeight: 600, fontSize: "0.88rem" }}>{ans.question}</div>

            {/* Unsupported vs Supported/Partial body (§6.4, T-28, T-29) */}
            {ans.support_status === "unsupported" ? (
              <div data-testid={`pb-unsupported-box-${ans.id}`}>
                <div
                  role="status"
                  style={{
                    padding: "8px 10px",
                    borderRadius: "6px",
                    background: "var(--pb-danger-bg)",
                    color: "var(--pb-danger)",
                    border: "1px solid var(--pb-danger)",
                    fontSize: "0.84rem",
                    fontWeight: 600,
                    marginBottom: "8px",
                  }}
                >
                  证据不足：未能在所选范围内找到可核验的原文依据
                </div>
                <details data-testid={`pb-unsupported-details-${ans.id}`}>
                  <summary style={{ cursor: "pointer", fontSize: "0.8rem", color: "var(--pb-text-muted)" }}>
                    未经证据支持的模型回答（仅供参考）
                  </summary>
                  <div
                    style={{
                      marginTop: "6px",
                      padding: "8px 10px",
                      borderRadius: "6px",
                      background: "var(--pb-surface-subtle)",
                      fontSize: "0.84rem",
                      whiteSpace: "pre-wrap",
                      lineHeight: 1.5,
                    }}
                  >
                    {ans.answer_text}
                  </div>
                </details>
              </div>
            ) : (
              <>
                {ans.support_status === "partial" && ans.dropped_evidence > 0 && (
                  <div
                    data-testid={`pb-partial-warning-${ans.id}`}
                    style={{
                      padding: "6px 8px",
                      borderRadius: "5px",
                      background: "var(--pb-warn-bg)",
                      color: "var(--pb-warn)",
                      fontSize: "0.78rem",
                    }}
                  >
                    有 {ans.dropped_evidence} 条引用未通过校验，已隐藏
                  </div>
                )}

                <div
                  data-testid={`pb-answer-text-${ans.id}`}
                  style={{
                    padding: "8px 10px",
                    borderRadius: "6px",
                    background: "var(--pb-ai-bg)",
                    fontSize: "0.86rem",
                    lineHeight: 1.55,
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {ans.answer_text}
                </div>

                {/* Verified Evidence Cards (§9.4, T-32, T-61) */}
                {ans.evidence.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <div style={{ fontSize: "0.76rem", fontWeight: 600, color: "var(--pb-text-muted)" }}>
                      已核验原文证据（{ans.evidence.length}）
                    </div>
                    {ans.evidence.map((ev) => (
                      <EvidenceCard
                        key={ev.id}
                        evidence={ev}
                        paperFileMissing={paperFileMissing}
                        onJumpToSource={onJumpToEvidence}
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                data-testid={`pb-save-answer-note-${ans.id}`}
                onClick={() => onSaveAnswerAsNote(ans)}
                style={{
                  minHeight: "30px",
                  padding: "4px 10px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontSize: "0.8rem",
                  cursor: "pointer",
                }}
              >
                保存为笔记
              </button>
            </div>
          </article>
        );
      })}
    </div>
  );
}
