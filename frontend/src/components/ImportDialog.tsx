import React, { useRef, useState } from "react";
import { ApiRequestError, cancelJob, getJob, JobObject, uploadPaperPdf } from "../api/client";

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

  const handleFile = async (file: File) => {
    setErrorMsg(null);
    try {
      const { job_id } = await uploadPaperPdf(file);
      let finished = false;
      while (!finished) {
        const job = await getJob(job_id);
        setActiveJob(job);
        if (job.status === "succeeded") {
          finished = true;
          setActiveJob(null);
          const res = job.result ?? {};
          onImported({
            paperId: String(res.paper_id ?? ""),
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
        border: `2px dashed ${dragging ? "var(--pb-accent)" : "var(--pb-border)"}`,
        borderRadius: "10px",
        padding: "36px 24px",
        background: "var(--pb-surface)",
        textAlign: "center",
      }}
    >
      <h2 style={{ fontSize: "1.25rem", marginTop: 0 }}>导入英文论文 PDF</h2>
      <p style={{ color: "var(--pb-text-muted)", marginBottom: "18px" }}>
        拖拽文本型 PDF 到此处，或点击按钮选择本地文件（≤ 20 MB，≤ 200 页，默认不上传任何内容）。
      </p>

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
    return <section aria-label="导入论文区域">{content}</section>;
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
