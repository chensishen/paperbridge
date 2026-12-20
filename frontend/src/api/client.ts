import {
  expireLlmToken,
  getLlmAuthGeneration,
  getLlmToken,
  getSelectedLlmModel,
  isPrintableAsciiModelId,
  lockLlmAccess,
} from "./llmAuth";
import { assertSameApiTarget, buildApiUrl, getHealthUrl } from "./url";

export {
  assertSameApiTarget,
  buildApiUrl,
  getApiBaseUrl,
  getExpectedApiOrigin,
  getHealthUrl,
  getPaperFileUrl,
  normalizeApiBaseUrl,
} from "./url";

export interface ApiErrorShape {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public authGeneration?: number;
  public staleAuth?: boolean;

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

export type LlmAccessMode = "open" | "password" | "disabled";

export interface ProviderSettings {
  name: string;
  api_format: string;
  is_cloud: boolean;
  model: string | null;
  configured: boolean;
  consent: "session" | "always" | null;
  confirm_chars: number;
  llm_access?: LlmAccessMode;
  password_store_corrupted?: boolean;
  password_management?: boolean;
  admin_enabled?: boolean;
  model_timeout_sec?: number;
}

export interface LlmModelsResponse {
  models: string[];
  current: string;
}

export interface UnlockResponse {
  token: string;
  expires_in: number;
}

export interface ScopeSlotInfo {
  available: boolean;
  reason: string | null;
  paragraph_count: number;
  char_count: number;
  label: string | null;
}

export interface ScopesResponse {
  selection: ScopeSlotInfo;
  chapter: ScopeSlotInfo;
  paper: ScopeSlotInfo;
  provider: { ready: boolean; reason: string | null };
}

export interface EvidenceItem {
  id: string;
  paragraph_id: string;
  page: number;
  quote: string;
  start_offset: number;
  end_offset: number;
  ord: number;
  bboxes: number[][];
}

export interface AnswerItem {
  id: string;
  paper_id: string;
  kind: "ask" | "explain";
  question: string;
  scope_type: "selection" | "chapter" | "paper";
  scope_label: string;
  scope_paragraph_ids: string[];
  explain_level: "intro" | "academic" | null;
  answer_language: "zh" | "en";
  answer_text: string;
  support_status: "supported" | "partial" | "unsupported";
  dropped_evidence: number;
  provider: string;
  model: string | null;
  demo: boolean;
  job_id: string | null;
  created_at: string;
  evidence: EvidenceItem[];
}

export interface SelectionTranslationItem {
  id: string;
  text: string;
  demo: boolean;
  provider: string;
  scope_label: string;
  page: number;
  anchor: AnchorObject;
}

export interface DeletePreview {
  paper_id: string;
  title: string;
  chapters_count: number;
  paragraphs_count: number;
  notes_count: number;
  answers_count: number;
  translations_count: number;
  sent_to_cloud: boolean;
  cloud_provider: string | null;
  sent_to_default_mt?: boolean;
}

export interface DeletionRecord {
  id: string;
  target_kind: "paper";
  target_id: string;
  target_label: string;
  provider: string | null;
  local_status: "local_cleared";
  remote_status: "not_applicable" | "pending" | "confirmed" | "failed";
  remote_reference: string | null;
  error_code: string | null;
  error_message: string | null;
  attempt: number;
  created_at: string;
  updated_at: string;
}

export interface GlossaryTerm {
  id: string;
  paper_id: string;
  term_en: string;
  term_zh: string;
  note: string | null;
  created_at: string;
}

export interface TermIssue {
  term_en: string;
  term_zh: string;
  message: string;
}

export interface TranslationEntry {
  id: string;
  text: string;
  status: "ok" | "low_confidence";
  warning: string | null;
  term_issues: TermIssue[];
  provider: string;
  model: string | null;
  created_at: string;
}

export interface BilingualParagraphItem {
  paragraph_id: string;
  chapter_id: string;
  ord: number;
  page: number;
  kind: string;
  has_formula: boolean;
  source_text: string;
  bboxes: number[][];
  translation: TranslationEntry | null;
}

export interface TranslatePreview {
  scope: "chapter" | "paper";
  chapter_id: string | null;
  scope_label: string;
  paragraph_count: number;
  char_count: number;
  already_translated_count: number;
  is_cloud: boolean;
  confirm_chars: number;
  needs_extra_confirm: boolean;
}

export interface ApiFetchOptions {
  useLlmAuth?: boolean;
  useSelectedModel?: boolean;
}

export async function apiFetch<T>(
  url: string,
  init?: RequestInit,
  options?: ApiFetchOptions
): Promise<T> {
  const resolvedUrl = buildApiUrl(url);
  let finalInit = init;
  let sentToken: string | null = null;
  let sentGeneration: number | undefined;
  let headersModified = false;
  const headers = new Headers(init?.headers);

  if (options?.useLlmAuth) {
    assertSameApiTarget(resolvedUrl);
    sentToken = getLlmToken();
    sentGeneration = getLlmAuthGeneration();
    if (sentToken) {
      headers.set("Authorization", `Bearer ${sentToken}`);
      headersModified = true;
    }
  }

  if (options?.useSelectedModel) {
    assertSameApiTarget(resolvedUrl);
    const selectedModel = getSelectedLlmModel();
    if (selectedModel && isPrintableAsciiModelId(selectedModel)) {
      headers.set("X-PB-Model", selectedModel);
      headersModified = true;
    }
  }

  if (headersModified) {
    finalInit = { ...init, headers };
  }

  const resp = await fetch(resolvedUrl, finalInit);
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
    const apiErr = new ApiRequestError(resp.status, errObj);
    if (options?.useLlmAuth) {
      apiErr.authGeneration = sentGeneration;
      const currentToken = getLlmToken();
      const isCurrentAuth = sentToken === currentToken && sentGeneration === getLlmAuthGeneration();
      if (resp.status === 401 || errObj.code === "LLM_DISABLED") {
        apiErr.staleAuth = !isCurrentAuth;
      }
      if (isCurrentAuth) {
        if (resp.status === 401 && errObj.code === "LLM_PASSWORD_REQUIRED" && sentToken) {
          expireLlmToken(
            errObj.message || "访问令牌已过期或无效，请重新输入密码或限时令牌解锁。",
            sentToken
          );
        } else if (resp.status === 403 && errObj.code === "LLM_DISABLED") {
          lockLlmAccess(null);
        }
      }
    }
    throw apiErr;
  }
  return data as T;
}

