import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AnchorObject,
  AnswerItem,
  apiFetch,
  askQuestionApi,
  cancelJob,
  ChapterItem,
  createNoteApi,
  deleteNoteApi,
  deletePaperApi,
  DeletePreview,
  EvidenceItem,
  explainSelectionApi,
  fetchAllParagraphs,
  getDeletePreviewApi,
  getJob,
  getProviderSettingsApi,
  getScopesApi,
  grantConsentApi,
  listAnswersApi,
  listNotesApi,
  NoteItem,
  openPaperApi,
  PaperSummary,
  ParagraphItem,
  patchNoteApi,
  ProviderSettings,
  ReadingOrder,
  ReadingSession,
  reparsePaperApi,
  resolveAnchorApi,
  retryJobApi,
  ScopesResponse,
  SearchHit,
  searchPaperApi,
  translateSelectionApi,
} from "./api/client";
import { AnswerPanel } from "./components/AnswerPanel";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ConsentDialog } from "./components/ConsentDialog";
import { ExportPreview } from "./components/ExportPreview";
import { ImportDialog } from "./components/ImportDialog";
import { JobStatus, TrackedJob } from "./components/JobStatus";
import { MarkPopover } from "./components/MarkPopover";
import { clearNoteDraft, NotesController, NotesPanel } from "./components/NotesPanel";
import { Reader, ReaderHandle } from "./components/Reader";
import {
  AnswerLanguage,
  ExplainLevel,
  ScopeSelector,
  ScopeType,
} from "./components/ScopeSelector";
import { InlineTranslationResult, SelectionToolbar } from "./components/SelectionToolbar";
import { SettingsPanel } from "./components/SettingsPanel";
import { Sidebar } from "./components/Sidebar";
import { TranslatedPdfPane, TranslatedPdfPaneHandle } from "./components/TranslatedPdfPane";
import { computeBreakpoint, LeftTab, useAppStore } from "./store/appStore";
import {
  readTranslateEngine,
  saveTranslateEngine,
  TranslateEngine,
  tryBrowserNativeTranslate,
} from "./utils/defaultTranslator";
import { SelectionUnit, snapDomSelectionToQuote } from "./utils/selectionSnap";

interface CurrentPaperResponse {
  paper: PaperSummary | null;
  chapters?: ChapterItem[];
  reading_session?: ReadingSession;
}

const AI_PREFS_KEY = "pb:ai-prefs";

function readInitialAiPrefs(): { level: ExplainLevel; language: AnswerLanguage } {
  try {
    const raw = localStorage.getItem(AI_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { level?: string; language?: string };
      return {
        level: parsed.level === "academic" ? "academic" : "intro",
        language: parsed.language === "en" ? "en" : "zh",
      };
    }
  } catch {
    // ignore
  }
  return { level: "intro", language: "zh" };
}

function saveAiPrefs(level: ExplainLevel, language: AnswerLanguage): void {
  try {
    localStorage.setItem(AI_PREFS_KEY, JSON.stringify({ level, language }));
  } catch {
    // ignore
  }
}

