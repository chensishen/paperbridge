import React, { useEffect, useState } from "react";
import { exportNotesMarkdownApi } from "../api/client";

interface ExportPreviewProps {
  paperId: string;
  notesCount: number;
  onClose: () => void;
}

function renderSimpleMarkdown(md: string): React.ReactNode {
  // Strip frontmatter for clean rendered view while keeping raw view byte-exact
  let body = md;
  if (body.startsWith("---\n")) {
    const end = body.indexOf("\n---\n", 4);
    if (end !== -1) body = body.slice(end + 5);
  }
  const blocks = body.split(/\n{2,}/);
  return blocks.map((blk, idx) => {
    const trimmed = blk.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("# ")) {
      return (
        <h3 key={idx} style={{ margin: "6px 0 10px", fontSize: "1.1rem" }}>
          {trimmed.slice(2)}
        </h3>
      );
    }
    if (trimmed.startsWith("## ")) {
      return (
        <h4
          key={idx}
          style={{
            margin: "14px 0 6px",
            fontSize: "0.96rem",
            borderBottom: "1px solid var(--pb-border-light)",
            paddingBottom: "4px",
          }}
        >
          {trimmed.slice(3)}
        </h4>
      );
    }
    if (trimmed.startsWith("> ")) {
      const q = trimmed
        .split("\n")
        .map((l) => l.replace(/^>\s?/, ""))
        .join("\n");
      return (
        <blockquote
          key={idx}
          style={{
            margin: "6px 0",
            padding: "6px 10px",
            borderLeft: "3px solid var(--pb-quote-border)",
            background: "var(--pb-surface-subtle)",
            fontFamily: "var(--pb-font-serif)",
            whiteSpace: "pre-wrap",
          }}
        >
          {q}
        </blockquote>
      );
    }
    if (trimmed.startsWith("**") && trimmed.endsWith("**")) {
      return (
        <p key={idx} style={{ fontWeight: 700, margin: "8px 0 4px" }}>
          {trimmed.slice(2, -2)}
        </p>
      );
    }
    if (trimmed.startsWith("使用范围：")) {
      return (
        <p
          key={idx}
          style={{
            fontSize: "0.8rem",
            color: "var(--pb-text-muted)",
            margin: "2px 0 6px",
          }}
        >
          {trimmed}
        </p>
      );
    }
    return (
      <p key={idx} style={{ margin: "6px 0", whiteSpace: "pre-wrap", lineHeight: 1.55 }}>
        {trimmed}
      </p>
    );
  });
}

export function ExportPreview({
  paperId,
  notesCount,
  onClose,
}: ExportPreviewProps): React.ReactElement {
  const [viewMode, setViewMode] = useState<"rendered" | "raw">("rendered");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<{ text: string; bytes: Uint8Array; filename: string } | null>(
    null
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    exportNotesMarkdownApi(paperId)
      .then((res) => {
        if (active) {
          setData(res);
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setError("加载导出预览失败，请稍后重试。");
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [paperId]);

  const handleDownload = () => {
    if (!data) return;
    // Use exact same bytes fetched for preview (§10.1, T-72)!
    const blob = new Blob([data.bytes.slice().buffer], { type: "text/markdown; charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = data.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="笔记导出预览"
      data-testid="pb-export-preview-dialog"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1450,
        background: "rgba(15, 23, 42, 0.36)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "740px",
          maxHeight: "86vh",
          display: "flex",
          flexDirection: "column",
          background: "var(--pb-surface)",
          border: "none",
          borderRadius: "24px",
          overflow: "hidden",
          boxShadow: "var(--pb-shadow-md)",
        }}
      >
        <div
          style={{
            padding: "16px 22px",
            borderBottom: "1px solid var(--pb-border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "8px",
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: "1.08rem" }}>笔记预览</h2>
            <div style={{ fontSize: "0.8rem", color: "var(--pb-text-muted)", marginTop: "2px" }}>
              <span data-testid="pb-export-filename">{data?.filename ?? "计算文件名…"}</span>
              {" · "}
              <span data-testid="pb-export-notes-count">共 {notesCount} 条笔记</span>
            </div>
          </div>

          <div role="tablist" aria-label="预览视图模式" style={{ display: "inline-flex", gap: "2px", padding: "2px", borderRadius: "999px", background: "var(--pb-surface-subtle)" }}>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "rendered"}
              data-testid="pb-export-tab-rendered"
              onClick={() => setViewMode("rendered")}
              style={{
                minHeight: "30px",
                padding: "4px 12px",
                borderRadius: "999px",
                border: "none",
                background: viewMode === "rendered" ? "var(--pb-accent-tonal)" : "transparent",
                color: viewMode === "rendered" ? "var(--pb-accent-tonal-text)" : "var(--pb-text-muted)",
                fontWeight: viewMode === "rendered" ? 600 : 500,
                cursor: "pointer",
              }}
            >
              渲染视图
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "raw"}
              data-testid="pb-export-tab-raw"
              onClick={() => setViewMode("raw")}
              style={{
                minHeight: "30px",
                padding: "4px 12px",
                borderRadius: "999px",
                border: "none",
                background: viewMode === "raw" ? "var(--pb-accent-tonal)" : "transparent",
                color: viewMode === "raw" ? "var(--pb-accent-tonal-text)" : "var(--pb-text-muted)",
                fontWeight: viewMode === "raw" ? 600 : 500,
                cursor: "pointer",
              }}
            >
              原始 Markdown
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "16px 18px" }}>
          {loading && <p aria-busy="true">正在生成导出内容…</p>}
          {error && (
            <div role="alert" style={{ color: "var(--pb-danger)" }}>
              {error}
            </div>
          )}
          {!loading && data && viewMode === "rendered" && (
            <div data-testid="pb-export-rendered-body">{renderSimpleMarkdown(data.text)}</div>
          )}
          {!loading && data && viewMode === "raw" && (
            <pre
              data-testid="pb-export-raw-body"
              style={{
                margin: 0,
                padding: "12px",
                background: "var(--pb-surface-subtle)",
                borderRadius: "6px",
                fontSize: "0.82rem",
                lineHeight: 1.5,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {data.text}
            </pre>
          )}
        </div>

        <div
          style={{
            padding: "12px 18px",
            borderTop: "1px solid var(--pb-border-light)",
            display: "flex",
            justifyContent: "flex-end",
            gap: "8px",
          }}
        >
          <button
            type="button"
            data-testid="pb-export-cancel-btn"
            onClick={onClose}
            style={{
              minHeight: "36px",
              padding: "6px 16px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-surface-subtle)",
              color: "var(--pb-text)",
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            取消
          </button>
          <button
            type="button"
            data-testid="pb-export-confirm-btn"
            disabled={!data}
            onClick={handleDownload}
            style={{
              minHeight: "36px",
              padding: "6px 18px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-accent)",
              color: "var(--pb-accent-contrast)",
              fontWeight: 600,
              cursor: data ? "pointer" : "not-allowed",
            }}
          >
            导出
          </button>
        </div>
      </div>
    </div>
  );
}
