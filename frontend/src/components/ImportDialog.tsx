import { FileText, UploadCloud } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { api, pollJob } from "../api/client";
import { useAppStore } from "../store/useAppStore";
import type { Job } from "../types";
import { Dialog } from "./Dialog";

interface ImportDialogProps {
  onClose: () => void;
}

export function ImportDialog({ onClose }: ImportDialogProps) {
  const [dragging, setDragging] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const hydrate = useAppStore((state) => state.hydrate);
  const setStatus = useAppStore((state) => state.setStatus);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    const form = new FormData();
    form.append("file", file);
    try {
      const response = await fetch(api.importUrl, { method: "POST", body: form });
      const body = (await response.json()) as
        | { job_id: string }
        | { error?: { code?: string; message?: string } };
      if (!response.ok || !("job_id" in body)) {
        throw new Error(
          "error" in body ? body.error?.message ?? "导入失败。" : "导入失败，请重试。",
        );
      }
      const final = await pollJob(body.job_id, setJob);
      setJob(final);
      if (final.status === "succeeded") {
        await hydrate();
        setStatus((final.result as { already_imported?: boolean } | null)?.already_imported
          ? "该论文已导入，已切换为当前论文"
          : "论文导入完成");
        window.setTimeout(onClose, 500);
      } else {
        setError(final.error?.message ?? "导入失败，请重试。");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "导入失败，请重试。");
    }
  };

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void upload(event.dataTransfer.files[0]);
  };

  return (
    <Dialog
      title="导入英文论文"
      onClose={onClose}
      footer={
        <>
          <button className="button secondary" type="button" onClick={onClose}>
            取消
          </button>
          <button
            className="button primary"
            type="button"
            data-autofocus
            onClick={() => inputRef.current?.click()}
          >
            选择 PDF
          </button>
        </>
      }
    >
      <input
        ref={inputRef}
        className="sr-only"
        type="file"
        accept="application/pdf,.pdf"
        onChange={(event) => void upload(event.target.files?.[0])}
      />
      <button
        type="button"
        className={`drop-zone ${dragging ? "dragging" : ""}`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        {job?.status === "running" || job?.status === "queued" ? (
          <>
            <UploadCloud size={34} aria-hidden="true" />
            <strong>{job.progress_text ?? "准备导入"}</strong>
            {job.progress_total ? (
              <div
                className="progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={job.progress_total}
                aria-valuenow={job.progress_current ?? 0}
                aria-label={job.progress_text ?? "导入进度"}
              >
                <span
                  style={{
                    width: `${Math.max(4, ((job.progress_current ?? 0) / job.progress_total) * 100)}%`,
                  }}
                />
              </div>
            ) : null}
          </>
        ) : (
          <>
            <FileText size={34} aria-hidden="true" />
            <strong>拖入 PDF，或点击选择文件</strong>
            <span>文本型 PDF，最大 20 MB、200 页；内容只保存在本机。</span>
          </>
        )}
      </button>
      {error ? (
        <p className="inline-alert error" role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
