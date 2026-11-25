import React from "react";
import { EvidenceItem } from "../api/client";

interface EvidenceCardProps {
  evidence: EvidenceItem;
  paperFileMissing: boolean;
  onJumpToSource: (ev: EvidenceItem, triggerEl: HTMLElement) => void;
}

export function EvidenceCard({
  evidence,
  paperFileMissing,
  onJumpToSource,
}: EvidenceCardProps): React.ReactElement {
  return (
    <div
      data-testid={`pb-evidence-card-${evidence.id}`}
      style={{
        border: "1px solid var(--pb-border-subtle)",
        borderRadius: "8px",
        padding: "8px 10px",
        background: "var(--pb-surface-subtle)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          marginBottom: "6px",
        }}
      >
        <button
          type="button"
          data-testid={`pb-evidence-page-btn-${evidence.id}`}
          aria-disabled={paperFileMissing}
          onClick={(e) => {
            if (!paperFileMissing) onJumpToSource(evidence, e.currentTarget);
          }}
          style={{
            minHeight: "26px",
            padding: "2px 7px",
            borderRadius: "4px",
            border: "1px solid var(--pb-border-light)",
            background: "var(--pb-surface-subtle)",
            color: paperFileMissing ? "var(--pb-text-muted)" : "var(--pb-accent)",
            fontWeight: 600,
            fontSize: "0.76rem",
            cursor: paperFileMissing ? "not-allowed" : "pointer",
          }}
        >
          p.{evidence.page}
        </button>

        <button
          type="button"
          data-testid={`pb-evidence-jump-btn-${evidence.id}`}
          aria-disabled={paperFileMissing}
          onClick={(e) => {
            if (!paperFileMissing) onJumpToSource(evidence, e.currentTarget);
          }}
          style={{
            minHeight: "28px",
            padding: "2px 9px",
            borderRadius: "4px",
            border: "1px solid var(--pb-border)",
            background: paperFileMissing ? "var(--pb-surface-subtle)" : "var(--pb-surface)",
            color: paperFileMissing ? "var(--pb-text-muted)" : "var(--pb-accent)",
            fontSize: "0.78rem",
            fontWeight: 500,
            cursor: paperFileMissing ? "not-allowed" : "pointer",
          }}
        >
          在原文中查看
        </button>
      </div>

      {paperFileMissing && (
        <div style={{ fontSize: "0.74rem", color: "var(--pb-warn)", marginBottom: "4px" }}>
          原始 PDF 文件已丢失，暂无法跳回原文
        </div>
      )}

      <blockquote
        style={{
          margin: 0,
          padding: "6px 10px",
          borderLeft: "3px solid var(--pb-quote-border)",
          borderRadius: "0 6px 6px 0",
          background: "var(--pb-surface)",
          fontFamily: "var(--pb-font-serif)",
          fontSize: "0.82rem",
          lineHeight: 1.55,
        }}
      >
        {evidence.quote}
      </blockquote>
    </div>
  );
}
