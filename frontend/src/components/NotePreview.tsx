import { Download, Eye, FileCode2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { useAppStore } from "../store/useAppStore";
import { Dialog } from "./Dialog";

export function NotePreview({ onClose }: { onClose: () => void }) {
  const paper = useAppStore((state) => state.paper);
  const notes = useAppStore((state) => state.notes);
  const [markdown, setMarkdown] = useState("");
  const [mode, setMode] = useState<"rendered" | "raw">("rendered");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!paper) return;
    void api
      .exportMarkdown(paper.id)
      .then(setMarkdown)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "预览加载失败"));
  }, [paper]);

  const download = () => {
    if (!paper) return;
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safe = paper.title.replace(/[\\/:*?"<>|]/g, "").slice(0, 60);
    link.href = url;
    link.download = `${safe}-notes.md`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog
      title="笔记预览"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="button secondary" type="button" onClick={onClose}>
            取消
          </button>
          <button className="button primary" type="button" data-autofocus onClick={download} disabled={!markdown}>
            <Download size={15} aria-hidden="true" />
            导出
          </button>
        </>
      }
    >
      <div className="preview-meta">
        <div>
          <strong>{paper?.title ?? "阅读笔记"}-notes.md</strong>
          <span>{notes.length} 条笔记 · UTF-8 · Markdown</span>
        </div>
        <div className="segmented" role="tablist" aria-label="预览模式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "rendered"}
            className={mode === "rendered" ? "active" : ""}
            onClick={() => setMode("rendered")}
          >
            <Eye size={14} aria-hidden="true" />
            渲染视图
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "raw"}
            className={mode === "raw" ? "active" : ""}
            onClick={() => setMode("raw")}
          >
            <FileCode2 size={14} aria-hidden="true" />
            原始 Markdown
          </button>
        </div>
      </div>
      {error ? <p className="inline-alert error" role="alert">{error}</p> : null}
      {mode === "raw" ? (
        <pre className="markdown-raw">{markdown}</pre>
      ) : (
        <div className="markdown-preview">{renderMarkdown(markdown)}</div>
      )}
    </Dialog>
  );
}

function renderMarkdown(markdown: string): ReactNode[] {
  const lines = markdown.split("\n");
  const nodes: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line === "---") {
      const next = lines.indexOf("---", index + 1);
      if (next > index) {
        index = next + 1;
        continue;
      }
    }
    if (line.startsWith("# ")) {
      nodes.push(<h1 key={index}>{line.slice(2)}</h1>);
    } else if (line.startsWith("## ")) {
      nodes.push(<h2 key={index}>{line.slice(3)}</h2>);
    } else if (line.startsWith("> ")) {
      const quote: string[] = [];
      while (index < lines.length && (lines[index].startsWith("> ") || lines[index] === ">")) {
        quote.push(lines[index].slice(2));
        index += 1;
      }
      nodes.push(<blockquote key={`q-${index}`}>{quote.join("\n")}</blockquote>);
      continue;
    } else if (line.startsWith("**") && line.endsWith("**")) {
      nodes.push(<h3 key={index}>{line.slice(2, -2)}</h3>);
    } else if (line.startsWith("- ")) {
      nodes.push(<p key={index} className="preview-list-item">{line.slice(2)}</p>);
    } else if (line.trim()) {
      nodes.push(<p key={index}>{line}</p>);
    }
    index += 1;
  }
  return nodes;
}