export async function checkHealthApi(): Promise<Response> {
  return fetch(getHealthUrl());
}

export type ReadingOrder = "auto" | "top_to_bottom" | "left_to_right";

export interface ReparseResult {
  paper_id: string;
  reading_order: ReadingOrder;
  chapters_count: number;
  paragraphs_count: number;
  relinked_notes: number;
}

export async function uploadPaperPdf(
  file: File,
  readingOrder: ReadingOrder = "auto"
): Promise<{ job_id: string }> {
  const form = new FormData();
  form.append("file", file);
  form.append("reading_order", readingOrder);
  return apiFetch<{ job_id: string }>("/api/papers/import", {
    method: "POST",
    body: form,
  });
}

export async function reparsePaperApi(
  paperId: string,
  readingOrder: ReadingOrder
): Promise<ReparseResult> {
  return apiFetch<ReparseResult>(`/api/papers/${paperId}/reparse`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reading_order: readingOrder }),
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
  const resp = await fetch(buildApiUrl(`/api/papers/${paperId}/notes/export.md`));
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

export async function getProviderSettingsApi(): Promise<ProviderSettings> {
  return apiFetch<ProviderSettings>("/api/settings/provider");
}

export async function unlockLlmApi(credential: string): Promise<UnlockResponse> {
  const trimmed = credential.trim();
  const payload = trimmed.startsWith("pbllm_")
    ? { token: trimmed }
    : { password: credential };
  return apiFetch<UnlockResponse>("/api/settings/unlock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function lockLlmApi(token: string): Promise<void> {
  if (!token) return;
  const resolvedUrl = buildApiUrl("/api/settings/lock");
  assertSameApiTarget(resolvedUrl);
  const resp = await fetch(resolvedUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!resp.ok && resp.status !== 204 && resp.status !== 401) {
    throw new ApiRequestError(resp.status, {
      code: "LOCK_FAILED",
      message: `锁定请求失败（状态码 ${resp.status}）`,
    });
  }
}

export async function getModelsApi(): Promise<LlmModelsResponse> {
  return apiFetch<LlmModelsResponse>("/api/settings/models", undefined, { useLlmAuth: true });
}

export async function updateLlmPasswordApi(payload: {
  current_password: string;
  new_password: string;
}): Promise<void> {
  await apiFetch<void>("/api/settings/password", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function grantConsentApi(provider: string, mode: "session" | "always"): Promise<void> {
  await apiFetch<void>("/api/settings/consent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, mode }),
  });
}

export async function revokeConsentApi(provider: string): Promise<void> {
  await apiFetch<void>(`/api/settings/consent/${encodeURIComponent(provider)}`, {
    method: "DELETE",
  });
}

export async function getScopesApi(
  paperId: string,
  params: { chapterId?: string | null; selection: "none" | "unresolved" | "ok"; paragraphIds?: string[] }
): Promise<ScopesResponse> {
  const sp = new URLSearchParams({ selection: params.selection });
  if (params.chapterId) sp.set("chapter_id", params.chapterId);
  if (params.selection === "ok" && params.paragraphIds?.length) {
    sp.set("paragraph_ids", params.paragraphIds.join(","));
  }
  return apiFetch<ScopesResponse>(`/api/papers/${paperId}/scopes?${sp.toString()}`);
}

export async function askQuestionApi(
  paperId: string,
  payload: {
    question: string;
    scope_type: "selection" | "chapter" | "paper";
    anchor?: AnchorObject | null;
    chapter_id?: string | null;
    answer_language: "zh" | "en";
  }
): Promise<{ job_id: string }> {
  return apiFetch<{ job_id: string }>(
    `/api/papers/${paperId}/ask`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    { useLlmAuth: true, useSelectedModel: true }
  );
}

export async function explainSelectionApi(
  paperId: string,
  payload: {
    anchor: AnchorObject;
    level: "intro" | "academic";
    answer_language: "zh" | "en";
  }
): Promise<{ job_id: string }> {
  return apiFetch<{ job_id: string }>(
    `/api/papers/${paperId}/explain`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    { useLlmAuth: true, useSelectedModel: true }
  );
}

export async function translateSelectionApi(
  paperId: string,
  anchor: AnchorObject,
  engine: "default" | "ai" = "default",
  mtConsent = false
): Promise<{ job_id: string }> {
  return apiFetch<{ job_id: string }>(
    `/api/papers/${paperId}/translate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        anchor,
        engine,
        ...(engine === "default" && mtConsent ? { mt_consent: true } : {}),
      }),
    },
    { useLlmAuth: engine === "ai", useSelectedModel: engine === "ai" }
  );
}

export async function listAnswersApi(paperId: string): Promise<AnswerItem[]> {
  const res = await apiFetch<{ answers: AnswerItem[] }>(`/api/papers/${paperId}/answers`);
  return res.answers;
}

export async function retryJobApi(
  jobId: string,
  force = false,
  useLlmAuth = false
): Promise<{ job_id: string }> {
  return apiFetch<{ job_id: string }>(
    `/api/jobs/${jobId}/retry`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force }),
    },
    { useLlmAuth, useSelectedModel: useLlmAuth }
  );
}

export async function getDeletePreviewApi(paperId: string): Promise<DeletePreview> {
  return apiFetch<DeletePreview>(`/api/papers/${paperId}/delete-preview`);
}

export async function deletePaperApi(
  paperId: string
): Promise<{ deletion_id: string; remote_status: string }> {
  return apiFetch<{ deletion_id: string; remote_status: string }>(`/api/papers/${paperId}`, {
    method: "DELETE",
  });
}

export async function listDeletionsApi(): Promise<DeletionRecord[]> {
  const res = await apiFetch<{ deletions: DeletionRecord[] }>("/api/deletions");
  return res.deletions;
}

export async function retryDeletionApi(deletionId: string): Promise<DeletionRecord> {
  const res = await apiFetch<{ deletion: DeletionRecord }>(`/api/deletions/${deletionId}/retry`, {
    method: "POST",
  });
  return res.deletion;
}

export async function listGlossaryApi(paperId: string): Promise<GlossaryTerm[]> {
  const res = await apiFetch<{ terms: GlossaryTerm[] }>(`/api/papers/${paperId}/glossary`);
  return res.terms;
}

export async function createGlossaryTermApi(
  paperId: string,
  payload: { term_en: string; term_zh: string; note?: string }
): Promise<GlossaryTerm> {
  const res = await apiFetch<{ term: GlossaryTerm }>(`/api/papers/${paperId}/glossary`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.term;
}

export async function updateGlossaryTermApi(
  termId: string,
  payload: { term_en?: string; term_zh?: string; note?: string }
): Promise<GlossaryTerm> {
  const res = await apiFetch<{ term: GlossaryTerm }>(`/api/glossary/${termId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.term;
}

export async function deleteGlossaryTermApi(termId: string): Promise<void> {
  await apiFetch<{ deleted: boolean }>(`/api/glossary/${termId}`, {
    method: "DELETE",
  });
}

export async function listTranslationsApi(
  paperId: string,
  chapterId?: string | null,
  engine: "default" | "ai" = "default"
): Promise<BilingualParagraphItem[]> {
  const sp = new URLSearchParams({ engine });
  if (chapterId) sp.set("chapter_id", chapterId);
  const res = await apiFetch<{ items: BilingualParagraphItem[] }>(
    `/api/papers/${paperId}/translations?${sp.toString()}`
  );
  return res.items;
}

export async function getTranslatePreviewApi(
  paperId: string,
  scope: "chapter" | "paper",
  chapterId?: string | null,
  engine: "default" | "ai" = "default"
): Promise<TranslatePreview> {
  const sp = new URLSearchParams({ scope, engine });
  if (chapterId) sp.set("chapter_id", chapterId);
  return apiFetch<TranslatePreview>(`/api/papers/${paperId}/translate-preview?${sp.toString()}`);
}

export async function translateChapterApi(
  paperId: string,
  chapterId: string,
  force = false,
  engine: "default" | "ai" = "default",
  mtConsent = false
): Promise<{ job_id: string }> {
  return apiFetch<{ job_id: string }>(
    `/api/papers/${paperId}/translate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chapter_id: chapterId,
        force,
        engine,
        ...(engine === "default" && mtConsent ? { mt_consent: true } : {}),
      }),
    },
    { useLlmAuth: engine === "ai", useSelectedModel: engine === "ai" }
  );
}

export async function translatePaperApi(
  paperId: string,
  force = false,
  engine: "default" | "ai" = "default",
  mtConsent = false
): Promise<{ job_id: string }> {
  return apiFetch<{ job_id: string }>(
    `/api/papers/${paperId}/translate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: "paper",
        force,
        engine,
        ...(engine === "default" && mtConsent ? { mt_consent: true } : {}),
      }),
    },
    { useLlmAuth: engine === "ai", useSelectedModel: engine === "ai" }
  );
}

export async function translateParagraphApi(
  paperId: string,
  paragraphId: string,
  engine: "default" | "ai" = "default",
  mtConsent = false
): Promise<{ job_id: string }> {
  return apiFetch<{ job_id: string }>(
    `/api/papers/${paperId}/translate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        paragraph_id: paragraphId,
        force: true,
        engine,
        ...(engine === "default" && mtConsent ? { mt_consent: true } : {}),
      }),
    },
    { useLlmAuth: engine === "ai", useSelectedModel: engine === "ai" }
  );
}

export async function updateTranslationApi(
  paperId: string,
  paragraphId: string,
  text: string,
  engine: "default" | "ai" = "default"
): Promise<TranslationEntry> {
  const sp = new URLSearchParams({ engine });
  const res = await apiFetch<{ translation: TranslationEntry }>(
    `/api/papers/${paperId}/translations/${paragraphId}?${sp.toString()}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    }
  );
  return res.translation;
}

export function getTranslatedPdfUrl(
  paperId: string,
  version: number,
  download = false,
  engine: "default" | "ai" = "default"
): string {
  const sp = new URLSearchParams({ v: String(version), engine });
  if (download) sp.set("download", "1");
  return buildApiUrl(`/api/papers/${paperId}/translated-pdf?${sp.toString()}`);
}
