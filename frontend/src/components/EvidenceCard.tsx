import React, { useState } from "react";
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
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      data-testid={`pb-evidence-card-${evidence.id}`}
      className="pb-evidence-row"
    >
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: "8px",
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
            minHeight: "22px",
            minWidth: "30px",
            padding: "2px 6px",
            borderRadius: "6px",
            border: "none",
            background: "var(--pb-accent-soft)",
            color: paperFileMissing ? "var(--pb-text-muted)" : "var(--pb-accent)",
            fontWeight: 700,
            fontSize: "0.7rem",
            lineHeight: 1.3,
            flexShrink: 0,
            marginTop: "1px",
            cursor: paperFileMissing ? "not-allowed" : "pointer",
          }}
        >
          p.{evidence.page}
        </button>

        <blockquote
          onClick={() => setExpanded((prev) => !prev)}
          title={expanded ? "点击收起引文" : "点击展开完整引文"}
          className={expanded ? undefined : "pb-evidence-quote-clamped"}
          style={{
            margin: 0,
            flex: 1,
            minWidth: 0,
            fontFamily: "var(--pb-font-serif)",
            fontSize: "0.76rem",
            lineHeight: 1.42,
            color: "var(--pb-text)",
            cursor: "pointer",
          }}
        >
          {evidence.quote}
        </blockquote>

        <button
          type="button"
          data-testid={`pb-evidence-jump-btn-${evidence.id}`}
          aria-disabled={paperFileMissing}
          onClick={(e) => {
            if (!paperFileMissing) onJumpToSource(evidence, e.currentTarget);
          }}
          style={{
            minHeight: "24px",
            minWidth: "28px",
            padding: "2px 8px",
            borderRadius: "999px",
            border: "none",
            background: "var(--pb-surface-subtle)",
            color: paperFileMissing ? "var(--pb-text-muted)" : "var(--pb-accent)",
            fontSize: "0.7rem",
            fontWeight: 600,
            lineHeight: 1.3,
            flexShrink: 0,
            marginTop: "1px",
            whiteSpace: "nowrap",
            cursor: paperFileMissing ? "not-allowed" : "pointer",
          }}
        >
          定位
        </button>
      </div>

      {paperFileMissing && (
        <div style={{ fontSize: "0.72rem", color: "var(--pb-warn)", paddingLeft: "38px" }}>
          原始 PDF 文件已丢失，暂无法跳回原文
        </div>
      )}
    </div>
  );
}
