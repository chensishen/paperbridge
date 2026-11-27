import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BilingualParagraphItem,
  cancelJob,
  ChapterItem,
  createGlossaryTermApi,
  deleteGlossaryTermApi,
  getJob,
  getTranslatePreviewApi,
  GlossaryTerm,
  JobObject,
  listGlossaryApi,
  listTranslationsApi,
  ProviderSettings,
  ReadingOrder,
  retryJobApi,
  translateChapterApi,
  translatePaperApi,
  translateParagraphApi,
  TranslatePreview,
  updateGlossaryTermApi,
} from "../api/client";
import { ConfirmDialog } from "./ConfirmDialog";
import { TranslateEngine } from "../utils/defaultTranslator";

interface TranslationPanelProps {
  paperId: string;
  chapters: ChapterItem[];
  activeChapterId: string | null;
  providerSettings: ProviderSettings | null;
  paperFileMissing: boolean;
  readingOrder: ReadingOrder;
  reparsingPaper: boolean;
  translateEngine: TranslateEngine;
  onChangeTranslateEngine: (engine: TranslateEngine) => void;
  onReparsePaper: (order: ReadingOrder) => Promise<void>;
  onTranslationsUpdated?: () => void;
  withCloudConsent: (
    scopeLabel: string,
    paragraphCount: number,
    charCount: number,
    runAuthorized: () => Promise<void>,
    runWhenDenied?: () => Promise<void>
  ) => Promise<void>;
  onJumpToParagraph: (
    page: number,
    bboxes: number[][],
    quote: string,
    triggerEl: HTMLElement | null
  ) => void;
  onAnnounce: (msg: string) => void;
}

