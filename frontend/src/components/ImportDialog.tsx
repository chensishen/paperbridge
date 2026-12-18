import React, { useRef, useState } from "react";
import {
  ApiRequestError,
  cancelJob,
  getJob,
  JobObject,
  ReadingOrder,
  uploadPaperPdf,
} from "../api/client";

const DEFAULT_ORDER_KEY = "pb:reading-order:default";

const READING_ORDER_OPTIONS: Array<{
  id: ReadingOrder;
  label: string;
  desc: string;
}> = [
  {
    id: "auto",
    label: "智能分栏",
    desc: "自动识别单栏/双栏排版并按自然阅读顺序分割段落（推荐）",
  },
  {
    id: "top_to_bottom",
    label: "从上到下",
    desc: "严格按页面垂直位置从上到下、同行从左到右依次分割",
  },
  {
    id: "left_to_right",
    label: "从左到右",
    desc: "按左栏优先、自左向右逐栏依次提取段落",
  },
];

function readDefaultReadingOrder(): ReadingOrder {
  try {
    const v = localStorage.getItem(DEFAULT_ORDER_KEY);
    if (v === "top_to_bottom" || v === "left_to_right" || v === "auto") return v;
  } catch {
    // ignore
  }
  return "auto";
}

interface ImportDialogProps {
  inline?: boolean;
  onImported: (info: { paperId: string; alreadyImported: boolean; fileRestored: boolean }) => void;
  onClose?: () => void;
}

