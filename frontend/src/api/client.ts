export interface ApiErrorShape {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(status: number, err: ApiErrorShape) {
    super(err.message);
    this.status = status;
    this.code = err.code;
    this.details = err.details;
  }
}

export interface PaperSummary {
  id: string;
  title: string;
  file_sha256: string;
  page_count: number;
  size_bytes: number;
  is_current: boolean;
  file_missing: boolean;
  created_at: string;
}

export interface ChapterItem {
  id: string;
  parent_id: string | null;
  title: string;
  level: number;
  ord: number;
  page_start: number;
  page_end: number;
  source: "outline" | "heuristic" | "pagerange";
}

export interface ReadingSession {
  page: number;
  scroll_ratio: number;
  scale: number;
  updated_at: string;
}

export interface JobObject {
  id: string;
  paper_id: string | null;
  kind: "import" | "ask" | "explain" | "translate";
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "superseded";
  stage: string | null;
  progress_text: string | null;
  progress_current: number | null;
  progress_total: number | null;
  result: Record<string, unknown> | null;
  error: { code: string; message: string } | null;
  attempt: number;
  parent_job_id: string | null;
  provider?: string | null;
  created_at: string;
  updated_at: string;
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  if (resp.status === 204) {
    return undefined as T;
  }
  let data: unknown = null;
  const contentType = resp.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    data = await resp.json();
  } else {
    const txt = await resp.text();
    data = { error: { code: "HTTP_ERROR", message: txt || `请求失败 (${resp.status})` } };
  }
  if (!resp.ok) {
    const errObj = (data as { error?: ApiErrorShape })?.error ?? {
      code: "HTTP_ERROR",
      message: `请求失败（状态码 ${resp.status}）`,
    };
    throw new ApiRequestError(resp.status, errObj);
  }
  return data as T;
}

export async function uploadPaperPdf(file: File): Promise<{ job_id: string }> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch<{ job_id: string }>("/api/papers/import", {
    method: "POST",
    body: form,
  });
}

export async function getJob(jobId: string): Promise<JobObject> {
  return apiFetch<JobObject>(`/api/jobs/${jobId}`);
}

export async function cancelJob(jobId: string): Promise<JobObject> {
  return apiFetch<JobObject>(`/api/jobs/${jobId}/cancel`, { method: "POST" });
}
