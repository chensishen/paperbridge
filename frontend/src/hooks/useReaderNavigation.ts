import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AnchorObject,
  ChapterItem,
  EvidenceItem,
  NoteItem,
  PaperSummary,
  ParagraphItem,
  SearchHit,
  searchPaperApi,
} from "../api/client";
import { ReaderHandle } from "../components/Reader";
import { useAppStore } from "../store/appStore";

interface UseReaderNavigationParams {
  readerRef: React.RefObject<ReaderHandle>;
  pageInputRef: React.RefObject<HTMLInputElement>;
  currentPaper: PaperSummary | null;
  chapters: ChapterItem[];
  paragraphs: ParagraphItem[];
  activeAnchorForAsk: AnchorObject | null;
  runWithDraftGuard: (action: () => void) => void;
}

export function useReaderNavigation({
  readerRef,
  pageInputRef,
  currentPaper,
  chapters,
  paragraphs,
  activeAnchorForAsk,
  runWithDraftGuard,
}: UseReaderNavigationParams) {
  const [pageInput, setPageInput] = useState("1");
  const [selectedTocChapterId, setSelectedTocChapterId] = useState<string | null>(null);
  const [tocFramedChapterId, setTocFramedChapterId] = useState<string | null>(null);

  const {
    breakpoint,
    currentPage,
    scrollRatio,
    returnPosition,
    activeHighlight,
    selection,
    pinnedSelection,
    searchQuery,
    setLeftCollapsed,
    setRightCollapsed,
    setLeftTab,
    setBackendOffline,
    setInlineNavError,
    recordReturnPositionIfEmpty,
    clearReturnPosition,
    setActiveHighlight,
    setPinnedSelection,
    setSearchResult,
    setSearchLoading,
    setSearchError,
  } = useAppStore();

  useEffect(() => {
    if (document.activeElement !== pageInputRef.current) {
      setPageInput(String(currentPage));
    }
  }, [currentPage, pageInputRef]);

  useEffect(() => {
    if (selection) {
      setTocFramedChapterId(null);
    }
  }, [selection]);

  const effectiveAnchor = selection?.anchor ?? pinnedSelection?.anchor ?? activeAnchorForAsk;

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
  }, [chapters, paragraphs, currentPage, scrollRatio, activeHighlight, effectiveAnchor, readerRef]);

  const qaChapter = useMemo(() => {
    if (selectedTocChapterId) {
      const explicit = chapters.find((c) => c.id === selectedTocChapterId);
      if (explicit) return explicit;
    }
    return activeChapter;
  }, [selectedTocChapterId, chapters, activeChapter]);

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

  const resetTocSelection = useCallback(() => {
    setSelectedTocChapterId(null);
    setTocFramedChapterId(null);
  }, []);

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
  }, [returnPosition, readerRef, clearReturnPosition, setActiveHighlight]);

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

  const handlePageJumpSubmit = useCallback(
    (e: React.FormEvent) => {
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
    },
    [currentPaper, pageInput, pageInputRef, readerRef, recordReturnPositionIfEmpty, setInlineNavError]
  );

  const handleSelectChapter = useCallback(
    (ch: ChapterItem, triggerEl: HTMLElement) => {
      runWithDraftGuard(() => {
        if (!currentPaper || !readerRef.current) return;
        if (ch.page_start < 1 || ch.page_start > currentPaper.page_count) {
          setInlineNavError("无法定位该章节");
          return;
        }
        setInlineNavError(null);
        recordReturnPositionIfEmpty(triggerEl);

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
    },
    [
      breakpoint,
      currentPaper,
      paragraphs,
      readerRef,
      recordReturnPositionIfEmpty,
      runWithDraftGuard,
      setActiveHighlight,
      setInlineNavError,
      setLeftCollapsed,
      setPinnedSelection,
    ]
  );

  const handleSelectSearchHit = useCallback(
    (hit: SearchHit, triggerEl: HTMLElement) => {
      runWithDraftGuard(() => {
        if (!currentPaper || !readerRef.current) return;
        setInlineNavError(null);
        setTocFramedChapterId(null);
        recordReturnPositionIfEmpty(triggerEl);
        const minY = hit.bboxes.length ? Math.min(...hit.bboxes.map((b) => b[1])) : 0;
        const ratio = Math.max(0, Math.min(0.88, (minY - 60) / 842));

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
    },
    [
      breakpoint,
      currentPaper,
      readerRef,
      recordReturnPositionIfEmpty,
      runWithDraftGuard,
      searchQuery,
      setActiveHighlight,
      setInlineNavError,
      setLeftCollapsed,
    ]
  );

  const handleLocateNote = useCallback(
    (note: NoteItem, triggerEl: HTMLElement) => {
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
    },
    [
      breakpoint,
      currentPaper,
      readerRef,
      recordReturnPositionIfEmpty,
      setActiveHighlight,
      setInlineNavError,
      setLeftCollapsed,
    ]
  );

  const handleJumpToEvidence = useCallback(
    (ev: EvidenceItem, triggerEl: HTMLElement) => {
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
    },
    [
      breakpoint,
      currentPaper,
      readerRef,
      recordReturnPositionIfEmpty,
      runWithDraftGuard,
      setActiveHighlight,
      setInlineNavError,
      setRightCollapsed,
    ]
  );

  return {
    pageInput,
    setPageInput,
    selectedTocChapterId,
    setSelectedTocChapterId,
    setTocFramedChapterId,
    effectiveAnchor,
    activeChapter,
    qaChapter,
    chapterScopeIds,
    resetTocSelection,
    handleReturnToOriginalPosition,
    executeSearch,
    handlePageJumpSubmit,
    handleSelectChapter,
    handleSelectSearchHit,
    handleLocateNote,
    handleJumpToEvidence,
  };
}