export function ImportDialog({ inline = false, onImported, onClose }: ImportDialogProps): React.ReactElement {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<JobObject | null>(null);
  const [readingOrder, setReadingOrder] = useState<ReadingOrder>(() => readDefaultReadingOrder());

  const handleSelectOrder = (next: ReadingOrder) => {
    setReadingOrder(next);
    try {
      localStorage.setItem(DEFAULT_ORDER_KEY, next);
    } catch {
      // ignore
    }
  };

  const handleFile = async (file: File) => {
    setErrorMsg(null);
    try {
      const { job_id } = await uploadPaperPdf(file, readingOrder);
      let finished = false;
      while (!finished) {
        const job = await getJob(job_id);
        setActiveJob(job);
        if (job.status === "succeeded") {
          finished = true;
          setActiveJob(null);
          const res = job.result ?? {};
          const paperId = String(res.paper_id ?? "");
          if (paperId) {
            try {
              localStorage.setItem(`pb:reading-order:${paperId}`, readingOrder);
            } catch {
              // ignore
            }
          }
          onImported({
            paperId,
            alreadyImported: Boolean(res.already_imported),
            fileRestored: Boolean(res.file_restored),
          });
          return;
        }
        if (job.status === "failed") {
          finished = true;
          setActiveJob(null);
          setErrorMsg(job.error?.message ?? "导入失败，请检查 PDF 文件后重试。");
          return;
        }
        if (job.status === "cancelled" || job.status === "superseded") {
          finished = true;
          setActiveJob(null);
          setErrorMsg("导入已取消。");
          return;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
    } catch (err) {
      setActiveJob(null);
      if (err instanceof ApiRequestError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("与本地服务通信失败，请稍后重试。");
      }
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleCancelImport = async () => {
    if (!activeJob) return;
    try {
      await cancelJob(activeJob.id);
    } catch {
      // ignore if already finished
    }
  };

  const content = (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void handleFile(f);
      }}
      style={{
        border: `2px dashed ${dragging ? "var(--pb-accent)" : "var(--pb-border-light)"}`,
        borderRadius: "14px",
        padding: inline ? "40px 28px 32px" : "32px 24px",
        background: dragging ? "var(--pb-ai-bg)" : "var(--pb-surface)",
        boxShadow: "var(--pb-shadow-md)",
        textAlign: "center",
      }}
    >
      <div
        aria-hidden="true"
        style={{
          width: "48px",
          height: "48px",
          margin: "0 auto 14px",
          borderRadius: "12px",
          background: "var(--pb-ai-bg)",
          color: "var(--pb-accent)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "1.45rem",
          fontWeight: 700,
        }}
      >
        📄
      </div>
      <h2 style={{ fontSize: "1.32rem", margin: "0 0 8px", letterSpacing: "-0.01em" }}>
        导入英文论文 PDF
      </h2>
      <p style={{ color: "var(--pb-text-muted)", margin: "0 auto 16px", maxWidth: "440px", lineHeight: 1.6, fontSize: "0.9rem" }}>
        拖拽文本型 PDF 到此处，或点击按钮选择本地文件。所有解析与索引均在本地完成（≤ 20 MB，≤ 200 页）。
      </p>

      {!activeJob && (
        <div
          style={{
            margin: "0 auto 16px",
            maxWidth: "420px",
            padding: "10px 12px",
            borderRadius: "8px",
            background: "var(--pb-surface-subtle)",
            border: "1px solid var(--pb-border-subtle)",
            textAlign: "left",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--pb-text)" }}>
              文本解析顺序
            </span>
            <div
              role="group"
              aria-label="选择 PDF 文本解析顺序"
              style={{
                display: "inline-flex",
                borderRadius: "6px",
                border: "1px solid var(--pb-border)",
                overflow: "hidden",
                background: "var(--pb-surface)",
              }}
            >
              {READING_ORDER_OPTIONS.map((opt, idx) => {
                const active = readingOrder === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`pb-import-order-${opt.id}`}
                    aria-pressed={active}
                    onClick={() => handleSelectOrder(opt.id)}
                    style={{
                      minHeight: "28px",
                      padding: "3px 10px",
                      border: "none",
                      borderLeft: idx === 0 ? "none" : "1px solid var(--pb-border-light)",
                      background: active ? "var(--pb-accent)" : "transparent",
                      color: active ? "var(--pb-accent-contrast)" : "var(--pb-text)",
                      fontWeight: active ? 600 : 500,
                      fontSize: "0.78rem",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div style={{ marginTop: "6px", fontSize: "0.74rem", color: "var(--pb-text-muted)", lineHeight: 1.45 }}>
            {READING_ORDER_OPTIONS.find((o) => o.id === readingOrder)?.desc}
          </div>
        </div>
      )}

      {activeJob ? (
        <div style={{ margin: "16px 0" }} aria-live="polite">
          {activeJob.progress_total != null && activeJob.progress_current != null ? (
            <div>
              <div
                role="progressbar"
                aria-label="PDF 解析进度"
                aria-valuenow={activeJob.progress_current}
                aria-valuemin={0}
                aria-valuemax={activeJob.progress_total}
                style={{
                  height: "10px",
                  background: "var(--pb-surface-subtle)",
                  borderRadius: "5px",
                  overflow: "hidden",
                  marginBottom: "8px",
                }}
              >
                <div
                  style={{
                    width: `${Math.round((activeJob.progress_current / Math.max(1, activeJob.progress_total)) * 100)}%`,
                    height: "100%",
                    background: "var(--pb-accent)",
                  }}
                />
              </div>
              <p style={{ margin: "4px 0" }}>{activeJob.progress_text}</p>
            </div>
          ) : (
            <p aria-busy="true" style={{ margin: "4px 0" }}>
              {activeJob.progress_text ?? "正在处理…"}
            </p>
          )}
          <button
            type="button"
            onClick={() => void handleCancelImport()}
            style={{
              minHeight: "32px",
              minWidth: "80px",
              padding: "6px 14px",
              marginTop: "8px",
              borderRadius: "6px",
              border: "1px solid var(--pb-border)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              cursor: "pointer",
            }}
          >
            取消导入
          </button>
        </div>
      ) : (
        <div>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            style={{
              minHeight: "38px",
              minWidth: "132px",
              padding: "8px 18px",
              borderRadius: "6px",
              border: "none",
              background: "var(--pb-accent)",
              color: "var(--pb-accent-contrast)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            选择 PDF 文件
          </button>
          <input
            ref={fileInputRef}
            data-testid="pb-file-input"
            type="file"
            accept="application/pdf,.pdf"
            aria-label="选择 PDF 文件"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
            }}
            style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
          />
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          data-testid="pb-import-error"
          style={{
            marginTop: "16px",
            padding: "10px 14px",
            borderRadius: "6px",
            background: "var(--pb-danger-bg)",
            color: "var(--pb-danger)",
            border: "1px solid var(--pb-danger)",
            textAlign: "left",
          }}
        >
          {errorMsg}
        </div>
      )}

      {!inline && onClose && (
        <div style={{ marginTop: "18px" }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              minHeight: "32px",
              minWidth: "76px",
              padding: "6px 14px",
              borderRadius: "6px",
              border: "1px solid var(--pb-border)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              cursor: "pointer",
            }}
          >
            关闭
          </button>
        </div>
      )}
    </div>
  );

  if (inline) {
    return (
      <section aria-label="导入论文区域" style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
        {content}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
            gap: "12px",
          }}
        >
          {[
            { step: "1", title: "本地解析目录与索引", desc: "自动提取章节大纲与段落边界，支持毫秒级全文搜索。" },
            { step: "2", title: "划词解释 · 双语对照", desc: "选中英文即可入门/学术解读、翻译或按章节中英对照阅读。" },
            { step: "3", title: "可核验依据与笔记", desc: "AI 回答限定范围并逐字校验原文，一键回跳页码并导出 Markdown。" },
          ].map((item) => (
            <div
              key={item.step}
              style={{
                padding: "14px 16px",
                borderRadius: "10px",
                background: "var(--pb-surface)",
                border: "1px solid var(--pb-border-subtle)",
                boxShadow: "var(--pb-shadow-sm)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: "22px",
                    height: "22px",
                    borderRadius: "999px",
                    background: "var(--pb-ai-bg)",
                    color: "var(--pb-accent)",
                    fontWeight: 700,
                    fontSize: "0.78rem",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {item.step}
                </span>
                <strong style={{ fontSize: "0.88rem", color: "var(--pb-text)" }}>{item.title}</strong>
              </div>
              <p style={{ margin: 0, fontSize: "0.8rem", lineHeight: 1.55, color: "var(--pb-text-muted)" }}>
                {item.desc}
              </p>
            </div>
          ))}
        </div>
      </section>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="导入论文对话框"
      onKeyDown={(e) => {
        if (e.key === "Escape" && onClose) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        background: "rgba(15, 23, 42, 0.5)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div style={{ width: "100%", maxWidth: "540px" }}>{content}</div>
    </div>
  );
}
