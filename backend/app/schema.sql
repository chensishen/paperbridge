CREATE TABLE IF NOT EXISTS papers(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  file_sha256 TEXT NOT NULL UNIQUE,
  file_path TEXT NOT NULL,
  page_count INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL,
  is_current INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chapters(
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  parent_id TEXT,
  title TEXT NOT NULL,
  level INTEGER NOT NULL,
  ord INTEGER NOT NULL,
  page_start INTEGER NOT NULL,
  page_end INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('outline','heuristic','pagerange'))
);

CREATE TABLE IF NOT EXISTS paragraphs(
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  page INTEGER NOT NULL,
  text TEXT NOT NULL,
  norm_text TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  bboxes TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('body','heading','caption','formula','reference','other')),
  has_formula INTEGER NOT NULL DEFAULT 0
);

CREATE VIRTUAL TABLE IF NOT EXISTS paragraphs_fts USING fts5(
  norm_text,
  content='paragraphs',
  tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS paragraphs_ai AFTER INSERT ON paragraphs BEGIN
  INSERT INTO paragraphs_fts(rowid, norm_text) VALUES (new.rowid, new.norm_text);
END;

CREATE TRIGGER IF NOT EXISTS paragraphs_ad AFTER DELETE ON paragraphs BEGIN
  INSERT INTO paragraphs_fts(paragraphs_fts, rowid, norm_text) VALUES('delete', old.rowid, old.norm_text);
END;

CREATE TRIGGER IF NOT EXISTS paragraphs_au AFTER UPDATE ON paragraphs BEGIN
  INSERT INTO paragraphs_fts(paragraphs_fts, rowid, norm_text) VALUES('delete', old.rowid, old.norm_text);
  INSERT INTO paragraphs_fts(rowid, norm_text) VALUES (new.rowid, new.norm_text);
END;

CREATE TABLE IF NOT EXISTS reading_sessions(
  paper_id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  scroll_ratio REAL NOT NULL,
  scale REAL NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS answers(
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('ask','explain')),
  question TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK(scope_type IN ('selection','chapter','paper')),
  scope_label TEXT NOT NULL,
  scope_paragraph_ids TEXT NOT NULL,
  explain_level TEXT CHECK(explain_level IN ('intro','academic')),
  answer_language TEXT NOT NULL DEFAULT 'zh' CHECK(answer_language IN ('zh','en')),
  answer_text TEXT NOT NULL,
  support_status TEXT NOT NULL CHECK(support_status IN ('supported','partial','unsupported')),
  dropped_evidence INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL,
  model TEXT,
  job_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evidence(
  id TEXT PRIMARY KEY,
  answer_id TEXT NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
  paragraph_id TEXT NOT NULL REFERENCES paragraphs(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  quote TEXT NOT NULL,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  ord INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notes(
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  paragraph_id TEXT,
  anchor TEXT NOT NULL,
  quote TEXT NOT NULL,
  assist_text TEXT,
  assist_kind TEXT CHECK(assist_kind IN ('explain','answer','translation')),
  assist_ref TEXT,
  assist_scope_type TEXT,
  assist_scope_label TEXT,
  assist_level TEXT,
  assist_language TEXT,
  assist_provider TEXT,
  assist_demo INTEGER NOT NULL DEFAULT 0,
  annotation TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs(
  id TEXT PRIMARY KEY,
  paper_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('import','ask','explain','translate')),
  status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled','superseded')),
  dedupe_key TEXT,
  payload TEXT NOT NULL,
  result_json TEXT,
  stage TEXT,
  progress_text TEXT,
  progress_current INTEGER,
  progress_total INTEGER,
  provider TEXT,
  sent_to_cloud INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  parent_job_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS translations(
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  paragraph_id TEXT NOT NULL REFERENCES paragraphs(id) ON DELETE CASCADE,
  target TEXT NOT NULL DEFAULT 'zh',
  text TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('ok','low_confidence')),
  warning TEXT,
  term_issues TEXT NOT NULL DEFAULT '[]',
  provider TEXT NOT NULL,
  model TEXT,
  job_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(paragraph_id, target, provider)
);

CREATE TABLE IF NOT EXISTS glossary_terms(
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  term_en TEXT NOT NULL,
  term_zh TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(paper_id, term_en)
);

CREATE TABLE IF NOT EXISTS provider_consents(
  provider TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK(mode IN ('session','always')),
  granted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deletion_requests(
  id TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL CHECK(target_kind IN ('paper')),
  target_id TEXT NOT NULL,
  target_label TEXT NOT NULL,
  provider TEXT,
  local_status TEXT NOT NULL DEFAULT 'local_cleared' CHECK(local_status IN ('local_cleared')),
  remote_status TEXT NOT NULL CHECK(remote_status IN ('not_applicable','pending','confirmed','failed')),
  remote_reference TEXT,
  error_code TEXT,
  error_message TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chapters_paper_ord ON chapters(paper_id, ord);
CREATE INDEX IF NOT EXISTS idx_paragraphs_paper_page_ord ON paragraphs(paper_id, page, ord);
CREATE INDEX IF NOT EXISTS idx_paragraphs_chapter_ord ON paragraphs(chapter_id, ord);
CREATE INDEX IF NOT EXISTS idx_answers_paper_created ON answers(paper_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_evidence_answer_ord ON evidence(answer_id, ord);
CREATE INDEX IF NOT EXISTS idx_notes_paper_page_created ON notes(paper_id, page, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_paper_status ON jobs(paper_id, status);
CREATE INDEX IF NOT EXISTS idx_jobs_dedupe_status ON jobs(dedupe_key, status);
CREATE INDEX IF NOT EXISTS idx_translations_paper_para ON translations(paper_id, paragraph_id);
