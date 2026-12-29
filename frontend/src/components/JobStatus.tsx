import React, { useEffect, useState } from "react";
import { AnchorObject, JobObject } from "../api/client";
import { TranslateEngine } from "../utils/defaultTranslator";
import { AnswerLanguage, ExplainLevel, ScopeType } from "./ScopeSelector";

export interface TrackedJob {
  job: JobObject;
  question: string;
  scopeType: ScopeType;
  scopeLabel: string;
  anchor?: AnchorObject | null;
  level?: ExplainLevel;
  language: AnswerLanguage;
  translateEngine?: TranslateEngine;
  stageStartedAtMs: number;
}

interface JobStatusProps {
  trackedJobs: TrackedJob[];
  onCancel: (jobId: string) => void;
  onRetry: (tracked: TrackedJob) => void;
  onEditAndRetry: (tracked: TrackedJob) => void;
  onDismiss: (jobId: string) => void;
}

export function JobStatus({
  trackedJobs,
  onCancel,
  onRetry,
  onEditAndRetry,
  onDismiss,
}: JobStatusProps): React.ReactElement | null {
  const [tickNow, setTickNow] = useState(() => Date.now());

  const hasRunning = trackedJobs.some(
    (t) => t.job.status === "queued" || t.job.status === "running"
  );

  useEffect(() => {
    if (!hasRunning) return;
    const id = window.setInterval(() => setTickNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasRunning]);

  if (!trackedJobs.length) return null;

  return (
    <div data-testid="pb-job-status-list" style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "10px" }}>
      {trackedJobs.map((t) => {
        const { job } = t;
        const isActive = job.status === "queued" || job.status === "running";
        const slowElapsed = isActive && tickNow - t.stageStartedAtMs >= 10000;
        const snippet = (t.anchor?.quote || t.question).slice(0, 40);

        return (
          <div
            key={job.id}
            data-testid={`pb-job-card-${job.id}`}
            data-job-status={job.status}
            aria-busy={isActive ? "true" : undefined}
            style={{
              padding: "10px 12px",
              borderRadius: "14px",
              border: `1px solid ${
                job.status === "failed"
                  ? "color-mix(in srgb, var(--pb-danger) 28%, transparent)"
                  : job.status === "superseded"
                    ? "transparent"
                    : "color-mix(in srgb, var(--pb-accent) 26%, transparent)"
              }`,
              background:
                job.status === "failed"
                  ? "var(--pb-danger-bg)"
                  : job.status === "superseded"
                    ? "var(--pb-surface-subtle)"
                    : "var(--pb-ai-bg)",
              opacity: job.status === "superseded" ? 0.72 : 1,
              fontSize: "0.82rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
              <strong>
                {job.status === "queued" && "⏳ 排队中"}
                {job.status === "running" && `⚙ ${job.progress_text || "生成中"}`}
                {job.status === "failed" && "✕ 任务失败"}
                {job.status === "cancelled" && "⊘ 已取消"}
                {job.status === "superseded" && "↷ 已被新请求取代"}
              </strong>
              <span style={{ fontSize: "0.74rem", color: "var(--pb-text-muted)" }}>
                {t.scopeLabel}
              </span>
            </div>

            {snippet && (
              <div style={{ marginTop: "4px", color: "var(--pb-text-muted)" }}>
                “{snippet}
                {(t.anchor?.quote || t.question).length > 40 ? "…" : ""}”
              </div>
            )}

            {isActive && job.progress_total != null && job.progress_current != null && (
              <div style={{ marginTop: "6px" }}>
                <div
                  role="progressbar"
                  aria-label="任务进度"
                  aria-valuenow={job.progress_current}
                  aria-valuemin={0}
                  aria-valuemax={job.progress_total}
                  style={{
                    height: "8px",
                    borderRadius: "4px",
                    background: "var(--pb-surface-subtle)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${Math.round((job.progress_current / Math.max(1, job.progress_total)) * 100)}%`,
                      height: "100%",
                      background: "var(--pb-accent)",
                    }}
                  />
                </div>
              </div>
            )}

            {slowElapsed && (
              <div data-testid="pb-job-slow-hint" style={{ marginTop: "4px", color: "var(--pb-warn)" }}>
                仍在处理，可以取消
              </div>
            )}

            {job.status === "failed" && job.error && (
              <div style={{ marginTop: "4px", color: "var(--pb-danger)" }}>{job.error.message}</div>
            )}

            <div style={{ display: "flex", gap: "6px", marginTop: "8px", flexWrap: "wrap" }}>
              {isActive && (
                <button
                  type="button"
                  data-testid={`pb-job-cancel-${job.id}`}
                  onClick={() => onCancel(job.id)}
                  style={{
                    minHeight: "28px",
                    padding: "3px 12px",
                    borderRadius: "999px",
                    border: "none",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    boxShadow: "var(--pb-shadow-sm)",
                    fontWeight: 500,
                    cursor: "pointer",
                  }}
                >
                  取消
                </button>
              )}

              {(job.status === "failed" || job.status === "cancelled") && (
                <>
                  <button
                    type="button"
                    data-testid={`pb-job-retry-${job.id}`}
                    onClick={() => onRetry(t)}
                    style={{
                      minHeight: "28px",
                      padding: "3px 12px",
                      borderRadius: "999px",
                      border: "none",
                      background: "var(--pb-accent)",
                      color: "var(--pb-accent-contrast)",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    重试
                  </button>
                  <button
                    type="button"
                    data-testid={`pb-job-edit-retry-${job.id}`}
                    onClick={() => onEditAndRetry(t)}
                    style={{
                      minHeight: "28px",
                      padding: "3px 12px",
                      borderRadius: "999px",
                      border: "none",
                      background: "var(--pb-surface)",
                      color: "var(--pb-text)",
                      boxShadow: "var(--pb-shadow-sm)",
                      fontWeight: 500,
                      cursor: "pointer",
                    }}
                  >
                    编辑后重试
                  </button>
                </>
              )}

              {!isActive && (
                <button
                  type="button"
                  onClick={() => onDismiss(job.id)}
                  style={{
                    minHeight: "28px",
                    padding: "3px 10px",
                    borderRadius: "999px",
                    border: "none",
                    background: "transparent",
                    color: "var(--pb-text-muted)",
                    cursor: "pointer",
                  }}
                >
                  关闭
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
