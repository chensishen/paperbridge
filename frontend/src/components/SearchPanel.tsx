import React from "react";
import { SearchHit } from "../api/client";
import { useAppStore } from "../store/appStore";

interface SearchPanelProps {
  onSelectHit: (hit: SearchHit, triggerEl: HTMLElement) => void;
  onRetrySearch: () => void;
}

function renderSnippetWithHighlights(snippet: string, highlights: number[][]): React.ReactNode {
  if (!highlights.length) return snippet;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  highlights.forEach(([start, end], idx) => {
    const s = Math.max(cursor, Math.min(snippet.length, start));
    const e = Math.max(s, Math.min(snippet.length, end));
    if (s > cursor) {
      parts.push(snippet.slice(cursor, s));
    }
    if (e > s) {
      parts.push(
        <mark
          key={idx}
          style={{
            background: "var(--pb-hl-bg-strong)",
            color: "inherit",
            padding: "0 2px",
            borderRadius: "3px",
          }}
        >
          {snippet.slice(s, e)}
        </mark>
      );
    }
    cursor = e;
  });
  if (cursor < snippet.length) {
    parts.push(snippet.slice(cursor));
  }
  return parts;
}

export function SearchPanel({ onSelectHit, onRetrySearch }: SearchPanelProps): React.ReactElement {
  const { searchHits, searchTotal, searchExecuted, searchLoading, searchError } = useAppStore();

  return (
    <div data-testid="pb-search-panel" style={{ padding: "10px 12px" }}>
      {searchLoading && <p aria-busy="true">正在搜索全文…</p>}

      {searchError && (
        <div
          role="alert"
          data-testid="pb-search-error"
          style={{
            padding: "10px 12px",
            marginBottom: "10px",
            borderRadius: "14px",
            background: "var(--pb-danger-bg)",
            color: "var(--pb-danger)",
            border: "1px solid color-mix(in srgb, var(--pb-danger) 24%, transparent)",
          }}
        >
          <div>{searchError}</div>
          <button
            type="button"
            onClick={onRetrySearch}
            style={{
              marginTop: "6px",
              minHeight: "28px",
              padding: "4px 12px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-surface)",
              color: "var(--pb-danger)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            重试
          </button>
        </div>
      )}

      {!searchLoading && searchExecuted && !searchError && searchHits.length === 0 && (
        <p data-testid="pb-search-empty" style={{ color: "var(--pb-text-muted)" }}>
          没有找到相关内容
        </p>
      )}

      {!searchExecuted && !searchLoading && !searchError && (
        <p style={{ color: "var(--pb-text-muted)", fontSize: "0.85rem" }}>
          在顶部搜索框输入英文关键词，按回车检索当前论文全文。
        </p>
      )}

      {searchHits.length > 0 && (
        <div>
          <p
            data-testid="pb-search-count"
            style={{ fontSize: "0.82rem", color: "var(--pb-text-muted)", margin: "0 0 8px" }}
          >
            共 {searchTotal} 处命中
          </p>
          <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "8px" }}>
            {searchHits.map((hit) => (
              <li key={hit.paragraph_id}>
                <button
                  type="button"
                  data-testid="pb-search-hit-item"
                  onClick={(e) => onSelectHit(hit, e.currentTarget)}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    padding: "10px 12px",
                    borderRadius: "14px",
                    border: "none",
                    background: "var(--pb-surface-subtle)",
                    color: "var(--pb-text)",
                    cursor: "pointer",
                  }}
                >
                  <div
                    style={{
                      fontSize: "0.78rem",
                      fontWeight: 600,
                      color: "var(--pb-accent)",
                      marginBottom: "4px",
                    }}
                  >
                    p.{hit.page} · {hit.chapter_title}
                  </div>
                  <div style={{ fontSize: "0.83rem", lineHeight: 1.45 }}>
                    {renderSnippetWithHighlights(hit.snippet, hit.highlights)}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
