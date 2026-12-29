import React, { useRef, useState } from "react";
import {
  ApiRequestError,
  cancelJob,
  getJob,
  JobObject,
  ReadingOrder,
  uploadPaperPdf,
} from "../api/client";
import "./ImportDialog.css";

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

function ReadingOrderDiagram({ order }: { order: ReadingOrder }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 72 44"
      fill="none"
      aria-hidden="true"
      className="pb-import-order-diagram"
    >
      <rect
        x="2"
        y="2"
        width="68"
        height="40"
        rx="4.5"
        stroke="currentColor"
        strokeOpacity="0.35"
        strokeWidth="1.5"
      />
      {order === "auto" && (
        <>
          <rect x="8" y="6.5" width="56" height="4" rx="1.5" fill="currentColor" fillOpacity="0.9" />
          <rect x="8" y="14" width="23" height="3.4" rx="1.5" fill="currentColor" fillOpacity="0.72" />
          <rect x="8" y="20" width="23" height="3.4" rx="1.5" fill="currentColor" fillOpacity="0.72" />
          <rect x="8" y="26" width="23" height="3.4" rx="1.5" fill="currentColor" fillOpacity="0.72" />
          <rect x="8" y="32" width="23" height="3.4" rx="1.5" fill="currentColor" fillOpacity="0.72" />
          <path
            d="M32 33.5C36 33.5 36 15.7 40 15.7"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeDasharray="2.2 2.2"
          />
          <rect x="41" y="14" width="23" height="3.4" rx="1.5" fill="currentColor" fillOpacity="0.52" />
          <rect x="41" y="20" width="23" height="3.4" rx="1.5" fill="currentColor" fillOpacity="0.52" />
          <rect x="41" y="26" width="23" height="3.4" rx="1.5" fill="currentColor" fillOpacity="0.52" />
          <rect x="41" y="32" width="23" height="3.4" rx="1.5" fill="currentColor" fillOpacity="0.52" />
        </>
      )}
      {order === "top_to_bottom" && (
        <>
          <rect x="8" y="8" width="20" height="4.4" rx="1.5" fill="currentColor" fillOpacity="0.88" />
          <path d="M29.5 10.2H33.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="35" y="8" width="20" height="4.4" rx="1.5" fill="currentColor" fillOpacity="0.72" />
          <rect x="8" y="19.5" width="20" height="4.4" rx="1.5" fill="currentColor" fillOpacity="0.68" />
          <path d="M29.5 21.7H33.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="35" y="19.5" width="20" height="4.4" rx="1.5" fill="currentColor" fillOpacity="0.56" />
          <rect x="8" y="31" width="20" height="4.4" rx="1.5" fill="currentColor" fillOpacity="0.5" />
          <path d="M29.5 33.2H33.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="35" y="31" width="20" height="4.4" rx="1.5" fill="currentColor" fillOpacity="0.4" />
          <path
            d="M61.5 9V34M59 31.5L61.5 34.5L64 31.5"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {order === "left_to_right" && (
        <>
          <rect x="8" y="8" width="21" height="4.2" rx="1.5" fill="currentColor" fillOpacity="0.88" />
          <rect x="8" y="15.5" width="21" height="4.2" rx="1.5" fill="currentColor" fillOpacity="0.88" />
          <rect x="8" y="23" width="21" height="4.2" rx="1.5" fill="currentColor" fillOpacity="0.88" />
          <rect x="8" y="30.5" width="21" height="4.2" rx="1.5" fill="currentColor" fillOpacity="0.88" />
          <path
            d="M32 22H40M37.5 19.3L40.3 22L37.5 24.7"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <rect x="43" y="8" width="21" height="4.2" rx="1.5" fill="currentColor" fillOpacity="0.5" />
          <rect x="43" y="15.5" width="21" height="4.2" rx="1.5" fill="currentColor" fillOpacity="0.5" />
          <rect x="43" y="23" width="21" height="4.2" rx="1.5" fill="currentColor" fillOpacity="0.5" />
          <rect x="43" y="30.5" width="21" height="4.2" rx="1.5" fill="currentColor" fillOpacity="0.5" />
        </>
      )}
    </svg>
  );
}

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
      data-testid={inline ? "pb-import-inline-card" : "pb-import-modal-card"}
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
      className={`pb-import-dropzone${inline ? " pb-import-dropzone--inline" : ""}${dragging ? " is-dragging" : ""}`}
    >
      <div aria-hidden="true" className="pb-import-icon-badge">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="pb-import-icon-svg"
        >
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
          <path d="M14 3v5h5" />
          <path d="M12 17v-6" />
          <path d="m9.5 13.5 2.5-2.5 2.5 2.5" />
        </svg>
      </div>
      <h2 className="pb-import-title">导入英文论文 PDF</h2>
      <p className="pb-import-desc">
        拖拽文本型 PDF 到此处，或点击按钮选择本地文件。所有解析与索引均在本地完成（≤ 20 MB，≤ 200 页）。
      </p>

      {!activeJob && (
        <div className="pb-import-order-box">
          <div className="pb-import-order-header">
            <span className="pb-import-order-label">文本解析顺序</span>
            <div
              role="group"
              aria-label="选择 PDF 文本解析顺序"
              className="pb-import-order-group"
            >
              {READING_ORDER_OPTIONS.map((opt) => {
                const active = readingOrder === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`pb-import-order-${opt.id}`}
                    aria-pressed={active}
                    onClick={() => handleSelectOrder(opt.id)}
                    className={`pb-import-order-btn${active ? " is-active" : ""}`}
                  >
                    {inline && <ReadingOrderDiagram order={opt.id} />}
                    <span className="pb-import-order-btn-label">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="pb-import-order-desc">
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
              minHeight: "34px",
              minWidth: "84px",
              padding: "6px 16px",
              marginTop: "8px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-surface-subtle)",
              color: "var(--pb-text)",
              fontWeight: 500,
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
            className="pb-import-primary-btn"
            onClick={() => fileInputRef.current?.click()}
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
            padding: "12px 14px",
            borderRadius: "14px",
            background: "var(--pb-danger-bg)",
            color: "var(--pb-danger)",
            border: "1px solid color-mix(in srgb, var(--pb-danger) 24%, transparent)",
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
              minHeight: "34px",
              minWidth: "78px",
              padding: "6px 16px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-surface-subtle)",
              color: "var(--pb-text)",
              fontWeight: 500,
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
      <section aria-label="导入论文区域" className="pb-import-inline">
        {content}
        <div data-testid="pb-home-features" className="pb-home-features">
          {[
            { step: "1", title: "本地解析目录与索引", desc: "自动提取章节大纲与段落边界，支持毫秒级全文搜索。" },
            { step: "2", title: "划词解释 · 双语对照", desc: "选中英文即可入门/学术解读、翻译或按章节中英对照阅读。" },
            { step: "3", title: "可核验依据与笔记", desc: "AI 回答限定范围并逐字校验原文，一键回跳页码并导出 Markdown。" },
          ].map((item) => (
            <div key={item.step} className="pb-home-feature-card">
              <div className="pb-home-feature-head">
                <span aria-hidden="true" className="pb-home-feature-step">
                  {item.step}
                </span>
                <strong className="pb-home-feature-title">{item.title}</strong>
              </div>
              <p className="pb-home-feature-desc">{item.desc}</p>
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
        background: "rgba(15, 23, 42, 0.36)",
        backdropFilter: "blur(4px)",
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