export function TranslationPanel({
  paperId,
  chapters,
  activeChapterId,
  providerSettings,
  paperFileMissing,
  readingOrder,
  reparsingPaper,
  translateEngine,
  onChangeTranslateEngine,
  onReparsePaper,
  onTranslationsUpdated,
  withCloudConsent,
  onJumpToParagraph,
  onAnnounce,
}: TranslationPanelProps): React.ReactElement {
  const [selectedChapterId, setSelectedChapterId] = useState<string>(activeChapterId ?? "__all__");
  const [draftOrder, setDraftOrder] = useState<ReadingOrder>(readingOrder);
  const [items, setItems] = useState<BilingualParagraphItem[]>([]);
  const [glossary, setGlossary] = useState<GlossaryTerm[]>([]);
  const [showGlossary, setShowGlossary] = useState(false);
  const [activeSyncPid, setActiveSyncPid] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<JobObject | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  // Glossary form state
  const [termEn, setTermEn] = useState("");
  const [termZh, setTermZh] = useState("");
  const [termNote, setTermNote] = useState("");
  const [editingTermId, setEditingTermId] = useState<string | null>(null);
  const [glossaryError, setGlossaryError] = useState<string | null>(null);

  // Full-paper confirmation dialogs (§9.7, T-P1-07)
  const [paperConfirmPreview, setPaperConfirmPreview] = useState<TranslatePreview | null>(null);
  const [extraCloudConfirmPreview, setExtraCloudConfirmPreview] = useState<TranslatePreview | null>(
    null
  );

  const enRefs = useRef<Record<string, HTMLElement | null>>({});
  const zhRefs = useRef<Record<string, HTMLElement | null>>({});
  const userPickedChapterRef = useRef(false);

  // Keep draftOrder synced with prop
  useEffect(() => {
    setDraftOrder(readingOrder);
  }, [readingOrder]);

  // If chapters were replaced (e.g. after reparse), reset stale selectedChapterId
  useEffect(() => {
    if (
      selectedChapterId !== "__all__" &&
      !chapters.some((c) => c.id === selectedChapterId)
    ) {
      userPickedChapterRef.current = false;
      setSelectedChapterId(activeChapterId ?? "__all__");
    }
  }, [chapters, selectedChapterId, activeChapterId]);

  // Sync default chapter selection with reader's active chapter until user manually chooses
  useEffect(() => {
    if (!userPickedChapterRef.current && activeChapterId) {
      setSelectedChapterId(activeChapterId);
    }
  }, [activeChapterId]);

  const effectiveChapterId = selectedChapterId === "__all__" ? null : selectedChapterId;

  const refreshTranslations = useCallback(async () => {
    try {
      const list = await listTranslationsApi(paperId, effectiveChapterId);
      setItems(list);
    } catch {
      // ignore transient errors
    }
  }, [paperId, effectiveChapterId]);

  const refreshGlossary = useCallback(async () => {
    try {
      const terms = await listGlossaryApi(paperId);
      setGlossary(terms);
    } catch {
      // ignore
    }
  }, [paperId]);

  useEffect(() => {
    void refreshTranslations();
  }, [refreshTranslations, chapters]);

  useEffect(() => {
    void refreshGlossary();
  }, [refreshGlossary]);

  // Poll active batch translation job every 300ms
  useEffect(() => {
    if (!activeJob || (activeJob.status !== "queued" && activeJob.status !== "running")) {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const latest = await getJob(activeJob.id);
        setActiveJob(latest);
        // Refresh bilingual rows incrementally while translating!
        await refreshTranslations();
        if (latest.status === "succeeded") {
          onTranslationsUpdated?.();
          onAnnounce("翻译已完成");
        } else if (latest.status === "cancelled") {
          onTranslationsUpdated?.();
          onAnnounce(latest.progress_text || "翻译任务已取消");
        } else if (latest.status === "failed") {
          onAnnounce(latest.error?.message || "翻译任务失败");
        }
      } catch {
        // retry on next tick
      }
    }, 300);
    return () => window.clearInterval(timer);
  }, [activeJob, refreshTranslations, onTranslationsUpdated, onAnnounce]);

  const startChapterTranslate = async (force = false) => {
    const chId = effectiveChapterId ?? activeChapterId ?? chapters[0]?.id;
    if (!chId) {
      setStatusError("当前没有可翻译的章节。");
      return;
    }
    setStatusError(null);
    try {
      const preview = await getTranslatePreviewApi(paperId, "chapter", chId);
      const dispatch = async () => {
        const { job_id } = await translateChapterApi(paperId, chId, force, translateEngine);
        const job = await getJob(job_id);
        setActiveJob(job);
        if (job.status === "succeeded") await refreshTranslations();
      };
      await withCloudConsent(
        preview.scope_label,
        preview.paragraph_count,
        preview.char_count,
        dispatch,
        dispatch
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "启动章节翻译失败。");
    }
  };

  const handleClickPaperTranslate = async () => {
    setStatusError(null);
    try {
      const preview = await getTranslatePreviewApi(paperId, "paper");
      setPaperConfirmPreview(preview);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "获取全文翻译统计失败。");
    }
  };

  const dispatchPaperTranslate = async (preview: TranslatePreview, force = false) => {
    const dispatch = async () => {
      try {
        const { job_id } = await translatePaperApi(paperId, force, translateEngine);
        const job = await getJob(job_id);
        setActiveJob(job);
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : "启动全文翻译失败。");
      }
    };
    await withCloudConsent(
      preview.scope_label,
      preview.paragraph_count,
      preview.char_count,
      dispatch,
      dispatch
    );
  };

  const handleRetranslateParagraph = async (item: BilingualParagraphItem) => {
    setStatusError(null);
    const dispatch = async () => {
      try {
        const { job_id } = await translateParagraphApi(paperId, item.paragraph_id, translateEngine);
        const job = await getJob(job_id);
        setActiveJob(job);
        if (job.status === "succeeded") await refreshTranslations();
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : "重译该段失败。");
      }
    };
    await withCloudConsent(
      `单段重译 · 第 ${item.page} 页`,
      1,
      item.source_text.length,
      dispatch,
      dispatch
    );
  };

  const handleSyncFromEn = (item: BilingualParagraphItem, triggerEl: HTMLElement) => {
    setActiveSyncPid(item.paragraph_id);
    const zhEl = zhRefs.current[item.paragraph_id];
    zhEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (!paperFileMissing) {
      onJumpToParagraph(item.page, item.bboxes, item.source_text.slice(0, 120), triggerEl);
    }
  };

  const handleSyncFromZh = (item: BilingualParagraphItem, triggerEl: HTMLElement) => {
    setActiveSyncPid(item.paragraph_id);
    const enEl = enRefs.current[item.paragraph_id];
    enEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (!paperFileMissing) {
      onJumpToParagraph(item.page, item.bboxes, item.source_text.slice(0, 120), triggerEl);
    }
  };

  const handleSaveGlossary = async (e: React.FormEvent) => {
    e.preventDefault();
    setGlossaryError(null);
    const en = termEn.trim();
    const zh = termZh.trim();
    if (!en || !zh) {
      setGlossaryError("请填写英文术语和中文译名。");
      return;
    }
    try {
      if (editingTermId) {
        await updateGlossaryTermApi(editingTermId, {
          term_en: en,
          term_zh: zh,
          note: termNote.trim() || undefined,
        });
        setEditingTermId(null);
        onAnnounce(`已更新术语：${en}`);
      } else {
        await createGlossaryTermApi(paperId, {
          term_en: en,
          term_zh: zh,
          note: termNote.trim() || undefined,
        });
        onAnnounce(`已添加术语：${en} → ${zh}`);
      }
      setTermEn("");
      setTermZh("");
      setTermNote("");
      await refreshGlossary();
    } catch (err) {
      setGlossaryError(err instanceof Error ? err.message : "保存术语失败。");
    }
  };

  const providerNotReady = providerSettings ? !providerSettings.configured : false;

  const translatedCount = useMemo(
    () => items.filter((it) => it.translation !== null).length,
    [items]
  );

  return (
    <div data-testid="pb-translation-panel" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      {/* Scope & Actions Bar */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "8px",
          padding: "8px",
          borderRadius: "6px",
          border: "1px solid var(--pb-border-light)",
          background: "var(--pb-surface-subtle)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <label htmlFor="pb-tr-chapter-select" style={{ fontSize: "0.78rem", whiteSpace: "nowrap" }}>
            对照范围
          </label>
          <select
            id="pb-tr-chapter-select"
            data-testid="pb-tr-chapter-select"
            value={selectedChapterId}
            onChange={(e) => {
              userPickedChapterRef.current = true;
              setSelectedChapterId(e.target.value);
            }}
            style={{
              flex: 1,
              minHeight: "30px",
              padding: "3px 6px",
              borderRadius: "5px",
              border: "1px solid var(--pb-border)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              fontSize: "0.8rem",
            }}
          >
            <option value="__all__">全部章节（正文）</option>
            {chapters.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.title}（p{ch.page_start}–{ch.page_end}）
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
          <button
            type="button"
            data-testid="pb-translate-chapter-btn"
            disabled={providerNotReady || selectedChapterId === "__all__"}
            onClick={() => void startChapterTranslate(false)}
            style={{
              minHeight: "30px",
              padding: "4px 10px",
              borderRadius: "5px",
              border: "none",
              background:
                providerNotReady || selectedChapterId === "__all__"
                  ? "var(--pb-border-light)"
                  : "var(--pb-accent)",
              color:
                providerNotReady || selectedChapterId === "__all__"
                  ? "var(--pb-text-muted)"
                  : "var(--pb-accent-contrast)",
              fontSize: "0.8rem",
              fontWeight: 600,
              cursor:
                providerNotReady || selectedChapterId === "__all__" ? "not-allowed" : "pointer",
            }}
          >
            翻译当前章节
          </button>

          <button
            type="button"
            data-testid="pb-translate-paper-btn"
            disabled={providerNotReady}
            onClick={() => void handleClickPaperTranslate()}
            style={{
              minHeight: "30px",
              padding: "4px 10px",
              borderRadius: "5px",
              border: "1px solid var(--pb-border)",
              background: "var(--pb-surface)",
              color: providerNotReady ? "var(--pb-text-muted)" : "var(--pb-text)",
              fontSize: "0.8rem",
              cursor: providerNotReady ? "not-allowed" : "pointer",
            }}
          >
            翻译全文
          </button>

          <button
            type="button"
            data-testid="pb-toggle-glossary-btn"
            aria-expanded={showGlossary}
            onClick={() => setShowGlossary((v) => !v)}
            style={{
              minHeight: "30px",
              padding: "4px 10px",
              borderRadius: "5px",
              border: "1px solid var(--pb-border)",
              background: showGlossary ? "var(--pb-accent-soft)" : "var(--pb-surface)",
              color: "var(--pb-text)",
              fontSize: "0.8rem",
              cursor: "pointer",
            }}
          >
            术语表 ({glossary.length})
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <label htmlFor="pb-tr-engine-select" style={{ fontSize: "0.78rem", whiteSpace: "nowrap" }}>
            翻译引擎
          </label>
          <select
            id="pb-tr-engine-select"
            data-testid="pb-tr-panel-engine-select"
            value={translateEngine}
            onChange={(e) => onChangeTranslateEngine(e.target.value as TranslateEngine)}
            style={{
              flex: 1,
              minHeight: "28px",
              padding: "2px 6px",
              borderRadius: "5px",
              border: "1px solid var(--pb-border)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              fontSize: "0.78rem",
            }}
          >
            <option value="default">默认翻译系统（不进入 AI 解析）</option>
            <option value="ai">AI 模型翻译（结合术语表）</option>
          </select>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <label htmlFor="pb-tr-reading-order" style={{ fontSize: "0.78rem", whiteSpace: "nowrap" }}>
            解析顺序
          </label>
          <select
            id="pb-tr-reading-order"
            data-testid="pb-tr-reading-order-select"
            value={draftOrder}
            disabled={reparsingPaper || paperFileMissing}
            onChange={(e) => setDraftOrder(e.target.value as ReadingOrder)}
            style={{
              flex: 1,
              minHeight: "28px",
              padding: "2px 6px",
              borderRadius: "5px",
              border: "1px solid var(--pb-border)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              fontSize: "0.78rem",
            }}
          >
            <option value="auto">智能分栏（自动）</option>
            <option value="top_to_bottom">从上到下</option>
            <option value="left_to_right">从左到右</option>
          </select>
          <button
            type="button"
            data-testid="pb-tr-reparse-btn"
            disabled={reparsingPaper || paperFileMissing}
            onClick={() => void onReparsePaper(draftOrder)}
            style={{
              minHeight: "28px",
              padding: "3px 9px",
              borderRadius: "5px",
              border: "1px solid var(--pb-border)",
              background: "var(--pb-surface)",
              color: reparsingPaper || paperFileMissing ? "var(--pb-text-muted)" : "var(--pb-text)",
              fontSize: "0.78rem",
              cursor: reparsingPaper || paperFileMissing ? "not-allowed" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {reparsingPaper ? "解析中…" : "重新解析"}
          </button>
        </div>

        <div style={{ fontSize: "0.74rem", color: "var(--pb-text-muted)" }}>
          已译 {translatedCount} / {items.length} 段（点击任意英文或中文段落可双向联动定位）
        </div>
      </div>

      {statusError && (
        <div
          role="alert"
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            border: "1px solid var(--pb-danger)",
            background: "var(--pb-danger-soft)",
            color: "var(--pb-danger)",
            fontSize: "0.8rem",
          }}
        >
          {statusError}
        </div>
      )}

      {/* Active Batch Translation Progress Card (§9.9, T-P1-07) */}
      {activeJob && (
        <div
          data-testid="pb-batch-translate-job"
          data-job-status={activeJob.status}
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            border: "1px solid var(--pb-border)",
            background: "var(--pb-surface)",
            fontSize: "0.8rem",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
            <strong style={{ color: "var(--pb-text)" }}>
              {activeJob.status === "queued" || activeJob.status === "running"
                ? activeJob.progress_text || "正在翻译…"
                : activeJob.status === "succeeded"
                  ? `翻译完成（共处理 ${activeJob.progress_total ?? items.length} 段）`
                  : activeJob.status === "cancelled"
                    ? activeJob.progress_text || "翻译已取消"
                    : activeJob.error?.message || "翻译失败"}
            </strong>

            {(activeJob.status === "queued" || activeJob.status === "running") && (
              <button
                type="button"
                data-testid="pb-cancel-translate-job-btn"
                onClick={async () => {
                  try {
                    const updated = await cancelJob(activeJob.id);
                    setActiveJob(updated);
                    await refreshTranslations();
                  } catch {
                    // ignore
                  }
                }}
                style={{
                  minHeight: "26px",
                  padding: "2px 8px",
                  borderRadius: "4px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  cursor: "pointer",
                }}
              >
                取消
              </button>
            )}
          </div>

          {(activeJob.status === "queued" || activeJob.status === "running") &&
            activeJob.progress_total !== null &&
            activeJob.progress_total > 0 && (
              <div
                role="progressbar"
                aria-label="翻译进度"
                aria-valuenow={activeJob.progress_current ?? 0}
                aria-valuemin={0}
                aria-valuemax={activeJob.progress_total}
                style={{
                  marginTop: "6px",
                  height: "6px",
                  borderRadius: "4px",
                  background: "var(--pb-border-light)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: `${Math.min(100, Math.round(((activeJob.progress_current ?? 0) / activeJob.progress_total) * 100))}%`,
                    height: "100%",
                    background: "var(--pb-accent)",
                  }}
                />
              </div>
            )}

          {(activeJob.status === "cancelled" || activeJob.status === "failed") && (
            <div style={{ display: "flex", gap: "6px", marginTop: "6px" }}>
              <button
                type="button"
                data-testid="pb-retry-translate-job-btn"
                onClick={async () => {
                  const { job_id } = await retryJobApi(activeJob.id, false);
                  setActiveJob(await getJob(job_id));
                }}
                style={{
                  minHeight: "28px",
                  padding: "3px 10px",
                  borderRadius: "4px",
                  border: "none",
                  background: "var(--pb-accent)",
                  color: "var(--pb-accent-contrast)",
                  cursor: "pointer",
                  fontSize: "0.78rem",
                }}
              >
                继续重试（跳过已译）
              </button>
              <button
                type="button"
                data-testid="pb-force-retry-translate-btn"
                onClick={async () => {
                  const { job_id } = await retryJobApi(activeJob.id, true);
                  setActiveJob(await getJob(job_id));
                }}
                style={{
                  minHeight: "28px",
                  padding: "3px 10px",
                  borderRadius: "4px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  cursor: "pointer",
                  fontSize: "0.78rem",
                }}
              >
                强制重译全部
              </button>
            </div>
          )}
        </div>
      )}

      {/* Glossary Management Section (§9.7, T-P1-05, T-P1-08) */}
      {showGlossary && (
        <section
          aria-label="论文术语表"
          data-testid="pb-glossary-panel"
          style={{
            padding: "8px 10px",
            borderRadius: "6px",
            border: "1px solid var(--pb-border)",
            background: "var(--pb-surface)",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
          }}
        >
          <form onSubmit={(e) => void handleSaveGlossary(e)} style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
              <div>
                <label htmlFor="pb-glossary-en" style={{ display: "block", fontSize: "0.74rem", marginBottom: "2px" }}>
                  英文术语
                </label>
                <input
                  id="pb-glossary-en"
                  data-testid="pb-glossary-en-input"
                  value={termEn}
                  onChange={(e) => setTermEn(e.target.value)}
                  placeholder="如 self-attention"
                  style={{
                    width: "100%",
                    minHeight: "28px",
                    padding: "3px 6px",
                    borderRadius: "4px",
                    border: "1px solid var(--pb-border)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    fontSize: "0.8rem",
                  }}
                />
              </div>
              <div>
                <label htmlFor="pb-glossary-zh" style={{ display: "block", fontSize: "0.74rem", marginBottom: "2px" }}>
                  中文译名
                </label>
                <input
                  id="pb-glossary-zh"
                  data-testid="pb-glossary-zh-input"
                  value={termZh}
                  onChange={(e) => setTermZh(e.target.value)}
                  placeholder="如 自注意力"
                  style={{
                    width: "100%",
                    minHeight: "28px",
                    padding: "3px 6px",
                    borderRadius: "4px",
                    border: "1px solid var(--pb-border)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    fontSize: "0.8rem",
                  }}
                />
              </div>
            </div>
            <div style={{ display: "flex", gap: "6px" }}>
              <input
                aria-label="术语备注"
                value={termNote}
                onChange={(e) => setTermNote(e.target.value)}
                placeholder="备注（可选）"
                style={{
                  flex: 1,
                  minHeight: "28px",
                  padding: "3px 6px",
                  borderRadius: "4px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontSize: "0.78rem",
                }}
              />
              <button
                type="submit"
                data-testid="pb-glossary-save-btn"
                style={{
                  minHeight: "28px",
                  padding: "4px 10px",
                  borderRadius: "4px",
                  border: "none",
                  background: "var(--pb-accent)",
                  color: "var(--pb-accent-contrast)",
                  fontSize: "0.78rem",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {editingTermId ? "更新" : "添加"}
              </button>
            </div>
            {glossaryError && (
              <div role="alert" style={{ color: "var(--pb-danger)", fontSize: "0.75rem" }}>
                {glossaryError}
              </div>
            )}
          </form>

          {glossary.length === 0 ? (
            <p style={{ margin: 0, fontSize: "0.76rem", color: "var(--pb-text-muted)" }}>
              尚未添加术语。添加后，翻译与中文问答将自动遵循此术语表并在译后校验一致性。
            </p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "4px" }}>
              {glossary.map((t) => (
                <li
                  key={t.id}
                  data-testid={`pb-glossary-item-${t.id}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "6px",
                    padding: "4px 6px",
                    borderRadius: "4px",
                    background: "var(--pb-surface-subtle)",
                    fontSize: "0.78rem",
                  }}
                >
                  <span>
                    <strong lang="en">{t.term_en}</strong> → <span>{t.term_zh}</span>
                    {t.note ? `（${t.note}）` : ""}
                  </span>
                  <span style={{ display: "inline-flex", gap: "4px" }}>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTermId(t.id);
                        setTermEn(t.term_en);
                        setTermZh(t.term_zh);
                        setTermNote(t.note ?? "");
                      }}
                      style={{
                        minHeight: "24px",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        border: "1px solid var(--pb-border)",
                        background: "var(--pb-surface)",
                        color: "var(--pb-text)",
                        fontSize: "0.72rem",
                        cursor: "pointer",
                      }}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await deleteGlossaryTermApi(t.id);
                        await refreshGlossary();
                      }}
                      style={{
                        minHeight: "24px",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        border: "1px solid var(--pb-border)",
                        background: "var(--pb-surface)",
                        color: "var(--pb-danger)",
                        fontSize: "0.72rem",
                        cursor: "pointer",
                      }}
                    >
                      删除
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Bilingual Side-by-Side Comparison List (§9.10 S3, T-P1-03, T-P1-04, T-P1-08) */}
      <div
        data-testid="pb-bilingual-list"
        style={{ display: "flex", flexDirection: "column", gap: "8px" }}
      >
        {items.length === 0 ? (
          <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--pb-text-muted)" }}>
            当前章节没有可对照的正文段落。
          </p>
        ) : (
          items.map((item) => {
            const isSynced = activeSyncPid === item.paragraph_id;
            const tr = item.translation;
            const hasTermIssue = Boolean(tr && tr.term_issues.length > 0);
            const hasFormula = item.has_formula;

            return (
              <article
                key={item.paragraph_id}
                data-testid={`pb-bilingual-row-${item.paragraph_id}`}
                data-synced={isSynced ? "true" : "false"}
                style={{
                  borderRadius: "8px",
                  border: isSynced
                    ? "2px solid var(--pb-accent)"
                    : "1px solid var(--pb-border-light)",
                  background: isSynced ? "var(--pb-accent-soft)" : "var(--pb-surface)",
                  padding: "8px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                }}
              >
                {/* Row Header with clickable p.N jump & warning badges */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: "4px",
                  }}
                >
                  <button
                    type="button"
                    data-testid={`pb-bilingual-page-${item.paragraph_id}`}
                    disabled={paperFileMissing}
                    onClick={(e) => {
                      setActiveSyncPid(item.paragraph_id);
                      onJumpToParagraph(
                        item.page,
                        item.bboxes,
                        item.source_text.slice(0, 120),
                        e.currentTarget
                      );
                    }}
                    style={{
                      minHeight: "24px",
                      padding: "2px 8px",
                      borderRadius: "10px",
                      border: "1px solid var(--pb-border)",
                      background: "var(--pb-surface)",
                      color: paperFileMissing ? "var(--pb-text-muted)" : "var(--pb-accent)",
                      fontSize: "0.74rem",
                      fontWeight: 600,
                      cursor: paperFileMissing ? "not-allowed" : "pointer",
                    }}
                  >
                    p.{item.page}
                  </button>

                  <div style={{ display: "inline-flex", flexWrap: "wrap", gap: "4px" }}>
                    {hasFormula && (
                      <span
                        data-testid={`pb-formula-badge-${item.paragraph_id}`}
                        style={{
                          fontSize: "0.72rem",
                          padding: "2px 6px",
                          borderRadius: "4px",
                          background: "var(--pb-warning-soft)",
                          color: "var(--pb-warning)",
                          fontWeight: 600,
                        }}
                      >
                        ∑ 公式警告
                      </span>
                    )}
                    {tr && tr.status === "low_confidence" && !hasFormula && (
                      <span
                        style={{
                          fontSize: "0.72rem",
                          padding: "2px 6px",
                          borderRadius: "4px",
                          background: "var(--pb-warning-soft)",
                          color: "var(--pb-warning)",
                          fontWeight: 600,
                        }}
                      >
                        ⚠ 低置信度
                      </span>
                    )}
                    {!tr && (
                      <span
                        style={{
                          fontSize: "0.72rem",
                          padding: "2px 6px",
                          borderRadius: "4px",
                          background: "var(--pb-surface-subtle)",
                          color: "var(--pb-text-muted)",
                        }}
                      >
                        未翻译
                      </span>
                    )}
                  </div>
                </div>

                {/* Stacked full-width EN / ZH interactive blocks for comfortable reading */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                  }}
                >
                  <div
                    ref={(el) => {
                      enRefs.current[item.paragraph_id] = el;
                    }}
                    role="button"
                    tabIndex={0}
                    lang="en"
                    data-testid={`pb-bilingual-en-${item.paragraph_id}`}
                    data-synced={isSynced ? "true" : "false"}
                    aria-label={`英文原文 第 ${item.page} 页`}
                    onClick={(e) => handleSyncFromEn(item, e.currentTarget)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleSyncFromEn(item, e.currentTarget);
                      }
                    }}
                    style={{
                      padding: "7px 10px",
                      borderRadius: "6px",
                      border: isSynced
                        ? "1px solid var(--pb-accent)"
                        : "1px solid var(--pb-border-subtle)",
                      background: "var(--pb-surface-subtle)",
                      fontFamily: "var(--pb-font-serif)",
                      fontSize: "0.8rem",
                      lineHeight: 1.55,
                      color: "var(--pb-text)",
                      cursor: "pointer",
                      wordBreak: "break-word",
                    }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        fontFamily: "var(--pb-font-sans)",
                        fontSize: "0.68rem",
                        fontWeight: 600,
                        color: "var(--pb-text-muted)",
                        marginBottom: "3px",
                        letterSpacing: "0.03em",
                      }}
                    >
                      EN 原文
                    </div>
                    {item.source_text}
                  </div>

                  <div
                    ref={(el) => {
                      zhRefs.current[item.paragraph_id] = el;
                    }}
                    role="button"
                    tabIndex={0}
                    data-testid={`pb-bilingual-zh-${item.paragraph_id}`}
                    data-synced={isSynced ? "true" : "false"}
                    aria-label={`中文译文 第 ${item.page} 页`}
                    onClick={(e) => handleSyncFromZh(item, e.currentTarget)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleSyncFromZh(item, e.currentTarget);
                      }
                    }}
                    style={{
                      padding: "8px 10px",
                      borderRadius: "6px",
                      border: isSynced
                        ? "1px solid var(--pb-accent)"
                        : "1px solid var(--pb-border-subtle)",
                      borderLeft: tr ? "3px solid var(--pb-accent)" : "3px solid var(--pb-border-light)",
                      background: "var(--pb-surface)",
                      fontSize: "0.84rem",
                      lineHeight: 1.65,
                      color: tr ? "var(--pb-text)" : "var(--pb-text-muted)",
                      cursor: "pointer",
                      wordBreak: "break-word",
                    }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        fontSize: "0.68rem",
                        fontWeight: 600,
                        color: tr ? "var(--pb-accent)" : "var(--pb-text-muted)",
                        marginBottom: "3px",
                      }}
                    >
                      {tr ? "ZH 译文" : "待翻译（显示原文）"}
                    </div>
                    {tr ? tr.text : item.source_text}
                  </div>
                </div>

                {/* Warning Banner & Retranslate Action (§9.7, T-P1-08) */}
                {tr?.warning && (
                  <div
                    data-testid={`pb-term-warning-${item.paragraph_id}`}
                    role="status"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: "6px",
                      padding: "5px 8px",
                      borderRadius: "5px",
                      background: "var(--pb-warning-soft)",
                      border: "1px solid var(--pb-warning)",
                      color: "var(--pb-warning)",
                      fontSize: "0.74rem",
                    }}
                  >
                    <span>⚠ {tr.warning}</span>
                    {hasTermIssue && (
                      <button
                        type="button"
                        data-testid={`pb-retranslate-para-${item.paragraph_id}`}
                        disabled={providerNotReady}
                        onClick={() => void handleRetranslateParagraph(item)}
                        style={{
                          minHeight: "26px",
                          padding: "2px 8px",
                          borderRadius: "4px",
                          border: "1px solid var(--pb-warning)",
                          background: "var(--pb-surface)",
                          color: "var(--pb-text)",
                          fontSize: "0.73rem",
                          fontWeight: 600,
                          cursor: providerNotReady ? "not-allowed" : "pointer",
                        }}
                      >
                        按术语表重译该段
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* Step 1 Full-Paper Translation Confirm Dialog (§9.7, T-P1-07) */}
      {paperConfirmPreview && (
        <ConfirmDialog
          testId="pb-translate-confirm-dialog"
          title="确认开始全文翻译"
          description={
            <div>
              <p style={{ margin: "0 0 6px" }}>
                范围：<strong>{paperConfirmPreview.scope_label}</strong>
              </p>
              <p style={{ margin: "0 0 6px" }}>
                待处理正文共 <strong>{paperConfirmPreview.paragraph_count}</strong> 段，约{" "}
                <strong>{paperConfirmPreview.char_count}</strong> 字符（自动跳过参考文献段落）。
              </p>
              {paperConfirmPreview.already_translated_count > 0 && (
                <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--pb-text-muted)" }}>
                  其中已有 {paperConfirmPreview.already_translated_count} 段译文，默认将自动跳过。
                </p>
              )}
            </div>
          }
          onCancel={() => setPaperConfirmPreview(null)}
          actions={[
            {
              id: "cancel",
              label: "取消",
              variant: "secondary",
              autoFocus: true,
              onClick: () => setPaperConfirmPreview(null),
            },
            {
              id: "start-paper-translate",
              label: "开始翻译",
              variant: "primary",
              onClick: () => {
                const preview = paperConfirmPreview;
                setPaperConfirmPreview(null);
                if (preview.needs_extra_confirm) {
                  setExtraCloudConfirmPreview(preview);
                } else {
                  void dispatchPaperTranslate(preview, false);
                }
              },
            },
          ]}
        />
      )}

      {/* Step 2 Cloud Large-Volume Extra Confirm Dialog (§9.7, T-P1-07) */}
      {extraCloudConfirmPreview && (
        <ConfirmDialog
          testId="pb-translate-extra-confirm-dialog"
          title="大篇幅云端翻译二次确认"
          description={
            <p style={{ margin: 0 }}>
              当前为云端模型，本次全文翻译共{" "}
              <strong>{extraCloudConfirmPreview.paragraph_count}</strong> 段、{" "}
              <strong>{extraCloudConfirmPreview.char_count}</strong> 字符，超过单次发送确认阈值（
              {extraCloudConfirmPreview.confirm_chars} 字符）。即使此前已授权，仍需再次确认后才发送至云端。
            </p>
          }
          onCancel={() => setExtraCloudConfirmPreview(null)}
          actions={[
            {
              id: "cancel",
              label: "取消",
              variant: "secondary",
              autoFocus: true,
              onClick: () => setExtraCloudConfirmPreview(null),
            },
            {
              id: "confirm-extra-cloud-translate",
              label: "确认发送并翻译",
              variant: "danger",
              onClick: () => {
                const preview = extraCloudConfirmPreview;
                setExtraCloudConfirmPreview(null);
                void dispatchPaperTranslate(preview, false);
              },
            },
          ]}
        />
      )}
    </div>
  );
}
