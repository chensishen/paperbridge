import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  apiFetch,
  ChapterItem,
  createNoteApi,
  fetchAllParagraphs,
  listNotesApi,
  NoteItem,
  openPaperApi,
  PaperSummary,
  ParagraphItem,
  ReadingSession,
  SearchHit,
  searchPaperApi,
} from "./api/client";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ExportPreview } from "./components/ExportPreview";
import { ImportDialog } from "./components/ImportDialog";
import { NotesController, NotesPanel } from "./components/NotesPanel";
import { Reader, ReaderHandle } from "./components/Reader";
import { SelectionToolbar } from "./components/SelectionToolbar";
import { Sidebar } from "./components/Sidebar";
import { computeBreakpoint, LeftTab, useAppStore } from "./store/appStore";

interface CurrentPaperResponse {
  paper: PaperSummary | null;
  chapters?: ChapterItem[];
  reading_session?: ReadingSession;
}

export function App(): React.ReactElement {
  const readerRef = useRef<ReaderHandle | null>(null);
  const pageInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const askInputRef = useRef<HTMLTextAreaElement | null>(null);

  const [currentPaper, setCurrentPaper] = useState<PaperSummary | null>(null);
  const [chapters, setChapters] = useState<ChapterItem[]>([]);
  const [initialSession, setInitialSession] = useState<ReadingSession | null>(null);
  const [paragraphs, setParagraphs] = useState<ParagraphItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [papersList, setPapersList] = useState<PaperSummary[]>([]);

  const [showImportModal, setShowImportModal] = useState(false);
  const [showExportPreview, setShowExportPreview] = useState(false);
  const [showPapersMenu, setShowPapersMenu] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [pendingGuardedAction, setPendingGuardedAction] = useState<(() => void) | null>(null);
  const [pageInput, setPageInput] = useState("1");
  const [askDraft, setAskDraft] = useState("");
  const notesControllerRef = useRef<NotesController | null>(null);

  const runWithDraftGuard = useCallback((action: () => void) => {
    if (notesControllerRef.current?.hasUnsavedDraft()) {
      setPendingGuardedAction(() => action);
    } else {
      action();
    }
  }, []);

  const {
    breakpoint,
    leftCollapsed,
    rightCollapsed,
    rightTab,
    singleKeyEnabled,
    backendOffline,
    liveAnnouncement,
    inlineNavError,
    currentPage,
    scale,
    scaleMode,
    returnPosition,
    selection,
    searchQuery,
    setBreakpoint,
    toggleLeftCollapsed,
    toggleRightCollapsed,
    setLeftCollapsed,
    setRightCollapsed,
    setLeftTab,
    setRightTab,
    setSingleKeyEnabled,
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

  // Keep page input synchronized with currentPage unless user is actively typing in it
  useEffect(() => {
    if (document.activeElement !== pageInputRef.current) {
      setPageInput(String(currentPage));
    }
  }, [currentPage]);

  // Responsive breakpoint listener (§9.6, T-50)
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

  const loadPaperData = useCallback(
    async (preserveView = false) => {
      try {
        const [cur, listResp] = await Promise.all([
          apiFetch<CurrentPaperResponse>("/api/papers/current"),
          apiFetch<{ papers: PaperSummary[] }>("/api/papers"),
        ]);
        setBackendOffline(false);
        setPapersList(listResp.papers);

        if (!cur.paper) {
          setCurrentPaper(null);
          setChapters([]);
          setParagraphs([]);
          setNotes([]);
          setInitialSession(null);
          return;
        }

        const isSamePaper = currentPaper?.id === cur.paper.id;
        setCurrentPaper(cur.paper);
        setChapters(cur.chapters ?? []);
        if (!preserveView || !isSamePaper) {
          setInitialSession(cur.reading_session ?? null);
          if (!isSamePaper) {
            resetForNewPaper();
          }
        }
        const [paras, noteItems] = await Promise.all([
          fetchAllParagraphs(cur.paper.id),
          listNotesApi(cur.paper.id),
        ]);
        setParagraphs(paras);
        setNotes(noteItems);
      } catch (err) {
        if (err instanceof TypeError) {
          setBackendOffline(true);
        }
      }
    },
    [currentPaper?.id, resetForNewPaper, setBackendOffline]
  );

  useEffect(() => {
    void loadPaperData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll /api/health every 5s while backendOffline is true (§9.6, T-56)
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

  // Infer current active chapter from reading position or selection (§9.3)
  const activeChapter = useMemo(() => {
    if (!chapters.length) return null;
    if (selection?.anchor) {
      const selPara = paragraphs.find((p) => p.id === selection.anchor?.paragraph_id);
      if (selPara) {
        const found = chapters.find((c) => c.id === selPara.chapter_id);
        if (found) return found;
      }
    }
    const pagePara = paragraphs.find((p) => p.page === currentPage);
    if (pagePara) {
      const found = chapters.find((c) => c.id === pagePara.chapter_id);
      if (found) return found;
    }
    // Fallback to deepest chapter covering currentPage
    const covering = chapters.filter(
      (c) => c.page_start <= currentPage && currentPage <= c.page_end
    );
    if (covering.length > 0) {
      return covering[covering.length - 1];
    }
    return chapters[0];
  }, [chapters, paragraphs, currentPage, selection?.anchor]);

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
        // Preserve previous searchHits per §9.6 & T-54!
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
      setPageInput(String(ch.page_start));
      readerRef.current.jumpToPosition(ch.page_start, 0);
      if (breakpoint === "narrow") {
        setLeftCollapsed(true);
      }
    });
  };

  const handleSelectSearchHit = (hit: SearchHit, triggerEl: HTMLElement) => {
    runWithDraftGuard(() => {
      if (!currentPaper || !readerRef.current) return;
      setInlineNavError(null);
      recordReturnPositionIfEmpty(triggerEl);
      const minY = hit.bboxes.length ? Math.min(...hit.bboxes.map((b) => b[1])) : 0;
      const ratio = Math.max(0, Math.min(0.88, (minY - 60) / 842));
      setActiveHighlight({
        page: hit.page,
        paragraphId: hit.paragraph_id,
        bboxes: hit.bboxes,
        quote: hit.snippet.replace(/^…|…$/g, ""),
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

  // Global keyboard shortcuts (§9.5, R29, T-74)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      const inEditable = Boolean(
        tgt &&
          (["INPUT", "TEXTAREA", "SELECT"].includes(tgt.tagName) || tgt.isContentEditable)
      );

      // Single-key `/` -> focus search box (only when singleKeyEnabled and not in input)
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

      // Ctrl/Cmd + G -> focus page number input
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
          setLeftTab("toc");
          return;
        }
        if (e.code === "Digit2" || e.key === "2") {
          e.preventDefault();
          setLeftTab("search");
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
          setRightTab("qa");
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
          // Always prevent browser Back on Alt+ArrowLeft (§9.5, T-74)!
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
    setRightTab,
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

  const handleToolbarAction = async (action: "explain" | "ask" | "translate" | "save") => {
    if (!selection?.anchor || !currentPaper) return;
    const anchor = selection.anchor;
    const matchedParas = paragraphs.filter((p) => anchor.paragraph_ids.includes(p.id));
    const bboxes = matchedParas.flatMap((p) => p.bboxes);
    setPinnedSelection({ anchor, bboxes });

    if (action === "ask" || action === "explain") {
      setRightCollapsed(false);
      setRightTab("qa");
      window.setTimeout(() => askInputRef.current?.focus(), 20);
    } else if (action === "translate") {
      setRightCollapsed(false);
      setRightTab("translate");
    } else if (action === "save") {
      try {
        const created = await createNoteApi(currentPaper.id, { anchor, annotation: "" });
        const updatedList = await listNotesApi(currentPaper.id);
        setNotes(updatedList);
        setLeftCollapsed(false);
        setLeftTab("notes");
        announce("已保存为新笔记");
        window.setTimeout(() => {
          notesControllerRef.current?.expandAndFocusNote(created.id);
        }, 40);
      } catch {
        setInlineNavError("保存笔记失败，请重试。");
      }
    }
    setSelection(null);
  };

  const zoomSelectValue = scaleMode === "fit" ? "fit" : String(Math.round(scale * 100));

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", width: "100vw", overflow: "hidden" }}>
      <a href="#pb-reader-scroll" className="pb-skip-link">
        跳到阅读区
      </a>

      {/* ARIA live polite announcer (§9.5, §12.4.1 4.1.3) */}
      <div aria-live="polite" data-testid="pb-live-region" className="pb-sr-only">
        {liveAnnouncement}
      </div>

      {/* Offline banner (§9.6, T-56) */}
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

      {/* Topbar (§9.1, §9.5, §9.6) */}
      <header
        style={{
          minHeight: "var(--pb-topbar-h)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "6px 10px",
          padding: "6px 12px",
          borderBottom: "1px solid var(--pb-border-light)",
          background: "var(--pb-surface)",
          flexShrink: 0,
          zIndex: 80,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flexWrap: "wrap" }}>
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
                borderRadius: "5px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                cursor: "pointer",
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
                  maxWidth: breakpoint === "narrow" ? "150px" : "240px",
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
                minHeight: "30px",
                padding: "4px 10px",
                borderRadius: "5px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                cursor: "pointer",
              }}
            >
              导入
            </button>
          )}
        </div>

        {/* Center Reader Controls: Page Jump, Zoom, Search, Return Position */}
        {currentPaper && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <form onSubmit={handlePageJumpSubmit} style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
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
                  width: "46px",
                  minHeight: "30px",
                  padding: "3px 6px",
                  textAlign: "center",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                }}
              />
              <span data-testid="pb-page-total" style={{ fontSize: "0.82rem", color: "var(--pb-text-muted)" }}>
                / {currentPaper.page_count}
              </span>
            </form>

            <div style={{ display: "inline-flex", alignItems: "center", gap: "3px" }}>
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
                  minHeight: "30px",
                  minWidth: "30px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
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
                  if (val === "fit") {
                    readerRef.current?.applyZoom("fit");
                  } else {
                    readerRef.current?.applyZoom(Number(val) / 100);
                  }
                }}
                style={{
                  minHeight: "30px",
                  padding: "3px 6px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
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
                {!["50", "75", "100", "125", "150", "200", "300", "fit"].includes(
                  zoomSelectValue
                ) && <option value={zoomSelectValue}>{zoomSelectValue}%</option>}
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
                  minHeight: "30px",
                  minWidth: "30px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  cursor: "pointer",
                }}
              >
                +
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void executeSearch();
              }}
              style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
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
                  width: breakpoint === "narrow" ? "115px" : "155px",
                  minHeight: "30px",
                  padding: "3px 8px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                }}
              />
              <button
                type="button"
                data-testid="pb-search-submit"
                onClick={() => void executeSearch()}
                style={{
                  minHeight: "30px",
                  padding: "4px 10px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  cursor: "pointer",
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
          <button
            type="button"
            data-testid="pb-settings-btn"
            onClick={() => setShowSettingsModal(true)}
            style={{
              minHeight: "30px",
              padding: "4px 10px",
              borderRadius: "5px",
              border: "1px solid var(--pb-border-light)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              cursor: "pointer",
            }}
          >
            设置
          </button>

          {currentPaper && (
            <button
              type="button"
              data-testid="pb-toggle-right-btn"
              aria-expanded={!rightCollapsed}
              aria-label={rightCollapsed ? "展开助手" : "折叠助手"}
              onClick={toggleRightCollapsed}
              style={{
                minHeight: "30px",
                padding: "4px 10px",
                borderRadius: "5px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                cursor: "pointer",
              }}
            >
              AI 助手
            </button>
          )}
        </div>
      </header>

      {/* Inline navigation error bar (role=alert, §9.5, §9.6, T-11, T-54) */}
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

      {/* Main Workspace Area */}
      {!currentPaper ? (
        <main
          id="pb-reader-scroll"
          tabIndex={-1}
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "40px 16px",
          }}
        >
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
          {/* Left Column / Drawer (always mounted, hidden via display when collapsed, §9.6) */}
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

          {/* Center Column: PDF Continuous Scroll Reader (min-width >= 480px on wide) */}
          <main
            aria-label="主阅读区域"
            data-testid="pb-center-column"
            style={{
              flex: 1,
              minWidth: breakpoint === "wide" ? "480px" : 0,
              minHeight: 0,
              height: "100%",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            <Reader
              ref={readerRef}
              paper={currentPaper}
              initialSession={initialSession}
              paragraphs={paragraphs}
              onOpenImport={() => setShowImportModal(true)}
              onNetworkError={() => setBackendOffline(true)}
              onNetworkRecovered={() => setBackendOffline(false)}
            />
          </main>

          {/* Right Column: AI Assistant (always mounted, overlay on medium/narrow, side-by-side 360px on wide) */}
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
              role="tablist"
              aria-label="助手面板切换"
              style={{ display: "flex", borderBottom: "1px solid var(--pb-border-light)", flexShrink: 0 }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "qa"}
                onClick={() => setRightTab("qa")}
                style={{
                  flex: 1,
                  minHeight: "36px",
                  border: "none",
                  borderBottom:
                    rightTab === "qa" ? "2px solid var(--pb-accent)" : "2px solid transparent",
                  background: rightTab === "qa" ? "var(--pb-surface)" : "var(--pb-surface-subtle)",
                  color: rightTab === "qa" ? "var(--pb-accent)" : "var(--pb-text)",
                  fontWeight: rightTab === "qa" ? 600 : 400,
                  cursor: "pointer",
                }}
              >
                问答
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "translate"}
                onClick={() => setRightTab("translate")}
                style={{
                  flex: 1,
                  minHeight: "36px",
                  border: "none",
                  borderBottom:
                    rightTab === "translate"
                      ? "2px solid var(--pb-accent)"
                      : "2px solid transparent",
                  background:
                    rightTab === "translate" ? "var(--pb-surface)" : "var(--pb-surface-subtle)",
                  color: rightTab === "translate" ? "var(--pb-accent)" : "var(--pb-text)",
                  fontWeight: rightTab === "translate" ? 600 : 400,
                  cursor: "pointer",
                }}
              >
                译文
              </button>
            </div>

            <div style={{ flex: 1, overflowY: "auto", padding: "12px" }}>
              <div style={{ display: rightTab === "qa" ? "block" : "none" }}>
                <p style={{ fontSize: "0.84rem", color: "var(--pb-text-muted)", marginTop: 0 }}>
                  当前范围章节：{activeChapter ? `${activeChapter.title}（p.${activeChapter.page_start}–${activeChapter.page_end}）` : "全文"}
                </p>
                <p style={{ fontSize: "0.84rem", color: "var(--pb-text-muted)" }}>
                  选中论文文本或选择章节范围发起提问，所有 AI 回答均经过后端逐字证据核验。
                </p>
              </div>
              <div style={{ display: rightTab === "translate" ? "block" : "none" }}>
                <p style={{ fontSize: "0.84rem", color: "var(--pb-text-muted)", marginTop: 0 }}>
                  在正文中选中句子点击“翻译”，或在 M6 开启整章中英对照。
                </p>
              </div>
            </div>

            <div
              style={{
                padding: "10px 12px",
                borderTop: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
              }}
            >
              <label htmlFor="pb-ask-input" style={{ display: "block", fontSize: "0.8rem", marginBottom: "4px" }}>
                围绕原文提问
              </label>
              <textarea
                id="pb-ask-input"
                ref={askInputRef}
                data-testid="pb-ask-input"
                rows={2}
                placeholder="输入问题…"
                value={askDraft}
                onChange={(e) => setAskDraft(e.target.value)}
                style={{
                  width: "100%",
                  padding: "6px 8px",
                  borderRadius: "6px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  resize: "vertical",
                }}
              />
            </div>
          </aside>
        </div>
      )}

      {selection && (
        <SelectionToolbar
          selection={selection}
          onAction={(act) => void handleToolbarAction(act)}
          onClose={() => setSelection(null)}
        />
      )}

      {showExportPreview && currentPaper && (
        <ExportPreview
          paperId={currentPaper.id}
          notesCount={notes.length}
          onClose={() => setShowExportPreview(false)}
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
        <ImportDialog
          onImported={handleImported}
          onClose={() => setShowImportModal(false)}
        />
      )}

      {showSettingsModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="应用设置"
          onKeyDown={(e) => {
            if (e.key === "Escape") setShowSettingsModal(false);
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1300,
            background: "rgba(15, 23, 42, 0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "460px",
              background: "var(--pb-surface)",
              border: "1px solid var(--pb-border)",
              borderRadius: "10px",
              padding: "20px",
            }}
          >
            <h2 style={{ marginTop: 0, fontSize: "1.1rem" }}>设置</h2>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                cursor: "pointer",
                margin: "12px 0",
              }}
            >
              <input
                type="checkbox"
                checked={singleKeyEnabled}
                onChange={(e) => setSingleKeyEnabled(e.target.checked)}
              />
              <span>启用单键快捷键（/ 搜索，J/K 切换段落）</span>
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "16px" }}>
              <button
                type="button"
                onClick={() => setShowSettingsModal(false)}
                style={{
                  minHeight: "32px",
                  padding: "6px 14px",
                  borderRadius: "6px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  cursor: "pointer",
                }}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