export function App(): React.ReactElement {
  const readerRef = useRef<ReaderHandle | null>(null);
  const translatedPdfRef = useRef<TranslatedPdfPaneHandle | null>(null);
  const pageInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const askInputRef = useRef<HTMLTextAreaElement | null>(null);
  const notesControllerRef = useRef<NotesController | null>(null);
  const pollFailCountsRef = useRef<Record<string, number>>({});

  const [showTranslatedPdf, setShowTranslatedPdf] = useState(false);
  const [showTranslateMenu, setShowTranslateMenu] = useState(false);
  const [readerEffectiveScale, setReaderEffectiveScale] = useState(1.0);

  const handleSyncTranslatedScroll = useCallback((top: number) => {
    translatedPdfRef.current?.syncScrollTop(top);
  }, []);
  const handleSyncReaderScroll = useCallback((top: number) => {
    readerRef.current?.syncScrollTop(top);
  }, []);
  const getReaderScrollTop = useCallback(() => readerRef.current?.getScrollTop() ?? 0, []);

  const initPrefs = useMemo(() => readInitialAiPrefs(), []);
  const [explainLevel, setExplainLevel] = useState<ExplainLevel>(initPrefs.level);
  const [answerLanguage, setAnswerLanguage] = useState<AnswerLanguage>(initPrefs.language);
  const [selectedScope, setSelectedScope] = useState<ScopeType>("chapter");
  const [selectedTocChapterId, setSelectedTocChapterId] = useState<string | null>(null);
  const [tocFramedChapterId, setTocFramedChapterId] = useState<string | null>(null);

  const [currentPaper, setCurrentPaper] = useState<PaperSummary | null>(null);
  const [chapters, setChapters] = useState<ChapterItem[]>([]);
  const [initialSession, setInitialSession] = useState<ReadingSession | null>(null);
  const [paragraphs, setParagraphs] = useState<ParagraphItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [answers, setAnswers] = useState<AnswerItem[]>([]);
  const [trackedJobs, setTrackedJobs] = useState<TrackedJob[]>([]);
  const [assistantUnseen, setAssistantUnseen] = useState<"none" | "new" | "failed">("none");
  const [translateEngine, setTranslateEngine] = useState<TranslateEngine>(() =>
    readTranslateEngine()
  );

  const handleChangeTranslateEngine = useCallback((next: TranslateEngine) => {
    setTranslateEngine(next);
    saveTranslateEngine(next);
  }, []);

  const [papersList, setPapersList] = useState<PaperSummary[]>([]);
  const [providerSettings, setProviderSettings] = useState<ProviderSettings | null>(null);
  const [scopes, setScopes] = useState<ScopesResponse | null>(null);

  const [showImportModal, setShowImportModal] = useState(false);
  const [showExportPreview, setShowExportPreview] = useState(false);
  const [showPapersMenu, setShowPapersMenu] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [deletePaperPreview, setDeletePaperPreview] = useState<DeletePreview | null>(null);
  const [readingOrder, setReadingOrder] = useState<ReadingOrder>("auto");
  const [reparsingPaper, setReparsingPaper] = useState(false);
  const [pendingGuardedAction, setPendingGuardedAction] = useState<(() => void) | null>(null);
  const [pendingConsentReq, setPendingConsentReq] = useState<{
    scopeLabel: string;
    paragraphCount: number;
    charCount: number;
    onAuthorized: () => Promise<void>;
    onDenied: () => Promise<void>;
  } | null>(null);

  const [pageInput, setPageInput] = useState("1");
  const [askDraft, setAskDraft] = useState("");
  const [activeAnchorForAsk, setActiveAnchorForAsk] = useState<AnchorObject | null>(null);
  const [activeMarkPopover, setActiveMarkPopover] = useState<{
    noteId: string;
    rect: { top: number; left: number; bottom: number };
  } | null>(null);

  const {
    breakpoint,
    leftCollapsed,
    rightCollapsed,
    singleKeyEnabled,
    doubleClickUnit,
    backendOffline,
    liveAnnouncement,
    inlineNavError,
    currentPage,
    scrollRatio,
    scale,
    scaleMode,
    returnPosition,
    activeHighlight,
    selection,
    pinnedSelection,
    searchQuery,
    setBreakpoint,
    toggleLeftCollapsed,
    toggleRightCollapsed,
    setLeftCollapsed,
    setRightCollapsed,
    setLeftTab,
    setSingleKeyEnabled,
    setDoubleClickUnit,
    setBackendOffline,
    announce,
    setInlineNavError,
    recordReturnPositionIfEmpty,
    clearReturnPosition,
    setActiveHighlight,
    setSelection,
    setPinnedSelection,
    setSearchQuery,
    setSearchResult,
    setSearchLoading,
    setSearchError,
    resetForNewPaper,
  } = useAppStore();

  const runWithDraftGuard = useCallback((action: () => void) => {
    if (notesControllerRef.current?.hasUnsavedDraft()) {
      setPendingGuardedAction(() => action);
    } else {
      action();
    }
  }, []);

  // Clear collapsed assistant badge when user opens assistant
  useEffect(() => {
    if (!rightCollapsed) {
      setAssistantUnseen("none");
    }
  }, [rightCollapsed]);

  // Persist AI prefs (pb:ai-prefs, §9.7, T-60)
  const handleChangeExplainLevel = (lvl: ExplainLevel) => {
    setExplainLevel(lvl);
    saveAiPrefs(lvl, answerLanguage);
  };
  const handleChangeAnswerLanguage = (lang: AnswerLanguage) => {
    setAnswerLanguage(lang);
    saveAiPrefs(explainLevel, lang);
  };

  useEffect(() => {
    if (document.activeElement !== pageInputRef.current) {
      setPageInput(String(currentPage));
    }
  }, [currentPage]);

  useEffect(() => {
    let prev = computeBreakpoint(window.innerWidth);
    setBreakpoint(prev);
    const onResize = () => {
      const next = computeBreakpoint(window.innerWidth);
      if (next !== prev) {
        setBreakpoint(next, prev);
        prev = next;
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [setBreakpoint]);

  const refreshProviderSettings = useCallback(async () => {
    try {
      const ps = await getProviderSettingsApi();
      setProviderSettings(ps);
    } catch {
      // ignore offline
    }
  }, []);

  const loadPaperData = useCallback(
    async (preserveView = false) => {
      try {
        const [cur, listResp, ps] = await Promise.all([
          apiFetch<CurrentPaperResponse>("/api/papers/current"),
          apiFetch<{ papers: PaperSummary[] }>("/api/papers"),
          getProviderSettingsApi().catch(() => null),
        ]);
        setBackendOffline(false);
        setPapersList(listResp.papers);
        if (ps) setProviderSettings(ps);

        if (!cur.paper) {
          setCurrentPaper(null);
          setChapters([]);
          setParagraphs([]);
          setNotes([]);
          setAnswers([]);
          setTrackedJobs([]);
          setSelectedTocChapterId(null);
          setTocFramedChapterId(null);
          setShowTranslatedPdf(false);
          setShowTranslateMenu(false);
          setInitialSession(null);
          return;
        }

        const isSamePaper = currentPaper?.id === cur.paper.id;
        setCurrentPaper(cur.paper);
        try {
          const savedOrder = localStorage.getItem(`pb:reading-order:${cur.paper.id}`);
          if (
            savedOrder === "auto" ||
            savedOrder === "top_to_bottom" ||
            savedOrder === "left_to_right"
          ) {
            setReadingOrder(savedOrder);
          } else {
            setReadingOrder("auto");
          }
        } catch {
          setReadingOrder("auto");
        }
        setChapters(cur.chapters ?? []);
        if (!preserveView || !isSamePaper) {
          setInitialSession(cur.reading_session ?? null);
          if (!isSamePaper) {
            resetForNewPaper();
            setTrackedJobs([]);
            setActiveAnchorForAsk(null);
            setSelectedTocChapterId(null);
            setTocFramedChapterId(null);
          }
        }
        const [paras, noteItems, answerItems] = await Promise.all([
          fetchAllParagraphs(cur.paper.id),
          listNotesApi(cur.paper.id),
          listAnswersApi(cur.paper.id),
        ]);
        setParagraphs(paras);
        setNotes(noteItems);
        setAnswers(answerItems);
      } catch (err) {
        if (err instanceof TypeError) {
          setBackendOffline(true);
        }
      }
    },
    [currentPaper?.id, resetForNewPaper, setBackendOffline]
  );

  const handleReparsePaper = useCallback(
    async (order: ReadingOrder) => {
      if (!currentPaper) return;
      setReparsingPaper(true);
      setInlineNavError(null);
      try {
        const res = await reparsePaperApi(currentPaper.id, order);
        setReadingOrder(res.reading_order);
        try {
          localStorage.setItem(`pb:reading-order:${currentPaper.id}`, res.reading_order);
          localStorage.setItem("pb:reading-order:default", res.reading_order);
        } catch {
          // ignore
        }
        setSelection(null);
        setPinnedSelection(null);
        setActiveHighlight(null);
        await loadPaperData(true);
        const orderLabel =
          res.reading_order === "top_to_bottom"
            ? "从上到下"
            : res.reading_order === "left_to_right"
              ? "从左到右"
              : "智能分栏";
        announce(`已按「${orderLabel}」重新解析，共 ${res.paragraphs_count} 个段落区域`);
      } catch (err) {
        setInlineNavError(err instanceof Error ? err.message : "重新解析论文失败，请重试。");
      } finally {
        setReparsingPaper(false);
      }
    },
    [
      currentPaper,
      loadPaperData,
      setInlineNavError,
      setSelection,
      setPinnedSelection,
      setActiveHighlight,
      announce,
    ]
  );

  useEffect(() => {
    void loadPaperData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll /api/health every 5s when backendOffline (§9.6, T-56)
  useEffect(() => {
    if (!backendOffline) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch("/api/health");
        if (res.ok) {
          setBackendOffline(false);
          announce("已恢复与本地服务的连接");
        }
      } catch {
        // still offline
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [backendOffline, setBackendOffline, announce]);

  // Determine effective selection anchor (live selection OR pinned selection)
  const effectiveAnchor = selection?.anchor ?? pinnedSelection?.anchor ?? activeAnchorForAsk;

  // Infer active chapter accurately from TOC highlight, active selection, or current viewport vertical scroll position
  const activeChapter = useMemo(() => {
    if (!chapters.length) return null;
    if (activeHighlight?.kind === "toc" && activeHighlight.page === currentPage) {
      const pageH = readerRef.current?.getPageHeight() || 842;
      const targetY = activeHighlight.bboxes.length
        ? Math.min(...activeHighlight.bboxes.map((b) => b[1]))
        : 0;
      const targetRatio = Math.max(0, Math.min(0.88, (targetY - 56) / pageH));
      if (!activeHighlight.bboxes.length || Math.abs(scrollRatio - targetRatio) <= 0.28) {
        if (activeHighlight.chapterId) {
          const directCh = chapters.find((c) => c.id === activeHighlight.chapterId);
          if (directCh) return directCh;
        }
        if (activeHighlight.paragraphId) {
          const tocPara = paragraphs.find((p) => p.id === activeHighlight.paragraphId);
          if (tocPara) {
            const found = chapters.find((c) => c.id === tocPara.chapter_id);
            if (found) return found;
          }
        }
      }
    }
    if (effectiveAnchor) {
      const selPara = paragraphs.find((p) => p.id === effectiveAnchor.paragraph_id);
      if (selPara) {
        const found = chapters.find((c) => c.id === selPara.chapter_id);
        if (found) return found;
      }
    }
    const pageParas = paragraphs.filter((p) => p.page === currentPage);
    if (pageParas.length > 0) {
      const pageH = readerRef.current?.getPageHeight() || 842;
      const viewportY = scrollRatio * pageH + 84;
      let visiblePara = pageParas[0];
      for (const p of pageParas) {
        const bbsOnPage = p.bboxes.filter(
          (b) => (b.length >= 5 ? Math.round(b[4]) : p.page) === currentPage
        );
        const minY = bbsOnPage.length ? Math.min(...bbsOnPage.map((b) => b[1])) : 0;
        if (minY <= viewportY) {
          visiblePara = p;
        } else {
          break;
        }
      }
      const found = chapters.find((c) => c.id === visiblePara.chapter_id);
      if (found) return found;
    }
    const covering = chapters.filter(
      (c) => c.page_start <= currentPage && currentPage <= c.page_end
    );
    return covering.length > 0 ? covering[covering.length - 1] : chapters[0];
  }, [chapters, paragraphs, currentPage, scrollRatio, activeHighlight, effectiveAnchor]);

  // Active chapter selected via TOC for Q&A (falls back to current reading chapter if none explicitly clicked yet)
  const qaChapter = useMemo(() => {
    if (selectedTocChapterId) {
      const explicit = chapters.find((c) => c.id === selectedTocChapterId);
      if (explicit) return explicit;
    }
    return activeChapter;
  }, [selectedTocChapterId, chapters, activeChapter]);

  // Dashed chapter scope frame appears after user selects a chapter in TOC (or explicitly clicks "当前章节")
  const chapterScopeIds = useMemo(() => {
    if (!tocFramedChapterId) return null;
    const target = chapters.find((c) => c.id === tocFramedChapterId);
    if (!target) return null;
    const ids = new Set<string>([target.id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const ch of chapters) {
        if (ch.parent_id && ids.has(ch.parent_id) && !ids.has(ch.id)) {
          ids.add(ch.id);
          changed = true;
        }
      }
    }
    return ids;
  }, [tocFramedChapterId, chapters]);

  // Clear dashed chapter frame automatically when user actively selects text on the PDF
  useEffect(() => {
    if (selection) {
      setTocFramedChapterId(null);
    }
  }, [selection]);

  // Refresh GET /api/papers/{id}/scopes debounced <= 150ms (spec <= 200ms, §9.7, T-58)
  useEffect(() => {
    if (!currentPaper) {
      setScopes(null);
      return;
    }
    const selState: "none" | "unresolved" | "ok" =
      selection && !selection.resolving && !selection.anchor
        ? "unresolved"
        : effectiveAnchor
          ? "ok"
          : "none";
    const pids = effectiveAnchor?.paragraph_ids ?? (effectiveAnchor ? [effectiveAnchor.paragraph_id] : []);

    const timer = window.setTimeout(async () => {
      try {
        const res = await getScopesApi(currentPaper.id, {
          chapterId: qaChapter?.id ?? null,
          selection: selState,
          paragraphIds: pids,
        });
        setScopes(res);
        // Auto-select first available scope if current choice is unavailable (§9.7)
        setSelectedScope((prev) => {
          if (selState === "ok" && res.selection.available && selection?.anchor) {
            return "selection";
          }
          if (res[prev].available) return prev;
          if (res.selection.available) return "selection";
          if (res.chapter.available) return "chapter";
          if (res.paper.available) return "paper";
          return prev;
        });
      } catch {
        // ignore transient errors
      }
    }, 120);

    return () => window.clearTimeout(timer);
  }, [currentPaper, qaChapter?.id, effectiveAnchor, selection]);

  // Poll non-terminal jobs every 1s (faster 250ms first polls for snappy Mock UX, §7.2, T-67)
  const activeJobIdsKey = trackedJobs
    .filter((t) => t.job.status === "queued" || t.job.status === "running")
    .map((t) => t.job.id)
    .join(",");

  useEffect(() => {
    if (!activeJobIdsKey || !currentPaper) return;
    const ids = activeJobIdsKey.split(",");

    const pollOnce = async () => {
      for (const jid of ids) {
        try {
          const fresh = await getJob(jid);
          pollFailCountsRef.current[jid] = 0;

          setTrackedJobs((prev) =>
            prev.map((item) => {
              if (item.job.id !== jid) return item;
              const stageChanged = item.job.stage !== fresh.stage;
              if (stageChanged && fresh.progress_text) {
                announce(fresh.progress_text);
              }
              return {
                ...item,
                job: fresh,
                stageStartedAtMs: stageChanged ? Date.now() : item.stageStartedAtMs,
              };
            })
          );

          if (fresh.status === "succeeded") {
            if (fresh.kind === "ask" || fresh.kind === "explain") {
              const updatedAnswers = await listAnswersApi(currentPaper.id);
              setAnswers(updatedAnswers);
              setTrackedJobs((prev) => prev.filter((item) => item.job.id !== jid));
              announce("AI 回答已生成");
              if (useAppStore.getState().rightCollapsed) {
                setAssistantUnseen("new");
              }
            } else {
              setTrackedJobs((prev) => prev.filter((item) => item.job.id !== jid));
            }
          } else if (fresh.status === "failed") {
            announce(`任务失败：${fresh.error?.message ?? "未知错误"}`);
            if (useAppStore.getState().rightCollapsed) {
              setAssistantUnseen("failed");
            }
          } else if (fresh.status === "cancelled") {
            announce("任务已取消");
          } else if (fresh.status === "superseded") {
            announce("旧任务已被新请求取代");
          }
        } catch {
          const fails = (pollFailCountsRef.current[jid] ?? 0) + 1;
          pollFailCountsRef.current[jid] = fails;
          if (fails >= 3) {
            setBackendOffline(true);
          }
        }
      }
    };

    const fastTimer = window.setTimeout(() => void pollOnce(), 200);
    const interval = window.setInterval(() => void pollOnce(), 1000);
    return () => {
      window.clearTimeout(fastTimer);
      window.clearInterval(interval);
    };
  }, [activeJobIdsKey, currentPaper, announce, setBackendOffline]);

  const registerTrackedJob = useCallback(
    (
      jobId: string,
      kind: "ask" | "explain" | "translate",
      meta: {
        question: string;
        scopeType: ScopeType;
        scopeLabel: string;
        anchor?: AnchorObject | null;
        level?: ExplainLevel;
        language: AnswerLanguage;
      }
    ) => {
      const placeholder: TrackedJob = {
        job: {
          id: jobId,
          paper_id: currentPaper?.id ?? null,
          kind,
          status: "queued",
          stage: "queued",
          progress_text: "排队中",
          progress_current: null,
          progress_total: null,
          result: null,
          error: null,
          attempt: 1,
          parent_job_id: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        ...meta,
        stageStartedAtMs: Date.now(),
      };
      setTrackedJobs((prev) => [placeholder, ...prev]);
    },
    [currentPaper?.id]
  );

  // Cloud consent gate (§7.4, T-40..T-43)
  const withCloudConsent = useCallback(
    async (
      scopeLabel: string,
      paragraphCount: number,
      charCount: number,
      runAuthorized: () => Promise<void>,
      runWhenDenied?: () => Promise<void>
    ) => {
      const ps = providerSettings ?? (await getProviderSettingsApi().catch(() => null));
      if (ps && ps.is_cloud && !ps.consent) {
        setPendingConsentReq({
          scopeLabel,
          paragraphCount,
          charCount,
          onAuthorized: runAuthorized,
          onDenied: runWhenDenied ?? runAuthorized,
        });
        return;
      }
      await runAuthorized();
    },
    [providerSettings]
  );

  const handleSubmitAsk = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!currentPaper) return;
    const q = askDraft.trim();
    if (!q) return;
    if (scopes && !scopes.provider.ready) return;
    const scopeAvailable =
      selectedScope === "selection"
        ? Boolean(effectiveAnchor)
        : !scopes || scopes[selectedScope].available;
    if (!scopeAvailable) return;

    const scopeInfo = scopes?.[selectedScope];
    const scopeLabel =
      selectedScope === "selection" && effectiveAnchor
        ? `选中文本 · 第 ${effectiveAnchor.page} 页`
        : scopeInfo?.label ?? (selectedScope === "paper" ? "全文" : selectedScope);
    const paraCount = scopeInfo?.paragraph_count ?? 1;
    const charCount = scopeInfo?.char_count ?? q.length;
    const anchorSnapshot = selectedScope === "selection" ? effectiveAnchor : null;
    const chapterIdSnapshot = selectedScope === "chapter" ? qaChapter?.id ?? null : null;

    const dispatchAsk = async () => {
      try {
        const { job_id } = await askQuestionApi(currentPaper.id, {
          question: q,
          scope_type: selectedScope,
          anchor: anchorSnapshot,
          chapter_id: chapterIdSnapshot,
          answer_language: answerLanguage,
        });
        // §9.9: On HTTP 202 accepted, clear input and move question into tracked job card!
        setAskDraft("");
        registerTrackedJob(job_id, "ask", {
          question: q,
          scopeType: selectedScope,
          scopeLabel,
          anchor: anchorSnapshot,
          language: answerLanguage,
        });
      } catch (err) {
        setInlineNavError(err instanceof Error ? err.message : "提交提问失败，请重试。");
      }
    };

    await withCloudConsent(scopeLabel, paraCount, charCount, dispatchAsk, dispatchAsk);
  };

  const handleExplainAnchor = async (anchor: AnchorObject) => {
    if (!currentPaper) return;
    const scopeLabel = `选中文本 · 第 ${anchor.page} 页`;
    const dispatchExplain = async () => {
      try {
        const { job_id } = await explainSelectionApi(currentPaper.id, {
          anchor,
          level: explainLevel,
          answer_language: answerLanguage,
        });
        registerTrackedJob(job_id, "explain", {
          question: "解释所选文本",
          scopeType: "selection",
          scopeLabel,
          anchor,
          level: explainLevel,
          language: answerLanguage,
        });
      } catch (err) {
        setInlineNavError(err instanceof Error ? err.message : "提交解释失败，请重试。");
      }
    };
    await withCloudConsent(
      scopeLabel,
      anchor.paragraph_ids.length || 1,
      anchor.quote.length,
      dispatchExplain,
      dispatchExplain
    );
  };

  const handleQuickTranslateSelection = useCallback(
    async (
      anchor: AnchorObject,
      engine: TranslateEngine
    ): Promise<InlineTranslationResult> => {
      if (!currentPaper) {
        throw new Error("当前未打开论文");
      }

      // 1) When using the default translation system in live mode, try browser native Translator API first
      if (engine === "default" && providerSettings?.name !== "mock") {
        const nativeZh = await tryBrowserNativeTranslate(anchor.quote);
        if (nativeZh) {
          announce("选区翻译已完成");
          return {
            text: nativeZh,
            demo: false,
            provider: "browser_native",
            engine: "default",
          };
        }
      }

      // 2) Run backend selection translation and return result directly inside the dropdown (never enters AI Q&A panel!)
      const { job_id } = await translateSelectionApi(currentPaper.id, anchor, engine);
      for (let attempt = 0; attempt < 150; attempt++) {
        const job = await getJob(job_id);
        if (job.status === "succeeded" && job.result) {
          const res = job.result;
          announce("选区翻译已完成");
          return {
            text: String(res.text ?? ""),
            demo: Boolean(res.demo),
            provider: String(res.provider ?? (engine === "default" ? "default_mt" : "ai")),
            engine: res.engine === "ai" ? "ai" : "default",
          };
        }
        if (job.status === "failed") {
          throw new Error(job.error?.message ?? "翻译失败，请重试。");
        }
        if (job.status === "cancelled" || job.status === "superseded") {
          throw new Error("翻译任务已取消。");
        }
        await new Promise((r) => window.setTimeout(r, 180));
      }
      throw new Error("翻译超时，请重试。");
    },
    [currentPaper, providerSettings?.name, announce]
  );

  const handleReturnToOriginalPosition = useCallback(() => {
    if (!returnPosition || !readerRef.current) return;
    const target = returnPosition;
    setActiveHighlight(null);
    clearReturnPosition();
    setPageInput(String(target.page));
    readerRef.current.jumpToPosition(
      target.page,
      target.scrollRatio,
      target.scaleMode === "numeric" ? target.scale : undefined,
      target.scaleMode
    );
    if (target.triggerElement && document.contains(target.triggerElement)) {
      window.setTimeout(() => {
        target.triggerElement?.focus();
      }, 30);
    }
  }, [returnPosition, clearReturnPosition, setActiveHighlight]);

  const executeSearch = useCallback(
    async (qOverride?: string) => {
      if (!currentPaper) return;
      const q = (qOverride ?? searchQuery).trim();
      setLeftTab("search");
      if (!q) {
        setSearchResult([], 0);
        return;
      }
      setSearchLoading(true);
      setSearchError(null);
      try {
        const res = await searchPaperApi(currentPaper.id, q);
        setBackendOffline(false);
        setSearchResult(res.hits, res.total);
      } catch (err) {
        if (err instanceof TypeError) {
          setBackendOffline(true);
        }
        setSearchError("搜索请求失败，请检查本地服务连接后重试。");
      }
    },
    [
      currentPaper,
      searchQuery,
      setLeftTab,
      setSearchResult,
      setSearchLoading,
      setSearchError,
      setBackendOffline,
    ]
  );

  const handlePageJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPaper || !readerRef.current) return;
    const trimmed = pageInput.trim();
    if (!/^\d+$/.test(trimmed)) {
      setInlineNavError(`页码须在 1–${currentPaper.page_count} 之间`);
      return;
    }
    const num = Number.parseInt(trimmed, 10);
    if (num < 1 || num > currentPaper.page_count) {
      setInlineNavError(`页码须在 1–${currentPaper.page_count} 之间`);
      return;
    }
    setInlineNavError(null);
    recordReturnPositionIfEmpty(pageInputRef.current);
    setPageInput(String(num));
    pageInputRef.current?.blur();
    readerRef.current.jumpToPosition(num, 0);
  };

  const handleSelectChapter = (ch: ChapterItem, triggerEl: HTMLElement) => {
    runWithDraftGuard(() => {
      if (!currentPaper || !readerRef.current) return;
      if (ch.page_start < 1 || ch.page_start > currentPaper.page_count) {
        setInlineNavError("无法定位该章节");
        return;
      }
      setInlineNavError(null);
      recordReturnPositionIfEmpty(triggerEl);

      // Locate exact heading/opening paragraph for this chapter to scroll accurately & highlight its region
      const normTitle = ch.title.replace(/\s+/g, " ").trim().toLowerCase();
      const chParasOnStart = paragraphs.filter(
        (p) => p.chapter_id === ch.id && p.page === ch.page_start
      );
      const targetPara =
        chParasOnStart.find(
          (p) =>
            p.kind === "heading" &&
            normTitle.length >= 2 &&
            p.text.replace(/\s+/g, " ").toLowerCase().includes(normTitle.slice(0, 24))
        ) ??
        chParasOnStart.find((p) => p.kind === "heading") ??
        paragraphs.find(
          (p) =>
            p.page === ch.page_start &&
            normTitle.length >= 2 &&
            p.text.replace(/\s+/g, " ").toLowerCase().includes(normTitle.slice(0, 24))
        ) ??
        chParasOnStart[0] ??
        paragraphs.find((p) => p.chapter_id === ch.id);

      // Selecting a chapter in TOC binds it as the active chapter scope and shows the dashed scope frame on PDF
      setSelectedTocChapterId(ch.id);
      setTocFramedChapterId(ch.id);
      setPinnedSelection(null);

      let ratio = 0;
      const pageH = readerRef.current.getPageHeight() || 842;
      if (targetPara && targetPara.bboxes.length > 0) {
        const startPageBbs = targetPara.bboxes.filter(
          (b) => (b.length >= 5 ? Math.round(b[4]) : targetPara.page) === ch.page_start
        );
        const bbs = startPageBbs.length > 0 ? startPageBbs : targetPara.bboxes;
        const minY = Math.min(...bbs.map((b) => b[1]));
        ratio = Math.max(0, Math.min(0.88, (minY - 56) / pageH));
        setActiveHighlight({
          page: ch.page_start,
          paragraphId: targetPara.id,
          chapterId: ch.id,
          bboxes: [],
          quote: targetPara.text,
          kind: "toc",
        });
      } else {
        setActiveHighlight({
          page: ch.page_start,
          chapterId: ch.id,
          bboxes: [],
          kind: "toc",
        });
      }

      setPageInput(String(ch.page_start));
      readerRef.current.jumpToPosition(ch.page_start, ratio);
      if (breakpoint === "narrow") {
        setLeftCollapsed(true);
      }
    });
  };

  const handleSelectSearchHit = (hit: SearchHit, triggerEl: HTMLElement) => {
    runWithDraftGuard(() => {
      if (!currentPaper || !readerRef.current) return;
      setInlineNavError(null);
      setTocFramedChapterId(null);
      recordReturnPositionIfEmpty(triggerEl);
      const minY = hit.bboxes.length ? Math.min(...hit.bboxes.map((b) => b[1])) : 0;
      const ratio = Math.max(0, Math.min(0.88, (minY - 60) / 842));

      // Extract exact matched terms from snippet highlight intervals + query tokens for pinpoint word highlight
      const snippetTerms = hit.highlights
        .map(([s, e]) => hit.snippet.slice(s, e).trim())
        .filter((t) => t.length >= 2);
      const queryTerms = searchQuery
        .split(/[\s()*:^~+|&<>\\/,;!?[\]{}"]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2);
      const matchTerms = Array.from(new Set([...snippetTerms, ...queryTerms]));

      setActiveHighlight({
        page: hit.page,
        paragraphId: hit.paragraph_id,
        bboxes: hit.bboxes,
        quote: hit.snippet.replace(/^…|…$/g, ""),
        kind: "search",
        matchTerms,
      });
      setPageInput(String(hit.page));
      readerRef.current.jumpToPosition(hit.page, ratio);
      if (breakpoint === "narrow") {
        setLeftCollapsed(true);
      }
    });
  };

  const handleLocateNote = (note: NoteItem, triggerEl: HTMLElement) => {
    if (!currentPaper || !readerRef.current) return;
    if (!note.anchor_valid) {
      setInlineNavError("锚点失效，无法定位该笔记对应的原文");
      return;
    }
    setInlineNavError(null);
    setTocFramedChapterId(null);
    recordReturnPositionIfEmpty(triggerEl);
    const bboxes = note.relocated_bboxes ?? [];
    const minY = bboxes.length ? Math.min(...bboxes.map((b) => b[1])) : 0;
    const ratio = Math.max(0, Math.min(0.88, (minY - 60) / 842));
    setActiveHighlight({
      page: note.page,
      paragraphId: note.paragraph_id ?? undefined,
      bboxes,
      quote: note.quote,
    });
    setPageInput(String(note.page));
    readerRef.current.jumpToPosition(note.page, ratio);
    if (breakpoint === "narrow") {
      setLeftCollapsed(true);
    }
  };

  const handleJumpToEvidence = (ev: EvidenceItem, triggerEl: HTMLElement) => {
    runWithDraftGuard(() => {
      if (!currentPaper || !readerRef.current) return;
      setInlineNavError(null);
      setTocFramedChapterId(null);
      recordReturnPositionIfEmpty(triggerEl);
      const bboxes = ev.bboxes ?? [];
      const pageH = readerRef.current.getPageHeight() || 842;
      const minY = bboxes.length ? Math.min(...bboxes.map((b) => b[1])) : 0;
      const ratio = Math.max(0, Math.min(0.88, (minY - 120) / pageH));
      setActiveHighlight({
        page: ev.page,
        paragraphId: ev.paragraph_id,
        bboxes,
        quote: ev.quote,
        kind: "evidence",
      });
      setPageInput(String(ev.page));
      readerRef.current.jumpToPosition(ev.page, ratio);
      if (breakpoint === "narrow") {
        setRightCollapsed(true);
      }
    });
  };

  const handleSaveAnswerAsNote = async (ans: AnswerItem) => {
    if (!currentPaper) return;
    // Build anchor from first verified evidence, or fallback to first paragraph in scope
    const firstEv = ans.evidence[0];
    let anchor: AnchorObject;
    if (firstEv) {
      anchor = {
        paragraph_id: firstEv.paragraph_id,
        paragraph_ids: [firstEv.paragraph_id],
        page: firstEv.page,
        char_start: firstEv.start_offset,
        char_end: firstEv.end_offset,
        text_hash: "",
        prefix: "",
        suffix: "",
        quote: firstEv.quote,
      };
    } else {
      const fallbackPara =
        paragraphs.find((p) => ans.scope_paragraph_ids.includes(p.id)) ?? paragraphs[0];
      if (!fallbackPara) return;
      anchor = {
        paragraph_id: fallbackPara.id,
        paragraph_ids: [fallbackPara.id],
        page: fallbackPara.page,
        char_start: 0,
        char_end: Math.min(120, fallbackPara.text.length),
        text_hash: "",
        prefix: "",
        suffix: "",
        quote: fallbackPara.text.slice(0, 120),
      };
    }
    try {
      const created = await createNoteApi(currentPaper.id, {
        anchor,
        assist_ref: ans.id,
        annotation: "",
      });
      const updatedList = await listNotesApi(currentPaper.id);
      setNotes(updatedList);
      setLeftCollapsed(false);
      setLeftTab("notes");
      announce("已将回答保存为笔记");
      window.setTimeout(() => {
        notesControllerRef.current?.expandAndFocusNote(created.id);
      }, 40);
    } catch {
      setInlineNavError("保存回答为笔记失败，请重试。");
    }
  };

  // Global keyboard shortcuts (§9.5, R29, T-74)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      const inEditable = Boolean(
        tgt && (["INPUT", "TEXTAREA", "SELECT"].includes(tgt.tagName) || tgt.isContentEditable)
      );

      if (
        e.key === "/" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        singleKeyEnabled &&
        !inEditable
      ) {
        if (searchInputRef.current) {
          e.preventDefault();
          searchInputRef.current.focus();
          searchInputRef.current.select();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "g" || e.key === "G")) {
        if (pageInputRef.current) {
          e.preventDefault();
          pageInputRef.current.focus();
          pageInputRef.current.select();
        }
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.code === "BracketLeft" || e.key === "[") {
          e.preventDefault();
          toggleLeftCollapsed();
          return;
        }
        if (e.code === "BracketRight" || e.key === "]") {
          e.preventDefault();
          toggleRightCollapsed();
          return;
        }
        if (e.code === "Digit1" || e.key === "1") {
          e.preventDefault();
          runWithDraftGuard(() => setLeftTab("toc"));
          return;
        }
        if (e.code === "Digit2" || e.key === "2") {
          e.preventDefault();
          runWithDraftGuard(() => setLeftTab("search"));
          return;
        }
        if (e.code === "Digit3" || e.key === "3") {
          e.preventDefault();
          setLeftTab("notes");
          return;
        }
        if (e.code === "KeyQ" || e.key === "q" || e.key === "Q") {
          e.preventDefault();
          setRightCollapsed(false);
          window.setTimeout(() => askInputRef.current?.focus(), 20);
          return;
        }
        if (e.code === "Equal" || e.key === "=" || e.key === "+") {
          e.preventDefault();
          if (readerRef.current) {
            const cur = readerRef.current.getEffectiveScale();
            readerRef.current.applyZoom(Math.min(3.0, Number((cur + 0.25).toFixed(2))));
          }
          return;
        }
        if (e.code === "Minus" || e.key === "-") {
          e.preventDefault();
          if (readerRef.current) {
            const cur = readerRef.current.getEffectiveScale();
            readerRef.current.applyZoom(Math.max(0.5, Number((cur - 0.25).toFixed(2))));
          }
          return;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          handleReturnToOriginalPosition();
          return;
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    singleKeyEnabled,
    toggleLeftCollapsed,
    toggleRightCollapsed,
    setLeftTab,
    setRightCollapsed,
    runWithDraftGuard,
    handleReturnToOriginalPosition,
  ]);

  const handleImported = async (info: {
    paperId: string;
    alreadyImported: boolean;
    fileRestored: boolean;
  }) => {
    setShowImportModal(false);
    if (info.fileRestored) {
      announce("原始 PDF 文件已恢复，可继续阅读。");
    } else if (info.alreadyImported) {
      announce("该论文已导入，已切换至该论文。");
    } else {
      announce("论文导入完成。");
    }
    await loadPaperData(info.fileRestored);
  };

  const handleToolbarAction = async (action: "explain" | "ask") => {
    if (!selection?.anchor || !currentPaper) return;
    const anchor = selection.anchor;
    const matchedParas = paragraphs.filter((p) => anchor.paragraph_ids.includes(p.id));
    const bboxes = matchedParas.flatMap((p) => p.bboxes);
    setPinnedSelection({ anchor, bboxes });
    setActiveAnchorForAsk(anchor);
    setSelection(null);

    if (action === "ask") {
      setSelectedScope("selection");
      setRightCollapsed(false);
      window.setTimeout(() => askInputRef.current?.focus(), 20);
    } else if (action === "explain") {
      setRightCollapsed(false);
      await handleExplainAnchor(anchor);
    }
  };

  const runningCount = trackedJobs.filter(
    (t) => t.job.status === "queued" || t.job.status === "running"
  ).length;
  const collapsedBadgeText =
    runningCount > 0
      ? `${runningCount} 进行中`
      : assistantUnseen === "failed"
        ? "失败"
        : assistantUnseen === "new"
          ? "新回答"
          : null;

  const allScopesUnavailable = Boolean(
    scopes && !scopes.selection.available && !scopes.chapter.available && !scopes.paper.available
  );
  const providerNotReady = Boolean(scopes && !scopes.provider.ready);
  const needsConsentLabel = Boolean(providerSettings?.is_cloud && !providerSettings.consent);
  const zoomSelectValue = scaleMode === "fit" ? "fit" : String(Math.round(scale * 100));

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", width: "100vw", overflow: "hidden" }}>
      <a href="#pb-reader-scroll" className="pb-skip-link">
        跳到阅读区
      </a>

      <div aria-live="polite" data-testid="pb-live-region" className="pb-sr-only">
        {liveAnnouncement}
      </div>

      {backendOffline && (
        <div
          role="status"
          data-testid="pb-offline-banner"
          style={{
            background: "var(--pb-warn-bg)",
            color: "var(--pb-warn)",
            borderBottom: "1px solid var(--pb-warn)",
            padding: "6px 14px",
            fontSize: "0.84rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexShrink: 0,
          }}
        >
          <span>与本地服务失去连接，正在重试</span>
          <button
            type="button"
            onClick={async () => {
              try {
                const r = await fetch("/api/health");
                if (r.ok) setBackendOffline(false);
              } catch {
                // remain offline
              }
            }}
            style={{
              minHeight: "26px",
              padding: "2px 10px",
              borderRadius: "4px",
              border: "1px solid var(--pb-warn)",
              background: "var(--pb-surface)",
              color: "var(--pb-warn)",
              cursor: "pointer",
            }}
          >
            立即重试
          </button>
        </div>
      )}

      {/* Topbar */}
      <header
        style={{
          minHeight: "var(--pb-topbar-h)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "5px 6px",
          padding: "5px 10px",
          borderBottom: "1px solid var(--pb-border-light)",
          background: "var(--pb-surface)",
          flexShrink: 0,
          zIndex: 80,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0, flexWrap: "wrap" }}>
          {currentPaper && (
            <button
              type="button"
              data-testid="pb-toggle-left-btn"
              aria-expanded={!leftCollapsed}
              aria-label={leftCollapsed ? "展开目录栏" : "折叠目录栏"}
              onClick={toggleLeftCollapsed}
              style={{
                minHeight: "30px",
                minWidth: "30px",
                padding: "4px 8px",
                borderRadius: "6px",
                border: !leftCollapsed
                  ? "1px solid var(--pb-accent)"
                  : "1px solid var(--pb-border-light)",
                background: !leftCollapsed ? "var(--pb-ai-bg)" : "var(--pb-surface)",
                color: !leftCollapsed ? "var(--pb-accent)" : "var(--pb-text)",
                fontWeight: !leftCollapsed ? 600 : 500,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              ☰ 目录
            </button>
          )}

          <strong style={{ fontSize: "0.98rem" }}>PaperBridge</strong>

          {currentPaper && (
            <div style={{ position: "relative", minWidth: 0 }}>
              <button
                type="button"
                data-testid="pb-current-paper-title"
                aria-expanded={showPapersMenu}
                aria-label={`当前论文：${currentPaper.title}，点击切换论文列表`}
                onClick={() => setShowPapersMenu((v) => !v)}
                style={{
                  maxWidth: breakpoint === "narrow" ? "120px" : "136px",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  minHeight: "30px",
                  padding: "4px 8px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface-subtle)",
                  color: "var(--pb-text)",
                  cursor: "pointer",
                  fontWeight: 500,
                }}
              >
                {currentPaper.title} ▾
              </button>
              {showPapersMenu && (
                <div
                  role="menu"
                  aria-label="已导入论文列表"
                  style={{
                    position: "absolute",
                    top: "34px",
                    left: 0,
                    zIndex: 200,
                    minWidth: "260px",
                    background: "var(--pb-surface)",
                    border: "1px solid var(--pb-border)",
                    borderRadius: "8px",
                    boxShadow: "0 6px 18px rgba(0,0,0,0.16)",
                    padding: "6px",
                  }}
                >
                  {papersList.map((p) => (
                    <div
                      key={p.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                        padding: "4px",
                      }}
                    >
                      <button
                        type="button"
                        onClick={async () => {
                          setShowPapersMenu(false);
                          await openPaperApi(p.id);
                          await loadPaperData();
                        }}
                        style={{
                          flex: 1,
                          textAlign: "left",
                          border: "none",
                          background: p.is_current ? "var(--pb-ai-bg)" : "transparent",
                          color: "var(--pb-text)",
                          padding: "4px 6px",
                          borderRadius: "4px",
                          cursor: "pointer",
                        }}
                      >
                        {p.title}（{p.page_count}p）
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {currentPaper && (
            <button
              type="button"
              data-testid="pb-topbar-import-btn"
              onClick={() => runWithDraftGuard(() => setShowImportModal(true))}
              style={{
                minHeight: "32px",
                padding: "4px 12px",
                borderRadius: "7px",
                border: "1px solid var(--pb-accent)",
                background: "var(--pb-ai-bg)",
                color: "var(--pb-accent)",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              导入
            </button>
          )}
        </div>

        {currentPaper && (
          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            <form onSubmit={handlePageJumpSubmit} className="pb-control-group" style={{ padding: "2px 8px 2px 3px", gap: "5px" }}>
              <label htmlFor="pb-page-input" className="pb-sr-only">
                页码跳转
              </label>
              <input
                id="pb-page-input"
                ref={pageInputRef}
                data-testid="pb-page-input"
                type="text"
                inputMode="numeric"
                aria-label="当前页码"
                value={pageInput}
                onChange={(e) => {
                  setPageInput(e.target.value);
                  if (inlineNavError) setInlineNavError(null);
                }}
                style={{
                  width: "44px",
                  minHeight: "28px",
                  padding: "2px 4px",
                  textAlign: "center",
                  borderRadius: "6px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontWeight: 600,
                }}
              />
              <span data-testid="pb-page-total" style={{ fontSize: "0.8rem", color: "var(--pb-text-muted)", fontWeight: 500 }}>
                / {currentPaper.page_count} 页
              </span>
            </form>

            <div className="pb-control-group">
              <button
                type="button"
                aria-label="缩小页面"
                data-testid="pb-zoom-out"
                onClick={() => {
                  if (!readerRef.current) return;
                  const cur = readerRef.current.getEffectiveScale();
                  readerRef.current.applyZoom(Math.max(0.5, Number((cur - 0.25).toFixed(2))));
                }}
                style={{
                  minHeight: "28px",
                  minWidth: "28px",
                  borderRadius: "6px",
                  border: "none",
                  background: "transparent",
                  color: "var(--pb-text)",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                −
              </button>
              <label htmlFor="pb-zoom-select" className="pb-sr-only">
                缩放比例
              </label>
              <select
                id="pb-zoom-select"
                data-testid="pb-zoom-select"
                aria-label="缩放比例"
                value={zoomSelectValue}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "fit") readerRef.current?.applyZoom("fit");
                  else readerRef.current?.applyZoom(Number(val) / 100);
                }}
                style={{
                  minHeight: "28px",
                  padding: "2px 6px",
                  borderRadius: "6px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontSize: "0.8rem",
                }}
              >
                <option value="50">50%</option>
                <option value="75">75%</option>
                <option value="100">100%</option>
                <option value="125">125%</option>
                <option value="150">150%</option>
                <option value="200">200%</option>
                <option value="300">300%</option>
                <option value="fit">适应宽度</option>
                {!["50", "75", "100", "125", "150", "200", "300", "fit"].includes(zoomSelectValue) && (
                  <option value={zoomSelectValue}>{zoomSelectValue}%</option>
                )}
              </select>
              <button
                type="button"
                aria-label="放大页面"
                data-testid="pb-zoom-in"
                onClick={() => {
                  if (!readerRef.current) return;
                  const cur = readerRef.current.getEffectiveScale();
                  readerRef.current.applyZoom(Math.min(3.0, Number((cur + 0.25).toFixed(2))));
                }}
                style={{
                  minHeight: "28px",
                  minWidth: "28px",
                  borderRadius: "6px",
                  border: "none",
                  background: "transparent",
                  color: "var(--pb-text)",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                +
              </button>
            </div>

            <div
              role="group"
              aria-label="双击选区粒度"
              data-testid="pb-topbar-selection-unit"
              className="pb-control-group"
              style={{ padding: "2px 4px", gap: "2px" }}
            >
              <span
                style={{
                  fontSize: "0.74rem",
                  color: "var(--pb-text-muted)",
                  padding: "0 4px",
                  whiteSpace: "nowrap",
                }}
              >
                选区
              </span>
              {(
                [
                  { key: "word", label: "词" },
                  { key: "sentence", label: "句" },
                  { key: "paragraph", label: "段" },
                ] as { key: SelectionUnit; label: string }[]
              ).map((u) => {
                const active = (selection?.unit ?? doubleClickUnit) === u.key;
                return (
                  <button
                    key={u.key}
                    type="button"
                    data-testid={`pb-unit-${u.key}`}
                    aria-pressed={active}
                    title={`双击默认选中${u.label}；选中后点击可切换为${u.label}`}
                    onClick={() => {
                      setDoubleClickUnit(u.key);
                      if (!currentPaper || !selection?.unitCandidates) return;
                      const nextText = selection.unitCandidates[u.key];
                      if (!nextText) return;
                      const pageNum = selection.page;
                      const rect = selection.rect;
                      const candidates = selection.unitCandidates;
                      const tl = document.querySelector<HTMLElement>(
                        `[data-testid="pb-pdf-page-${pageNum}"] .textLayer`
                      );
                      if (tl) {
                        snapDomSelectionToQuote(
                          tl,
                          nextText,
                          rect
                            ? {
                                clientPoint: {
                                  x: rect.left,
                                  y: (rect.top + rect.bottom) / 2,
                                },
                              }
                            : undefined
                        );
                      }
                      setSelection({
                        ...selection,
                        text: nextText,
                        unit: u.key,
                        resolving: true,
                        error: null,
                      });
                      void resolveAnchorApi(currentPaper.id, {
                        page: pageNum,
                        text: nextText,
                        prefix: "",
                        suffix: "",
                      })
                        .then((anchor) => {
                          setSelection({
                            text: nextText,
                            page: anchor.page,
                            rect,
                            resolving: false,
                            anchor,
                            error: null,
                            unit: u.key,
                            unitCandidates: candidates,
                          });
                        })
                        .catch(() => {
                          setSelection({
                            text: nextText,
                            page: pageNum,
                            rect,
                            resolving: false,
                            anchor: null,
                            error: "无法定位所选文本，请重新选择",
                            unit: u.key,
                            unitCandidates: candidates,
                          });
                        });
                    }}
                    style={{
                      minHeight: "26px",
                      minWidth: "28px",
                      padding: "1px 7px",
                      borderRadius: "6px",
                      border: active ? "1px solid var(--pb-accent)" : "1px solid transparent",
                      background: active ? "var(--pb-surface)" : "transparent",
                      color: active ? "var(--pb-accent)" : "var(--pb-text)",
                      fontWeight: active ? 600 : 400,
                      fontSize: "0.78rem",
                      boxShadow: active ? "var(--pb-shadow-sm)" : "none",
                      cursor: "pointer",
                    }}
                  >
                    {u.label}
                  </button>
                );
              })}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void executeSearch();
              }}
              className="pb-control-group"
              style={{ gap: "4px", padding: "2px 3px" }}
            >
              <label htmlFor="pb-search-input" className="pb-sr-only">
                搜索论文全文
              </label>
              <input
                id="pb-search-input"
                ref={searchInputRef}
                data-testid="pb-search-input"
                type="search"
                aria-label="搜索论文全文"
                placeholder="搜索全文 (/)"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: breakpoint === "narrow" ? "96px" : "100px",
                  minHeight: "28px",
                  padding: "2px 8px",
                  borderRadius: "6px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontSize: "0.82rem",
                }}
              />
              <button
                type="button"
                data-testid="pb-search-submit"
                onClick={() => void executeSearch()}
                style={{
                  minHeight: "28px",
                  padding: "2px 10px",
                  borderRadius: "6px",
                  border: "none",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontWeight: 500,
                  fontSize: "0.82rem",
                  cursor: "pointer",
                  boxShadow: "var(--pb-shadow-sm)",
                }}
              >
                搜索
              </button>
            </form>

            {returnPosition && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: "2px" }}>
                <button
                  type="button"
                  data-testid="pb-return-pos-btn"
                  onClick={handleReturnToOriginalPosition}
                  style={{
                    minHeight: "30px",
                    padding: "4px 10px",
                    borderRadius: "5px",
                    border: "1px solid var(--pb-accent)",
                    background: "var(--pb-ai-bg)",
                    color: "var(--pb-accent)",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  ↩ 返回原位置
                </button>
                <button
                  type="button"
                  aria-label="关闭返回原位置提示"
                  onClick={clearReturnPosition}
                  style={{
                    minHeight: "30px",
                    minWidth: "28px",
                    borderRadius: "5px",
                    border: "1px solid transparent",
                    background: "transparent",
                    color: "var(--pb-text-muted)",
                    cursor: "pointer",
                  }}
                >
                  ×
                </button>
              </div>
            )}
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          {providerSettings && breakpoint === "wide" && (
            <span
              data-testid="pb-topbar-model-badge"
              style={{
                fontSize: "0.74rem",
                padding: "3px 8px",
                borderRadius: "999px",
                border: "1px solid var(--pb-border-subtle)",
                background: providerSettings.configured
                  ? providerSettings.is_cloud
                    ? "var(--pb-success-bg)"
                    : "var(--pb-surface-subtle)"
                  : "var(--pb-warn-bg)",
                color: providerSettings.configured
                  ? providerSettings.is_cloud
                    ? "var(--pb-success)"
                    : "var(--pb-text-muted)"
                  : "var(--pb-warn)",
                fontWeight: 600,
                whiteSpace: "nowrap",
                maxWidth: "96px",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {!providerSettings.configured
                ? "未配置模型"
                : providerSettings.is_cloud
                  ? `● ${providerSettings.model ?? providerSettings.name}`
                  : "演示模式"}
            </span>
          )}
          <button
            type="button"
            data-testid="pb-settings-btn"
            aria-expanded={showSettingsModal}
            onClick={() => setShowSettingsModal(true)}
            style={{
              minHeight: "30px",
              padding: "4px 10px",
              borderRadius: "6px",
              border: showSettingsModal
                ? "1px solid var(--pb-accent)"
                : "1px solid var(--pb-border-light)",
              background: showSettingsModal ? "var(--pb-ai-bg)" : "var(--pb-surface)",
              color: showSettingsModal ? "var(--pb-accent)" : "var(--pb-text)",
              fontWeight: showSettingsModal ? 600 : 500,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            设置
          </button>

          {currentPaper && (
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                borderRadius: "6px",
                border: showTranslatedPdf
                  ? "1px solid var(--pb-accent)"
                  : "1px solid var(--pb-border-light)",
                background: showTranslatedPdf ? "var(--pb-ai-bg)" : "var(--pb-surface)",
                overflow: "hidden",
              }}
            >
              <button
                type="button"
                data-testid="pb-toggle-translated-pdf-btn"
                aria-expanded={showTranslatedPdf}
                aria-label={showTranslatedPdf ? "关闭对照译文 PDF" : "打开对照译文 PDF"}
                onClick={() => {
                  setShowTranslatedPdf((prev) => {
                    const next = !prev;
                    if (next && breakpoint !== "narrow") {
                      setRightCollapsed(true);
                    }
                    if (!next) {
                      setShowTranslateMenu(false);
                    }
                    return next;
                  });
                }}
                style={{
                  minHeight: "28px",
                  padding: "3px 8px",
                  border: "none",
                  background: "transparent",
                  color: showTranslatedPdf ? "var(--pb-accent)" : "var(--pb-text)",
                  fontWeight: showTranslatedPdf ? 600 : 500,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                译文 PDF
              </button>
              <button
                type="button"
                data-testid="pb-translated-pdf-menu-btn"
                aria-expanded={showTranslatedPdf && showTranslateMenu}
                aria-label="译文 PDF 操作下拉菜单"
                title="翻译章节、翻译全文、下载 PDF、术语表"
                onClick={() => {
                  if (!showTranslatedPdf) {
                    setShowTranslatedPdf(true);
                    if (breakpoint !== "narrow") {
                      setRightCollapsed(true);
                    }
                    setShowTranslateMenu(true);
                  } else {
                    setShowTranslateMenu((v) => !v);
                  }
                }}
                style={{
                  minHeight: "28px",
                  minWidth: "24px",
                  padding: "3px 6px",
                  border: "none",
                  borderLeft: showTranslatedPdf
                    ? "1px solid var(--pb-accent)"
                    : "1px solid var(--pb-border-light)",
                  background:
                    showTranslatedPdf && showTranslateMenu ? "var(--pb-accent)" : "transparent",
                  color:
                    showTranslatedPdf && showTranslateMenu
                      ? "var(--pb-accent-contrast)"
                      : showTranslatedPdf
                        ? "var(--pb-accent)"
                        : "var(--pb-text-muted)",
                  cursor: "pointer",
                  fontSize: "0.74rem",
                }}
              >
                ▾
              </button>
            </div>
          )}

          {currentPaper && (
            <button
              type="button"
              data-testid="pb-toggle-right-btn"
              aria-expanded={!rightCollapsed}
              aria-label={
                rightCollapsed
                  ? collapsedBadgeText
                    ? `展开 AI 助手（${collapsedBadgeText}）`
                    : "展开 AI 助手"
                  : "折叠 AI 助手"
              }
              onClick={toggleRightCollapsed}
              style={{
                minHeight: "30px",
                padding: "4px 10px",
                borderRadius: "6px",
                border: !rightCollapsed
                  ? "1px solid var(--pb-accent)"
                  : "1px solid var(--pb-border-light)",
                background: !rightCollapsed ? "var(--pb-ai-bg)" : "var(--pb-surface)",
                color: !rightCollapsed ? "var(--pb-accent)" : "var(--pb-text)",
                fontWeight: !rightCollapsed ? 600 : 500,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                whiteSpace: "nowrap",
              }}
            >
              <span>AI 助手</span>
              {rightCollapsed && collapsedBadgeText && (
                <span
                  data-testid="pb-assistant-badge"
                  style={{
                    fontSize: "0.72rem",
                    padding: "1px 6px",
                    borderRadius: "10px",
                    background:
                      assistantUnseen === "failed" ? "var(--pb-danger)" : "var(--pb-accent)",
                    color: "#ffffff",
                    fontWeight: 600,
                  }}
                >
                  {collapsedBadgeText}
                </span>
              )}
            </button>
          )}
        </div>
      </header>

      {selection && currentPaper && (
        <SelectionToolbar
          selection={selection}
          translateEngine={translateEngine}
          onChangeTranslateEngine={handleChangeTranslateEngine}
          onAction={(act) => void handleToolbarAction(act)}
          onTranslateInline={handleQuickTranslateSelection}
          onCreateMark={async (annotation, inlineTr) => {
            if (!selection.anchor) return;
            const anchor = selection.anchor;
            try {
              const created = await createNoteApi(currentPaper.id, {
                anchor,
                annotation,
                ...(inlineTr
                  ? {
                      assist_text: inlineTr.text,
                      assist_kind: "translation" as const,
                      assist_meta: {
                        scope_type: "selection",
                        scope_label: `选中文本 · 第 ${anchor.page} 页`,
                        language: "zh",
                        provider: inlineTr.provider,
                        demo: inlineTr.demo,
                      },
                    }
                  : {}),
              });
              const updatedList = await listNotesApi(currentPaper.id);
              setNotes(updatedList);
              setSelection(null);
              setPinnedSelection(null);
              window.getSelection()?.removeAllRanges();
              announce("已标记并保存到笔记，点击高亮可查看");
              // If user already had the left Notes tab open, smoothly focus the newly created mark there too
              if (!useAppStore.getState().leftCollapsed && useAppStore.getState().leftTab === "notes") {
                window.setTimeout(() => {
                  notesControllerRef.current?.expandAndFocusNote(created.id);
                }, 40);
              }
            } catch {
              setInlineNavError("创建标记失败，请重试。");
            }
          }}
          onClose={() => setSelection(null)}
        />
      )}

      {inlineNavError && (
        <div
          role="alert"
          data-testid="pb-inline-nav-error"
          style={{
            background: "var(--pb-danger-bg)",
            color: "var(--pb-danger)",
            borderBottom: "1px solid var(--pb-danger)",
            padding: "6px 14px",
            fontSize: "0.84rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexShrink: 0,
          }}
        >
          <span>{inlineNavError}</span>
          <button
            type="button"
            aria-label="关闭错误提示"
            onClick={() => setInlineNavError(null)}
            style={{
              minHeight: "26px",
              minWidth: "26px",
              border: "none",
              background: "transparent",
              color: "var(--pb-danger)",
              cursor: "pointer",
            }}
          >
            ×
          </button>
        </div>
      )}

      {/* Workspace Body */}
      {!currentPaper ? (
        <main id="pb-reader-scroll" tabIndex={-1} style={{ flex: 1, overflowY: "auto", padding: "40px 16px" }}>
          <div style={{ maxWidth: "640px", margin: "0 auto" }}>
            <ImportDialog inline onImported={handleImported} />
          </div>
        </main>
      ) : (
        <div
          data-testid="pb-workspace-body"
          data-breakpoint={breakpoint}
          style={{
            flex: 1,
            display: "flex",
            position: "relative",
            overflow: "hidden",
            minHeight: 0,
          }}
        >
          {/* Left Column / Drawer */}
          <div
            data-testid="pb-left-column"
            style={
              breakpoint === "narrow"
                ? {
                    display: leftCollapsed ? "none" : "flex",
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    left: 0,
                    width: "min(280px, 92vw)",
                    zIndex: 60,
                    boxShadow: "4px 0 18px rgba(0,0,0,0.22)",
                  }
                : {
                    display: leftCollapsed ? "none" : "flex",
                    width: "260px",
                    flexShrink: 0,
                    height: "100%",
                  }
            }
          >
            <Sidebar
              chapters={chapters}
              activeChapterId={activeChapter?.id ?? null}
              pageCount={currentPaper.page_count}
              onSelectChapter={handleSelectChapter}
              onSelectSearchHit={handleSelectSearchHit}
              onRetrySearch={() => void executeSearch()}
              onSwitchTab={(tab: LeftTab) => {
                if (tab === useAppStore.getState().leftTab) {
                  setLeftCollapsed(false);
                  return;
                }
                runWithDraftGuard(() => setLeftTab(tab));
              }}
              notesSlot={
                <NotesPanel
                  notes={notes}
                  onNotesChanged={setNotes}
                  onLocateNote={handleLocateNote}
                  onOpenExportPreview={() => setShowExportPreview(true)}
                  onAnnounce={announce}
                  onGuardAction={runWithDraftGuard}
                  controllerRef={notesControllerRef}
                />
              }
            />
          </div>

          {/* Center Column: Original PDF (+ optional side-by-side Translated Chinese PDF) */}
          <main
            aria-label="主阅读区域"
            data-testid="pb-center-column"
            style={{
              flex: 1,
              minWidth: breakpoint === "wide" ? "480px" : 0,
              minHeight: 0,
              height: "100%",
              display: "flex",
              flexDirection: "row",
              overflow: "hidden",
            }}
          >
            <Reader
              ref={readerRef}
              paper={currentPaper}
              initialSession={initialSession}
              paragraphs={paragraphs}
              notes={notes}
              chapterScopeIds={chapterScopeIds}
              onSyncScrollTop={handleSyncTranslatedScroll}
              onEffectiveScaleChange={setReaderEffectiveScale}
              onClickMark={(note, rect) => {
                setSelection(null);
                setActiveMarkPopover({ noteId: note.id, rect });
              }}
              onDismissMark={() => setActiveMarkPopover(null)}
              onOpenImport={() => setShowImportModal(true)}
              onNetworkError={() => setBackendOffline(true)}
              onNetworkRecovered={() => setBackendOffline(false)}
            />

            {showTranslatedPdf && (
              <TranslatedPdfPane
                ref={translatedPdfRef}
                paper={currentPaper}
                chapters={chapters}
                activeChapterId={qaChapter?.id ?? activeChapter?.id ?? null}
                paragraphs={paragraphs}
                currentPage={currentPage}
                scale={readerEffectiveScale}
                providerSettings={providerSettings}
                readingOrder={readingOrder}
                reparsingPaper={reparsingPaper}
                translateEngine={translateEngine}
                menuOpen={showTranslateMenu}
                onCloseMenu={() => setShowTranslateMenu(false)}
                onChangeTranslateEngine={handleChangeTranslateEngine}
                onReparsePaper={handleReparsePaper}
                withCloudConsent={withCloudConsent}
                onSyncScrollTop={handleSyncReaderScroll}
                getLeaderScrollTop={getReaderScrollTop}
                onAnnounce={announce}
                onClose={() => {
                  setShowTranslateMenu(false);
                  setShowTranslatedPdf(false);
                }}
              />
            )}
          </main>

          {/* Right Column: AI Assistant */}
          <aside
            aria-label="AI 阅读助手"
            data-testid="pb-right-assistant"
            style={
              breakpoint === "wide"
                ? {
                    display: rightCollapsed ? "none" : "flex",
                    width: "360px",
                    flexShrink: 0,
                    height: "100%",
                    flexDirection: "column",
                    background: "var(--pb-surface)",
                    borderLeft: "1px solid var(--pb-border-light)",
                  }
                : {
                    display: rightCollapsed ? "none" : "flex",
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    right: 0,
                    width: breakpoint === "medium" ? "360px" : "min(360px, 94vw)",
                    zIndex: 60,
                    flexDirection: "column",
                    background: "var(--pb-surface)",
                    borderLeft: "1px solid var(--pb-border)",
                    boxShadow: "-4px 0 18px rgba(0,0,0,0.22)",
                  }
            }
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                minHeight: "38px",
                padding: "0 12px",
                borderBottom: "1px solid var(--pb-border-light)",
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: "0.86rem", fontWeight: 600, color: "var(--pb-text)" }}>
                AI 助手
              </span>
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: "10px 12px", minHeight: 0 }}>
              <JobStatus
                trackedJobs={trackedJobs}
                onCancel={async (jid) => {
                  try {
                    const updated = await cancelJob(jid);
                    setTrackedJobs((prev) =>
                      prev.map((item) => (item.job.id === jid ? { ...item, job: updated } : item))
                    );
                  } catch {
                    // already finished
                  }
                }}
                onRetry={async (tracked) => {
                  try {
                    const { job_id } = await retryJobApi(tracked.job.id);
                    setTrackedJobs((prev) => prev.filter((x) => x.job.id !== tracked.job.id));
                    registerTrackedJob(job_id, tracked.job.kind as "ask" | "explain" | "translate", {
                      question: tracked.question,
                      scopeType: tracked.scopeType,
                      scopeLabel: tracked.scopeLabel,
                      anchor: tracked.anchor,
                      level: tracked.level,
                      language: tracked.language,
                    });
                  } catch {
                    setInlineNavError("重试任务失败，请稍后重试。");
                  }
                }}
                onEditAndRetry={(tracked) => {
                  // Restore exact question, scope, level, language into input (§9.9, T-68)
                  setAskDraft(tracked.question);
                  setSelectedScope(tracked.scopeType);
                  if (tracked.level) handleChangeExplainLevel(tracked.level);
                  handleChangeAnswerLanguage(tracked.language);
                  if (tracked.anchor) setActiveAnchorForAsk(tracked.anchor);
                  askInputRef.current?.focus();
                }}
                onDismiss={(jid) => {
                  setTrackedJobs((prev) => prev.filter((item) => item.job.id !== jid));
                }}
              />

              <AnswerPanel
                answers={answers}
                paperFileMissing={currentPaper.file_missing}
                onJumpToEvidence={handleJumpToEvidence}
                onSaveAnswerAsNote={(ans) => void handleSaveAnswerAsNote(ans)}
                onPickStarterQuestion={(q) => {
                  setAskDraft(q);
                  askInputRef.current?.focus();
                }}
              />
            </div>

            {/* Bottom Ask Input Form (ScopeSelector placed directly before 入门/学术 controls) */}
            <form
              onSubmit={(e) => void handleSubmitAsk(e)}
              style={{
                padding: "10px 12px",
                borderTop: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                flexShrink: 0,
              }}
            >
              <label htmlFor="pb-ask-input" style={{ display: "block", fontSize: "0.8rem", marginBottom: "4px" }}>
                围绕原文提问（Alt+Q）
              </label>
              <textarea
                id="pb-ask-input"
                ref={askInputRef}
                data-testid="pb-ask-input"
                rows={2}
                disabled={providerNotReady}
                placeholder={
                  providerNotReady ? "尚未配置模型，见设置" : "输入英文或中文问题，仅依据所选范围回答…"
                }
                value={askDraft}
                onChange={(e) => setAskDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSubmitAsk();
                  }
                }}
                style={{
                  width: "100%",
                  padding: "6px 8px",
                  borderRadius: "6px",
                  border: "1px solid var(--pb-border)",
                  background: providerNotReady ? "var(--pb-surface-subtle)" : "var(--pb-surface)",
                  color: "var(--pb-text)",
                  resize: "vertical",
                }}
              />
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "6px",
                  marginTop: "6px",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }}>
                  <ScopeSelector
                    selectedScope={selectedScope}
                    scopes={scopes}
                    onChangeScope={(nextScope) => {
                      setSelectedScope(nextScope);
                      if (nextScope === "chapter") {
                        setPinnedSelection(null);
                        if (breakpoint !== "narrow") {
                          setLeftTab("toc");
                        }
                        const targetChId = selectedTocChapterId ?? activeChapter?.id ?? null;
                        setTocFramedChapterId(targetChId);
                      } else {
                        setTocFramedChapterId(null);
                        if (nextScope !== "selection") {
                          setPinnedSelection(null);
                        }
                      }
                    }}
                  />
                  <div
                    role="group"
                    aria-label="解释级别"
                    style={{
                      display: "inline-flex",
                      padding: "2px",
                      borderRadius: "6px",
                      background: "var(--pb-surface-subtle)",
                      border: "1px solid var(--pb-border-subtle)",
                      gap: "2px",
                    }}
                  >
                    {(["intro", "academic"] as ExplainLevel[]).map((lvl) => {
                      const active = explainLevel === lvl;
                      return (
                        <button
                          key={lvl}
                          type="button"
                          data-testid={`pb-level-${lvl}`}
                          aria-pressed={active}
                          onClick={() => handleChangeExplainLevel(lvl)}
                          style={{
                            minHeight: "26px",
                            padding: "2px 7px",
                            borderRadius: "5px",
                            border: active ? "1px solid var(--pb-accent)" : "1px solid transparent",
                            background: active ? "var(--pb-accent)" : "transparent",
                            color: active ? "var(--pb-accent-contrast)" : "var(--pb-text)",
                            fontWeight: active ? 600 : 400,
                            fontSize: "0.74rem",
                            cursor: "pointer",
                          }}
                        >
                          {lvl === "intro" ? "入门" : "学术"}
                        </button>
                      );
                    })}
                  </div>

                  <select
                    id="pb-answer-lang"
                    aria-label="回答语言"
                    data-testid="pb-answer-lang-select"
                    value={answerLanguage}
                    onChange={(e) => handleChangeAnswerLanguage(e.target.value as AnswerLanguage)}
                    style={{
                      minHeight: "28px",
                      padding: "2px 6px",
                      borderRadius: "6px",
                      border: "1px solid var(--pb-border-light)",
                      background: "var(--pb-surface)",
                      color: "var(--pb-text)",
                      fontSize: "0.74rem",
                    }}
                  >
                    <option value="zh">中文</option>
                    <option value="en">EN</option>
                  </select>
                </div>

                <button
                  type="submit"
                  data-testid="pb-ask-submit-btn"
                  disabled={providerNotReady || allScopesUnavailable || !askDraft.trim()}
                  style={{
                    marginLeft: "auto",
                    minHeight: "30px",
                    padding: "4px 12px",
                    borderRadius: "6px",
                    border: "none",
                    background:
                      providerNotReady || allScopesUnavailable || !askDraft.trim()
                        ? "var(--pb-surface-subtle)"
                        : "var(--pb-accent)",
                    color:
                      providerNotReady || allScopesUnavailable || !askDraft.trim()
                        ? "var(--pb-text-muted)"
                        : "var(--pb-accent-contrast)",
                    fontWeight: 600,
                    fontSize: "0.8rem",
                    cursor:
                      providerNotReady || allScopesUnavailable || !askDraft.trim()
                        ? "not-allowed"
                        : "pointer",
                  }}
                >
                  {needsConsentLabel ? "提交（需要授权）" : "提交提问"}
                </button>
              </div>
            </form>
          </aside>
        </div>
      )}

      {activeMarkPopover &&
        (() => {
          const targetNote = notes.find((n) => n.id === activeMarkPopover.noteId);
          if (!targetNote) return null;
          return (
            <MarkPopover
              note={targetNote}
              rect={activeMarkPopover.rect}
              onSaveAnnotation={async (noteId, annotation) => {
                const updated = await patchNoteApi(noteId, annotation);
                setNotes((prev) => prev.map((x) => (x.id === noteId ? updated : x)));
                announce("标记内容已更新");
              }}
              onDeleteMark={async (note) => {
                await deleteNoteApi(note.id);
                clearNoteDraft(note.id);
                setNotes((prev) => prev.filter((x) => x.id !== note.id));
                announce("已删除标记");
              }}
              onOpenInNotes={(noteId) => {
                setLeftTab("notes");
                window.setTimeout(() => {
                  notesControllerRef.current?.expandAndFocusNote(noteId);
                }, 40);
              }}
              onClose={() => setActiveMarkPopover(null)}
            />
          );
        })()}

      {showExportPreview && currentPaper && (
        <ExportPreview
          paperId={currentPaper.id}
          notesCount={notes.length}
          onClose={() => setShowExportPreview(false)}
        />
      )}

      {pendingConsentReq && providerSettings && (
        <ConsentDialog
          providerName={providerSettings.name}
          modelName={providerSettings.model}
          scopeLabel={pendingConsentReq.scopeLabel}
          paragraphCount={pendingConsentReq.paragraphCount}
          charCount={pendingConsentReq.charCount}
          onAllow={async (mode) => {
            const req = pendingConsentReq;
            setPendingConsentReq(null);
            await grantConsentApi(providerSettings.name, mode);
            await refreshProviderSettings();
            await req.onAuthorized();
          }}
          onDeny={async () => {
            const req = pendingConsentReq;
            setPendingConsentReq(null);
            announce("已拒绝云端模型授权");
            await req.onDenied();
          }}
        />
      )}

      {pendingGuardedAction && (
        <ConfirmDialog
          testId="pb-unsaved-draft-dialog"
          title="存在未保存的批注修改"
          description="当前笔记有尚未保存的批注内容，是否先保存再离开？"
          onCancel={() => setPendingGuardedAction(null)}
          actions={[
            {
              id: "continue",
              label: "继续编辑",
              variant: "secondary",
              autoFocus: true,
              onClick: () => setPendingGuardedAction(null),
            },
            {
              id: "discard",
              label: "放弃修改",
              variant: "danger",
              onClick: () => {
                notesControllerRef.current?.discardActiveDraft();
                const fn = pendingGuardedAction;
                setPendingGuardedAction(null);
                fn();
              },
            },
            {
              id: "save-and-leave",
              label: "保存并离开",
              variant: "primary",
              onClick: async () => {
                const ok = await notesControllerRef.current?.saveActiveDraft();
                if (ok) {
                  const fn = pendingGuardedAction;
                  setPendingGuardedAction(null);
                  fn();
                } else {
                  setPendingGuardedAction(null);
                }
              },
            },
          ]}
        />
      )}

      {showImportModal && (
        <ImportDialog onImported={handleImported} onClose={() => setShowImportModal(false)} />
      )}

      {showSettingsModal && (
        <SettingsPanel
          providerSettings={providerSettings}
          papers={papersList}
          currentPaper={currentPaper}
          readingOrder={readingOrder}
          reparsingPaper={reparsingPaper}
          singleKeyEnabled={singleKeyEnabled}
          onToggleSingleKey={setSingleKeyEnabled}
          onReparsePaper={handleReparsePaper}
          onRefreshProvider={refreshProviderSettings}
          onRequestDeletePaper={(p) => {
            runWithDraftGuard(async () => {
              try {
                const preview = await getDeletePreviewApi(p.id);
                setDeletePaperPreview(preview);
              } catch {
                setInlineNavError("获取论文删除信息失败。");
              }
            });
          }}
          onAnnounce={announce}
          onClose={() => setShowSettingsModal(false)}
        />
      )}

      {deletePaperPreview && (
        <ConfirmDialog
          testId="pb-delete-paper-dialog"
          title="确认删除论文"
          description={
            <div>
              <p style={{ margin: "0 0 8px" }}>
                即将永久清除论文 <strong>{deletePaperPreview.title}</strong> 的全部本地数据：
              </p>
              <ul style={{ margin: "0 0 8px", paddingLeft: "20px" }}>
                <li>原始 PDF 文件</li>
                <li>
                  {deletePaperPreview.chapters_count} 个章节与 {deletePaperPreview.paragraphs_count} 个段落
                </li>
                <li>{deletePaperPreview.notes_count} 条笔记</li>
                <li>{deletePaperPreview.answers_count} 条 AI 回答</li>
                <li>{deletePaperPreview.translations_count} 条译文</li>
              </ul>
              <p style={{ margin: 0, fontWeight: 600 }}>
                云端发送记录：
                {deletePaperPreview.sent_to_cloud
                  ? `曾发送至云端提供方（${deletePaperPreview.cloud_provider}），删除后将同步发起云端删除请求。`
                  : "从未发送到云端提供方。"}
              </p>
            </div>
          }
          onCancel={() => setDeletePaperPreview(null)}
          actions={[
            {
              id: "cancel",
              label: "取消",
              variant: "secondary",
              autoFocus: true,
              onClick: () => setDeletePaperPreview(null),
            },
            {
              id: "confirm-delete-paper",
              label: "确认删除",
              variant: "danger",
              onClick: async () => {
                const targetId = deletePaperPreview.paper_id;
                setDeletePaperPreview(null);
                try {
                  // Clear local note drafts for this paper if it is current (§13 pitfall)
                  if (currentPaper?.id === targetId) {
                    notes.forEach((n) => clearNoteDraft(n.id));
                  }
                  const res = await deletePaperApi(targetId);
                  announce(
                    res.remote_status === "pending"
                      ? "本地论文已清除，云端删除待确认"
                      : res.remote_status === "confirmed"
                        ? "本地与云端已确认删除"
                        : res.remote_status === "failed"
                          ? "本地已清除，但云端删除失败，可在设置中重试"
                          : "论文及相关本地数据已全部清除"
                  );
                  await loadPaperData();
                } catch {
                  setInlineNavError("删除论文失败，请稍后重试。");
                }
              },
            },
          ]}
        />
      )}
    </div>
  );
}

export default App;
