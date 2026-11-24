import type {
  Anchor,
  Answer,
  Chapter,
  Job,
  Note,
  Paper,
  Paragraph,
  Provider,
  ReadingSession,
  Scopes,
  SearchHit,
  TranslationItem,
} from "../types";

export class ApiError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  if (!response.ok) {
    let body: { error?: { code?: string; message?: string } } = {};
    try {
      body = await response.json();
    } catch {
      // The local server can be unavailable or return a non-JSON proxy error.
    }
    throw new ApiError(
      body.error?.code ?? "REQUEST_FAILED",
      body.error?.message ?? "请求失败，请稍后重试。",
      response.status,
    );
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

export const api = {
  health: () => request<{ ok: boolean; fts5: boolean; provider: string }>("/health"),
  current: () =>
    request<{
      paper: Paper | null;
      chapters?: Chapter[];
      reading_session?: ReadingSession;
    }>("/papers/current"),
  papers: () => request<Paper[]>("/papers"),
  openPaper: (id: string) => request<void>(`/papers/${id}/open`, { method: "POST" }),
  paragraphs: (id: string, page: number) =>
    request<Paragraph[]>(`/papers/${id}/paragraphs?page=${page}`),
  resolveAnchor: (id: string, page: number, text: string, prefix: string, suffix: string) =>
    request<Anchor>(
      `/papers/${id}/anchors/resolve`,
      json("POST", { page, text, prefix, suffix }),
    ),
  scopes: (
    id: string,
    chapterId: string | null,
    selection: "none" | "unresolved" | "ok",
    paragraphIds: string[],
  ) => {
    const params = new URLSearchParams({
      selection,
      paragraph_ids: paragraphIds.join(","),
    });
    if (chapterId) params.set("chapter_id", chapterId);
    return request<Scopes>(`/papers/${id}/scopes?${params.toString()}`);
  },
  provider: () => request<Provider>("/settings/provider"),
  setConsent: (provider: string, mode: "session" | "always") =>
    request<void>("/settings/consent", json("POST", { provider, mode })),
  revokeConsent: (provider: string) =>
    request<void>(`/settings/consent/${provider}`, { method: "DELETE" }),
  saveReading: (id: string, body: ReadingSession) =>
    request<void>(`/papers/${id}/reading-session`, json("PUT", body)),
  ask: (
    id: string,
    body: {
      question: string;
      scope_type: string;
      anchor?: Anchor | null;
      chapter_id?: string | null;
      answer_language: string;
    },
  ) => request<{ job_id: string }>(`/papers/${id}/ask`, json("POST", body)),
  explain: (
    id: string,
    anchor: Anchor,
    level: "intro" | "academic",
    language: "zh" | "en",
  ) =>
    request<{ job_id: string }>(
      `/papers/${id}/explain`,
      json("POST", { anchor, level, answer_language: language }),
    ),
  translate: (
    id: string,
    body:
      | { anchor: Anchor }
      | { chapter_id: string; force?: boolean }
      | { scope: "paper"; force?: boolean },
  ) => request<{ job_id: string }>(`/papers/${id}/translate`, json("POST", body)),
  job: (id: string) => request<Job>(`/jobs/${id}`),
  cancelJob: (id: string) => request<Job>(`/jobs/${id}/cancel`, { method: "POST" }),
  retryJob: (id: string) => request<{ job_id: string }>(`/jobs/${id}/retry`, { method: "POST" }),
  answers: (id: string) => request<Answer[]>(`/papers/${id}/answers`),
  notes: (id: string) => request<Note[]>(`/papers/${id}/notes`),
  createNote: (
    id: string,
    body: {
      anchor: Anchor;
      assist_text?: string | null;
      assist_kind?: string | null;
      assist_ref?: string | null;
      assist_meta?: {
        scope_type: string;
        scope_label: string;
        level?: string | null;
        language?: string | null;
        provider?: string | null;
        demo?: boolean;
      } | null;
      annotation?: string;
    },
  ) => request<Note>(`/papers/${id}/notes`, json("POST", body)),
  updateNote: (id: string, annotation: string) =>
    request<Note>(`/notes/${id}`, json("PATCH", { annotation })),
  deleteNote: (id: string) => request<void>(`/notes/${id}`, { method: "DELETE" }),
  exportUrl: (id: string) => `/api/papers/${id}/notes/export.md`,
  exportMarkdown: async (id: string) => {
    const response = await fetch(`/api/papers/${id}/notes/export.md`);
    if (!response.ok) throw new Error("导出预览加载失败。");
    return response.text();
  },
  search: (id: string, query: string) =>
    request<{ items: SearchHit[] }>(
      `/papers/${id}/search?q=${encodeURIComponent(query)}&limit=50`,
    ),
  translations: (id: string, chapterId: string) =>
    request<{ chapter_id: string; items: TranslationItem[] }>(
      `/papers/${id}/translations?chapter_id=${encodeURIComponent(chapterId)}`,
    ),
  glossary: (id: string) =>
    request<Array<{ id: string; term_en: string; term_zh: string; note: string | null }>>(
      `/papers/${id}/glossary`,
    ),
  addTerm: (id: string, term_en: string, term_zh: string) =>
    request(`/papers/${id}/glossary`, json("POST", { term_en, term_zh })),
  deletions: () =>
    request<
      Array<{
        id: string;
        target_label: string;
        local_status: string;
        remote_status: string;
        error_message: string | null;
        created_at: string;
      }>
    >("/deletions"),
  deletePaper: (id: string) =>
    request<{ deletion_id: string; remote_status: string }>(`/papers/${id}`, {
      method: "DELETE",
    }),
  importUrl: "/api/papers/import",
};

export async function pollJob(
  id: string,
  onUpdate?: (job: Job) => void,
  signal?: AbortSignal,
): Promise<Job> {
  let failures = 0;
  for (;;) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      const job = await api.job(id);
      onUpdate?.(job);
      failures = 0;
      if (["succeeded", "failed", "cancelled", "superseded"].includes(job.status)) {
        return job;
      }
    } catch (error) {
      failures += 1;
      if (failures >= 3) throw error;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 1000));
  }
}

export function flattenChapters(chapters: Chapter[]): Chapter[] {
  const result: Chapter[] = [];
  const visit = (items: Chapter[]) => {
    for (const item of items) {
      result.push(item);
      visit(item.children);
    }
  };
  visit(chapters);
  return result;
}
