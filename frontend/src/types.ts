export interface Paper {
  id: string;
  title: string;
  file_sha256: string;
  page_count: number;
  size_bytes: number;
  is_current: boolean;
  created_at: string;
  file_missing: boolean;
}

export interface Chapter {
  id: string;
  paper_id: string;
  parent_id: string | null;
  title: string;
  level: number;
  ord: number;
  page_start: number;
  page_end: number;
  source: "outline" | "heuristic" | "pagerange";
  children: Chapter[];
}

export interface ReadingSession {
  page: number;
  scroll_ratio: number;
  scale: number;
}

export interface Paragraph {
  id: string;
  paper_id: string;
  chapter_id: string;
  ord: number;
  page: number;
  text: string;
  bboxes: number[][];
  kind: "body" | "heading" | "caption" | "formula" | "reference" | "other";
  has_formula: boolean;
}

export interface Anchor {
  paragraph_id: string;
  paragraph_ids: string[];
  page: number;
  char_start: number;
  char_end: number;
  text_hash: string;
  prefix: string;
  suffix: string;
  quote: string;
}

export interface Evidence {
  id: string;
  paragraph_id: string;
  page: number;
  quote: string;
  start_offset: number;
  end_offset: number;
  ord: number;
}

export interface Answer {
  id: string;
  kind: "ask" | "explain";
  question: string;
  scope_type: "selection" | "chapter" | "paper";
  scope_label: string;
  explain_level: "intro" | "academic" | null;
  answer_language: "zh" | "en";
  answer_text: string;
  support_status: "supported" | "partial" | "unsupported";
  dropped_evidence: number;
  provider: string;
  model: string | null;
  created_at: string;
  evidence: Evidence[];
}

export interface Note {
  id: string;
  paper_id: string;
  page: number;
  paragraph_id: string | null;
  anchor: Anchor;
  quote: string;
  assist_text: string | null;
  assist_kind: "explain" | "answer" | "translation" | null;
  assist_ref: string | null;
  assist_scope_type: string | null;
  assist_scope_label: string | null;
  assist_level: "intro" | "academic" | null;
  assist_language: "zh" | "en" | null;
  assist_provider: string | null;
  assist_demo: boolean;
  annotation: string;
  created_at: string;
  updated_at: string;
  anchor_valid: boolean;
}

export interface Job {
  id: string;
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
  paper_id: string | null;
}

export interface Provider {
  name: string;
  is_cloud: boolean;
  model: string | null;
  configured: boolean;
  consent: "session" | "always" | null;
}

export interface ScopeOption {
  available: boolean;
  reason: string | null;
  paragraph_count: number;
  label: string | null;
}

export interface Scopes {
  selection: ScopeOption;
  chapter: ScopeOption;
  paper: ScopeOption;
  provider: { ready: boolean; reason: string | null };
}

export type ScopeType = "selection" | "chapter" | "paper";

export interface TranslationItem {
  paragraph: Paragraph;
  translation: {
    id: string;
    text: string;
    status: "ok" | "low_confidence";
    warning: string | null;
    term_issues: Array<{ term_en: string; term_zh: string }>;
  } | null;
  missing: boolean;
}

export interface SearchHit {
  paragraph_id: string;
  page: number;
  chapter_id: string;
  snippet: string;
  highlight_start: number;
  highlight_end: number;
}
