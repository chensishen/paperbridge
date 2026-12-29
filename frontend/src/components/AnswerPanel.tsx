import React from "react";
import { AnswerItem, EvidenceItem } from "../api/client";
import { EvidenceCard } from "./EvidenceCard";

interface AnswerPanelProps {
  answers: AnswerItem[];
  paperFileMissing: boolean;
  onJumpToEvidence: (ev: EvidenceItem, triggerEl: HTMLElement) => void;
  onSaveAnswerAsNote: (answer: AnswerItem) => void;
  onPickStarterQuestion?: (q: string) => void;
}

const STARTER_QUESTIONS = [
  "总结本节的核心观点与主要贡献",
  "这一部分提出了什么方法或关键设计？",
  "文中给出了哪些关键实验结果或局限性？",
];

const METRIC_RE = /(\+?\d+(?:\.\d+)?\s*(?:BLEU|ROUGE|F1|%|ms|s|GB|MB|块\s*GPU|个?\s*GPU|天|小时|倍|层))/g;
const CAVEAT_RE = /^(?:摘录未包含|文中未提及|所选范围(?:内)?未|注意：|注：|限制：)/;

function highlightMetrics(text: string): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  METRIC_RE.lastIndex = 0;
  let match: RegExpExecArray | null = METRIC_RE.exec(text);
  while (match !== null) {
    if (match.index > cursor) {
      parts.push(text.slice(cursor, match.index));
    }
    parts.push(
      <span key={match.index} className="pb-qa-metric">
        {match[0]}
      </span>
    );
    cursor = match.index + match[0].length;
    match = METRIC_RE.exec(text);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

function splitAnswerParagraphs(raw: string): { text: string; isNote: boolean }[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  // Respect explicit multi-paragraph formatting if present
  if (trimmed.includes("\n")) {
    return trimmed
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((text) => ({ text, isNote: CAVEAT_RE.test(text) }));
  }

  // Short answers stay as a single paragraph
  if (trimmed.length < 110) {
    return [{ text: trimmed, isNote: CAVEAT_RE.test(trimmed) }];
  }

  // Split dense single-block prose by Chinese sentence terminator without losing characters
  const sentences = trimmed.match(/[^。！？]+[。！？]?/g) ?? [trimmed];
  const groups: { text: string; isNote: boolean }[] = [];
  let bucket = "";

  sentences.forEach((s) => {
    const clean = s.trim();
    if (!clean) return;
    if (CAVEAT_RE.test(clean)) {
      if (bucket) {
        groups.push({ text: bucket, isNote: false });
        bucket = "";
      }
      groups.push({ text: clean, isNote: true });
      return;
    }
    if (bucket && bucket.length + clean.length > 145) {
      groups.push({ text: bucket, isNote: false });
      bucket = clean;
    } else {
      bucket += clean;
    }
  });
  if (bucket) {
    groups.push({ text: bucket, isNote: false });
  }
  return groups;
}

export function AnswerPanel({
  answers,
  paperFileMissing,
  onJumpToEvidence,
  onSaveAnswerAsNote,
  onPickStarterQuestion,
}: AnswerPanelProps): React.ReactElement {
  const isEmpty = answers.length === 0;

  if (isEmpty) {
    return (
      <div
        data-testid="pb-assistant-empty"
        style={{
          padding: "16px 14px",
          borderRadius: "16px",
          border: "none",
          background: "var(--pb-ai-bg)",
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
            在左侧 PDF 中划选句子即可一键 AI 解释或提问，也可以直接按“当前章节 / 全文”提问。所有依据均经后端逐字核验并标注页码。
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
      {/* Scheme C: Three-layer Q/A card (Question Header / Answer + Evidence Body / Meta Footer) */}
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

        const paragraphs =
          ans.support_status === "unsupported" ? [] : splitAnswerParagraphs(ans.answer_text);

        return (
          <article
            key={ans.id}
            data-testid={`pb-answer-card-${ans.id}`}
            data-support-status={ans.support_status}
            className="pb-qa-card"
          >
            {/* Layer 1: Question header */}
            <header className="pb-qa-top">
              <div className="pb-qa-q-wrap">
                <span className="pb-qa-q-badge" aria-hidden="true">
                  Q
                </span>
                <span className="pb-qa-q-text">{ans.question}</span>
              </div>

              <div className="pb-qa-top-meta">
                {ans.kind === "explain" && ans.explain_level && (
                  <span
                    data-testid={`pb-answer-level-${ans.id}`}
                    style={{
                      fontSize: "0.7rem",
                      padding: "2px 7px",
                      borderRadius: "999px",
                      background: "var(--pb-surface)",
                      color: "var(--pb-text-muted)",
                      fontWeight: 500,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {ans.explain_level === "academic" ? "学术" : "入门"}
                  </span>
                )}
                {ans.demo && (
                  <span
                    data-testid={`pb-answer-demo-${ans.id}`}
                    style={{
                      fontSize: "0.7rem",
                      padding: "2px 7px",
                      borderRadius: "999px",
                      background: "var(--pb-surface)",
                      color: "var(--pb-text-muted)",
                      fontWeight: 500,
                      whiteSpace: "nowrap",
                    }}
                  >
                    演示模式
                  </span>
                )}
                <span
                  data-testid={`pb-answer-scope-${ans.id}`}
                  title={ans.scope_label}
                  style={{
                    fontSize: "0.71rem",
                    padding: "2px 9px",
                    borderRadius: "999px",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    boxShadow: "var(--pb-shadow-sm)",
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    maxWidth: "100%",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    display: "inline-block",
                  }}
                >
                  {ans.scope_label}
                </span>
              </div>
            </header>

            {/* Layer 2: Structured answer body + compact Evidence Scheme B list */}
            <div className="pb-qa-mid">
              {ans.support_status === "unsupported" ? (
                <div data-testid={`pb-unsupported-box-${ans.id}`}>
                  <div
                    role="status"
                    style={{
                      padding: "10px 12px",
                      borderRadius: "12px",
                      background: "var(--pb-danger-bg)",
                      color: "var(--pb-danger)",
                      border: "1px solid color-mix(in srgb, var(--pb-danger) 24%, transparent)",
                      fontSize: "0.82rem",
                      fontWeight: 600,
                      marginBottom: "8px",
                    }}
                  >
                    证据不足：未能在所选范围内找到可核验的原文依据
                  </div>
                  <details data-testid={`pb-unsupported-details-${ans.id}`}>
                    <summary style={{ cursor: "pointer", fontSize: "0.79rem", color: "var(--pb-text-muted)" }}>
                      未经证据支持的模型回答（仅供参考）
                    </summary>
                    <div
                      style={{
                        marginTop: "6px",
                        padding: "9px 11px",
                        borderRadius: "10px",
                        background: "var(--pb-surface-subtle)",
                        fontSize: "0.82rem",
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
                        padding: "6px 10px",
                        borderRadius: "10px",
                        background: "var(--pb-warn-bg)",
                        color: "var(--pb-warn)",
                        fontSize: "0.76rem",
                      }}
                    >
                      有 {ans.dropped_evidence} 条引用未通过校验，已隐藏
                    </div>
                  )}

                  <div data-testid={`pb-answer-text-${ans.id}`} className="pb-qa-body">
                    {paragraphs.map((p, idx) => (
                      <p
                        key={idx}
                        className={`pb-qa-para${p.isNote ? " pb-qa-para--note" : ""}`}
                      >
                        {p.isNote ? p.text : highlightMetrics(p.text)}
                      </p>
                    ))}
                  </div>

                  {/* Verified Evidence List (Scheme B unified divider card) */}
                  {ans.evidence.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                      <div style={{ fontSize: "0.73rem", fontWeight: 600, color: "var(--pb-text-muted)" }}>
                        已核验原文证据（{ans.evidence.length}）
                      </div>
                      <div className="pb-evidence-list">
                        {ans.evidence.map((ev) => (
                          <EvidenceCard
                            key={ev.id}
                            evidence={ev}
                            paperFileMissing={paperFileMissing}
                            onJumpToSource={onJumpToEvidence}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Layer 3: Metadata & actions footer */}
            <footer className="pb-qa-bot">
              <div className="pb-qa-bot-meta">
                <span
                  style={{
                    fontSize: "0.7rem",
                    padding: "2px 8px",
                    borderRadius: "999px",
                    background: "var(--pb-accent-tonal)",
                    color: "var(--pb-accent-tonal-text)",
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                  }}
                >
                  AI 生成
                </span>
                <span
                  data-testid={`pb-answer-status-${ans.id}`}
                  style={{
                    fontSize: "0.7rem",
                    fontWeight: 600,
                    padding: "2px 8px",
                    borderRadius: "999px",
                    background: statusInfo.bg,
                    color: statusInfo.color,
                    border: "none",
                    whiteSpace: "nowrap",
                  }}
                >
                  {statusInfo.icon} {statusInfo.label}
                </span>
              </div>

              <button
                type="button"
                data-testid={`pb-save-answer-note-${ans.id}`}
                onClick={() => onSaveAnswerAsNote(ans)}
                style={{
                  minHeight: "28px",
                  padding: "3px 12px",
                  borderRadius: "999px",
                  border: "none",
                  background: "var(--pb-surface)",
                  color: "var(--pb-accent)",
                  boxShadow: "var(--pb-shadow-sm)",
                  fontWeight: 600,
                  fontSize: "0.75rem",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                保存为笔记
              </button>
            </footer>
          </article>
        );
      })}
    </div>
  );
}
