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

export interface ParagraphItem {
  id: string;
  ord: number;
  page: number;
  chapter_id: string;
  kind: "body" | "heading" | "caption" | "formula" | "reference" | "other";
  has_formula: boolean;
  text: string;
  bboxes: number[][];
}

export interface AnchorObject {
  paragraph_id: string;
  paragraph_ids: string[];
  page: number;
  char_start: number;
  char_end: number;
  text_hash: string;
  prefix: string;
  suffix: string;
  quote: string;
  has_formula?: boolean;
}

export interface SearchHit {
  paragraph_id: string;
  page: number;
  chapter_id: string;
  chapter_title: string;
  snippet: string;
  highlights: number[][];
  text_highlights: number[][];
  bboxes: number[][];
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

export interface NoteItem {
  id: string;
  paper_id: string;
  page: number;
  paragraph_id: string | null;
  anchor: AnchorObject;
  anchor_valid: boolean;
  chapter_title: string;
  relocated_bboxes: number[][];
  quote: string;
  assist_text: string | null;
  assist_kind: "explain" | "answer" | "translation" | null;
  assist_ref: string | null;
  assist_scope_type: string | null;
  assist_scope_label: string | null;
  assist_level: string | null;
  assist_language: string | null;
  assist_provider: string | null;
  assist_demo: boolean;
  annotation: string;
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

export async function fetchAllParagraphs(paperId: string): Promise<ParagraphItem[]> {
  const res = await apiFetch<{ paragraphs: ParagraphItem[] }>(`/api/papers/${paperId}/paragraphs`);
  return res.paragraphs;
}

export async function resolveAnchorApi(
  paperId: string,
  payload: { page: number; text: string; prefix?: string; suffix?: string }
): Promise<AnchorObject> {
  const res = await apiFetch<{ anchor: AnchorObject }>(`/api/papers/${paperId}/anchors/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.anchor;
}

export async function saveReadingSessionApi(
  paperId: string,
  payload: { page: number; scroll_ratio: number; scale: number },
  keepalive = false
): Promise<void> {
  await apiFetch<void>(`/api/papers/${paperId}/reading-session`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    keepalive,
  });
}

export async function searchPaperApi(
  paperId: string,
  q: string,
  limit = 50
): Promise<{ hits: SearchHit[]; total: number }> {
  const params = new URLSearchParams({ q, limit: String(limit) });
  return apiFetch<{ hits: SearchHit[]; total: number }>(`/api/papers/${paperId}/search?${params.toString()}`);
}

export async function openPaperApi(paperId: string): Promise<PaperSummary> {
  const res = await apiFetch<{ paper: PaperSummary }>(`/api/papers/${paperId}/open`, {
    method: "POST",
  });
  return res.paper;
}

export async function listNotesApi(paperId: string): Promise<NoteItem[]> {
  const res = await apiFetch<{ notes: NoteItem[] }>(`/api/papers/${paperId}/notes`);
  return res.notes;
}

export async function createNoteApi(
  paperId: string,
  payload: {
    anchor: AnchorObject;
    assist_text?: string | null;
    assist_kind?: "explain" | "answer" | "translation" | null;
    assist_ref?: string | null;
    assist_meta?: {
      scope_type?: string | null;
      scope_label?: string | null;
      level?: string | null;
      language?: string | null;
      provider?: string | null;
      demo?: boolean;
    };
    annotation?: string;
  }
): Promise<NoteItem> {
  const res = await apiFetch<{ note: NoteItem }>(`/api/papers/${paperId}/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.note;
}

export async function patchNoteApi(noteId: string, annotation: string): Promise<NoteItem> {
  const res = await apiFetch<{ note: NoteItem }>(`/api/notes/${noteId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ annotation }),
  });
  return res.note;
}

export async function deleteNoteApi(noteId: string): Promise<void> {
  await apiFetch<void>(`/api/notes/${noteId}`, { method: "DELETE" });
}

export async function exportNotesMarkdownApi(
  paperId: string
): Promise<{ text: string; bytes: Uint8Array; filename: string }> {
  const resp = await fetch(`/api/papers/${paperId}/notes/export.md`);
  if (!resp.ok) {
    throw new ApiRequestError(resp.status, {
      code: "EXPORT_FAILED",
      message: "导出笔记失败，请重试。",
    });
  }
  const buf = await resp.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const text = new TextDecoder("utf-8").decode(bytes);
  const encodedName = resp.headers.get("X-PB-Export-Filename");
  const filename = encodedName ? decodeURIComponent(encodedName) : "paper-notes.md";
  return { text, bytes, filename };
}
