import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { GlobalWorkerOptions, getDocument, PDFDocumentProxy } from "pdfjs-dist";
import {
  BilingualParagraphItem,
  cancelJob,
  ChapterItem,
  createGlossaryTermApi,
  deleteGlossaryTermApi,
  getJob,
  getTranslatedPdfUrl,
  getTranslatePreviewApi,
  GlossaryTerm,
  JobObject,
  listGlossaryApi,
  listTranslationsApi,
  PaperSummary,
  ParagraphItem,
  ProviderSettings,
  ReadingOrder,
  translateChapterApi,
  translatePaperApi,
  translateParagraphApi,
  TranslatePreview,
  updateTranslationApi,
} from "../api/client";
import { TranslateEngine } from "../utils/defaultTranslator";
import { ConfirmDialog } from "./ConfirmDialog";

GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";

const PAGE_GAP = 16;
const DEFAULT_PAGE_W = 595;
const DEFAULT_PAGE_H = 842;
const EMPTY_PARAGRAPHS: ParagraphItem[] = [];

function getBboxPage(bb: number[], defaultPage: number): number {
  return bb.length >= 5 && Number.isFinite(bb[4]) ? Math.round(bb[4]) : defaultPage;
}

function filterBboxesForPage(
  bboxes: number[][],
  defaultPage: number,
  targetPage: number
): number[][] {
  return bboxes.filter((bb) => getBboxPage(bb, defaultPage) === targetPage);
}

export interface TranslatedPdfPaneHandle {
  syncScrollTop: (scrollTop: number) => void;
}

interface TranslatedPdfPaneProps {
  paper: PaperSummary;
  chapters: ChapterItem[];
  activeChapterId: string | null;
  paragraphs: ParagraphItem[];
  currentPage: number;
  scale: number;
  providerSettings: ProviderSettings | null;
  llmDisabled?: boolean;
  llmLocked?: boolean;
  readingOrder: ReadingOrder;
  reparsingPaper: boolean;
  translateEngine: TranslateEngine;
  menuOpen: boolean;
  onCloseMenu: () => void;
  onChangeTranslateEngine: (engine: TranslateEngine) => void;
  onReparsePaper: (order: ReadingOrder) => Promise<void>;
  onEnsureLlmUnlocked?: (reason?: string) => Promise<boolean>;
  onHandleLlmApiError?: (err: unknown) => "password_required" | "disabled" | "other";
  onLlmTokenExpired?: (msg?: string | null) => void;
  onEnsureMtConsent?: (
    scopeLabel: string,
    paragraphCount: number,
    charCount: number
  ) => Promise<boolean>;
  withCloudConsent: (
    scopeLabel: string,
    paragraphCount: number,
    charCount: number,
    runAuthorized: () => Promise<void>,
    runWhenDenied?: () => Promise<void>
  ) => Promise<void>;
  onSyncScrollTop: (scrollTop: number) => void;
  getLeaderScrollTop?: () => number;
  onAnnounce: (msg: string) => void;
  onClose: () => void;
}

interface TranslatedPageSlotProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  baseWidth: number;
  baseHeight: number;
  isNearViewport: boolean;
  pageParagraphs: ParagraphItem[];
  translationMap: Map<string, BilingualParagraphItem>;
  editingParaId: string | null;
  onClickParagraph: (para: ParagraphItem) => void;
}

const TranslatedPageSlot = React.memo(function TranslatedPageSlot({
  pdfDoc,
  pageNumber,
  scale,
  baseWidth,
  baseHeight,
  isNearViewport,
  pageParagraphs,
  translationMap,
  editingParaId,
  onClickParagraph,
}: TranslatedPageSlotProps): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const widthPx = Math.round(baseWidth * scale);
  const heightPx = Math.round(baseHeight * scale);

  useEffect(() => {
    if (!isNearViewport) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<unknown> } | null = null;

    const run = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
      } catch {
        // ignore cancellation
      }
    };
    void run();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, pageNumber, scale, isNearViewport]);

  return (
    <div
      data-testid={`pb-translated-pdf-page-${pageNumber}`}
      style={{
        position: "relative",
        width: `${widthPx}px`,
        height: `${heightPx}px`,
        margin: `0 auto ${PAGE_GAP}px`,
        background: "#ffffff",
        boxShadow: "0 1px 4px rgba(15, 23, 42, 0.14)",
        overflow: "hidden",
        flexShrink: 0,
        contain: "layout paint",
      }}
    >
      {isNearViewport ? (
        <>
          <canvas ref={canvasRef} style={{ display: "block" }} />
          {/* Clickable paragraph regions so user can directly click & edit any Chinese translation on the PDF */}
          {pageParagraphs
            .filter((p) => p.kind !== "reference")
            .map((p) => {
              const bbs = filterBboxesForPage(p.bboxes, p.page, pageNumber);
              if (!bbs.length) return null;
              const minX = Math.min(...bbs.map((b) => b[0]));
              const minY = Math.min(...bbs.map((b) => b[1]));
              const maxX = Math.max(...bbs.map((b) => b[2]));
              const maxY = Math.max(...bbs.map((b) => b[3]));
              const trEntry = translationMap.get(p.id)?.translation ?? null;
              const isTranslated = Boolean(trEntry?.text);
              const hasTermWarning = Boolean(trEntry && trEntry.term_issues.length > 0);
              const isEditing = editingParaId === p.id;
              return (
                <button
                  key={`tr-hit-${p.id}-${pageNumber}`}
                  type="button"
                  data-testid={`pb-translated-para-hit-${p.id}`}
                  data-term-warning={hasTermWarning ? "true" : "false"}
                  aria-label={`编辑第 ${pageNumber} 页段落译文`}
                  title={
                    hasTermWarning
                      ? `${trEntry!.term_issues.map((t) => t.message).join("；")}（点击修改或按术语表重译）`
                      : isTranslated
                        ? "点击修改该段中文译文"
                        : "该段尚未翻译，点击可手动填写或单独翻译"
                  }
                  onClick={() => onClickParagraph(p)}
                  className={`pb-translated-para-hit${isEditing ? " is-editing" : ""}${hasTermWarning ? " is-term-warn" : ""}`}
                  style={{
                    left: `${minX * scale - 2}px`,
                    top: `${minY * scale - 1}px`,
                    width: `${Math.max(16, (maxX - minX) * scale + 4)}px`,
                    height: `${Math.max(12, (maxY - minY) * scale + 2)}px`,
                  }}
                />
              );
            })}
        </>
      ) : (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#94a3b8",
            fontSize: "0.85rem",
          }}
        >
          译文第 {pageNumber} 页
        </div>
      )}
    </div>
  );
});

export const TranslatedPdfPane = forwardRef<TranslatedPdfPaneHandle, TranslatedPdfPaneProps>(
  function TranslatedPdfPane(
    {
      paper,
      chapters,
      activeChapterId,
      paragraphs,
      currentPage,
      scale,
      providerSettings,
      llmDisabled = false,
      llmLocked = false,
      readingOrder,
      reparsingPaper,
      translateEngine,
      menuOpen,
      onCloseMenu,
      onChangeTranslateEngine,
      onReparsePaper,
      onEnsureLlmUnlocked,
      onHandleLlmApiError,
      onLlmTokenExpired,
      onEnsureMtConsent,
      withCloudConsent,
      onSyncScrollTop,
      getLeaderScrollTop,
      onAnnounce,
      onClose,
    },
    ref
  ): React.ReactElement {
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);
    const externalSyncUntilRef = useRef<number>(0);
    const lastExternalTopRef = useRef<number>(-1);
    const syncRafRef = useRef<number | null>(null);
    const pendingExternalTopRef = useRef<number | null>(null);
    const translationFetchSeqRef = useRef<number>(0);
    const prevEngineRef = useRef<TranslateEngine>(translateEngine);

    const [pdfVersion, setPdfVersion] = useState<number>(1);
    const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
    const [pdfLoading, setPdfLoading] = useState<boolean>(false);
    const [pageDims, setPageDims] = useState({ width: DEFAULT_PAGE_W, height: DEFAULT_PAGE_H });

    const [selectedChapterId, setSelectedChapterId] = useState<string>(
      activeChapterId ?? chapters[0]?.id ?? ""
    );
    const [selectedOrder, setSelectedOrder] = useState<ReadingOrder>(readingOrder);

    const [translationMap, setTranslationMap] = useState<Map<string, BilingualParagraphItem>>(
      () => new Map()
    );
    const [glossary, setGlossary] = useState<GlossaryTerm[]>([]);
    const [showGlossary, setShowGlossary] = useState<boolean>(false);
    const [termEnInput, setTermEnInput] = useState<string>("");
    const [termZhInput, setTermZhInput] = useState<string>("");
    const [glossaryError, setGlossaryError] = useState<string | null>(null);

    const [activeJob, setActiveJob] = useState<JobObject | null>(null);
    const [statusError, setStatusError] = useState<string | null>(null);
    const [paperConfirmPreview, setPaperConfirmPreview] = useState<TranslatePreview | null>(null);
    const [extraCloudConfirmPreview, setExtraCloudConfirmPreview] =
      useState<TranslatePreview | null>(null);

    // Inline edit modal state when clicking a paragraph on the translated PDF
    const [editingPara, setEditingPara] = useState<ParagraphItem | null>(null);
    const [editDraft, setEditDraft] = useState<string>("");
    const [savingEdit, setSavingEdit] = useState<boolean>(false);
    const [editError, setEditError] = useState<string | null>(null);

    useEffect(() => {
      setSelectedOrder(readingOrder);
    }, [readingOrder]);

    useEffect(() => {
      if (activeChapterId && chapters.some((c) => c.id === activeChapterId)) {
        setSelectedChapterId(activeChapterId);
      } else if (!selectedChapterId && chapters[0]) {
        setSelectedChapterId(chapters[0].id);
      }
    }, [activeChapterId, chapters, selectedChapterId]);

    // Close dropdown on Escape or outside click
    useEffect(() => {
      if (!menuOpen) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") onCloseMenu();
      };
      const onDown = (e: MouseEvent) => {
        const tgt = e.target as HTMLElement | null;
        if (!tgt) return;
        if (menuRef.current?.contains(tgt)) return;
        if (tgt.closest('[data-testid="pb-translated-pdf-menu-btn"]')) return;
        onCloseMenu();
      };
      window.addEventListener("keydown", onKey);
      window.addEventListener("mousedown", onDown);
      return () => {
        window.removeEventListener("keydown", onKey);
        window.removeEventListener("mousedown", onDown);
      };
    }, [menuOpen, onCloseMenu]);

    useEffect(() => {
      return () => {
        if (syncRafRef.current !== null) window.cancelAnimationFrame(syncRafRef.current);
      };
    }, []);

    const syncScrollTop = useCallback((nextTop: number) => {
      pendingExternalTopRef.current = nextTop;
      if (syncRafRef.current !== null) return;
      syncRafRef.current = window.requestAnimationFrame(() => {
        syncRafRef.current = null;
        const target = pendingExternalTopRef.current;
        const el = scrollRef.current;
        if (target === null || !el) return;
        if (Math.abs(el.scrollTop - target) < 1) return;
        externalSyncUntilRef.current = performance.now() + 90;
        lastExternalTopRef.current = target;
        el.scrollTop = target;
      });
    }, []);

    useImperativeHandle(ref, () => ({ syncScrollTop }), [syncScrollTop]);

    const refreshTranslationMap = useCallback(async () => {
      const seq = ++translationFetchSeqRef.current;
      try {
        const items = await listTranslationsApi(paper.id, undefined, translateEngine);
        if (translationFetchSeqRef.current !== seq) return;
        const map = new Map<string, BilingualParagraphItem>();
        for (const it of items) {
          map.set(it.paragraph_id, it);
        }
        setTranslationMap(map);
      } catch {
        // ignore transient error
      }
    }, [paper.id, translateEngine]);

    // Clear stale edits/previews/map and bump PDF version immediately when translation engine switches
    useEffect(() => {
      if (prevEngineRef.current !== translateEngine) {
        prevEngineRef.current = translateEngine;
        setTranslationMap(new Map());
        setEditingPara(null);
        setEditDraft("");
        setEditError(null);
        setPaperConfirmPreview(null);
        setExtraCloudConfirmPreview(null);
        setStatusError(null);
        setPdfVersion((v) => v + 1);
      }
    }, [translateEngine]);

    const refreshGlossary = useCallback(async () => {
      try {
        const terms = await listGlossaryApi(paper.id);
        setGlossary(terms);
      } catch {
        // ignore transient error
      }
    }, [paper.id]);

    useEffect(() => {
      void refreshTranslationMap();
      void refreshGlossary();
    }, [refreshTranslationMap, refreshGlossary, chapters]);

    // Load generated Chinese-replaced PDF via PDF.js whenever paper, engine, or pdfVersion changes
    useEffect(() => {
      if (paper.file_missing) {
        return;
      }
      let cancelled = false;
      setPdfLoading(true);
      const url = getTranslatedPdfUrl(paper.id, pdfVersion, false, translateEngine);
      const loadingTask = getDocument({
        url,
        cMapUrl: "/pdfjs/cmaps/",
        cMapPacked: true,
        standardFontDataUrl: "/pdfjs/standard_fonts/",
      });

      loadingTask.promise
        .then(async (doc) => {
          if (cancelled) {
            await doc.destroy();
            return;
          }
          const p1 = await doc.getPage(1);
          const vp = p1.getViewport({ scale: 1.0 });
          setPageDims({
            width: vp.width || DEFAULT_PAGE_W,
            height: vp.height || DEFAULT_PAGE_H,
          });
          setPdfDoc((prev) => {
            if (prev && prev !== doc) {
              void prev.destroy();
            }
            return doc;
          });
          setPdfLoading(false);
          if (getLeaderScrollTop) {
            const targetTop = getLeaderScrollTop();
            window.requestAnimationFrame(() => {
              syncScrollTop(targetTop);
            });
          }
        })
        .catch(() => {
          if (!cancelled) setPdfLoading(false);
        });

      return () => {
        cancelled = true;
        void loadingTask.destroy();
      };
    }, [paper.id, paper.file_missing, pdfVersion, translateEngine, getLeaderScrollTop, syncScrollTop]);

    // Poll active batch translate job and refresh generated Chinese PDF progressively & on completion
    const activeJobId =
      activeJob && (activeJob.status === "queued" || activeJob.status === "running")
        ? activeJob.id
        : null;
    useEffect(() => {
      if (!activeJobId) {
        return;
      }
      let lastSeenProgress = -1;
      let lastPdfRefreshProgress = 0;
      const timer = window.setInterval(async () => {
        try {
          const latest = await getJob(activeJobId);
          setActiveJob(latest);
          const curProg = latest.progress_current ?? 0;
          const isTerminal =
            latest.status === "succeeded" ||
            latest.status === "cancelled" ||
            latest.status === "failed";
          if (curProg !== lastSeenProgress || isTerminal) {
            lastSeenProgress = curProg;
            await refreshTranslationMap();
          }
          if (isTerminal) {
            setPdfVersion((v) => v + 1);
            if (latest.status === "succeeded") {
              onAnnounce("译文 PDF 已更新");
            } else if (latest.status === "cancelled") {
              onAnnounce(latest.progress_text || "翻译任务已取消");
            } else {
              if (latest.error?.code === "LLM_PASSWORD_REQUIRED") {
                onLlmTokenExpired?.(latest.error.message);
              }
              onAnnounce(latest.error?.message || "翻译失败");
            }
          } else if (curProg - lastPdfRefreshProgress >= 8) {
            lastPdfRefreshProgress = curProg;
            setPdfVersion((v) => v + 1);
          }
        } catch {
          // retry next tick
        }
      }, 450);
      return () => window.clearInterval(timer);
    }, [activeJobId, refreshTranslationMap, onAnnounce, onLlmTokenExpired]);

    const paragraphsByPage = useMemo(() => {
      const map = new Map<number, ParagraphItem[]>();
      for (const p of paragraphs) {
        const pages = new Set<number>([p.page]);
        for (const bb of p.bboxes) pages.add(getBboxPage(bb, p.page));
        for (const pg of pages) {
          const list = map.get(pg);
          if (list) list.push(p);
          else map.set(pg, [p]);
        }
      }
      return map;
    }, [paragraphs]);

    const translatedCount = useMemo(() => {
      let n = 0;
      translationMap.forEach((item) => {
        if (item.translation?.text) n += 1;
      });
      return n;
    }, [translationMap]);

    const nonRefCount = useMemo(
      () => paragraphs.filter((p) => p.kind !== "reference").length,
      [paragraphs]
    );

    const aiNotReady = llmDisabled || (providerSettings ? !providerSettings.configured : false);
    const translateActionDisabled = translateEngine === "ai" && aiNotReady;

    const handleTranslateCurrentChapter = async () => {
      const chId = selectedChapterId || activeChapterId || chapters[0]?.id;
      if (!chId) {
        setStatusError("当前没有可翻译的章节。");
        return;
      }
      setStatusError(null);
      onCloseMenu();
      if (translateEngine === "ai" && aiNotReady) {
        setStatusError("当前未启用大模型，无法使用 AI 翻译，请切换到「默认翻译系统」。");
        return;
      }
      try {
        if (translateEngine === "ai" && onEnsureLlmUnlocked) {
          const ok = await onEnsureLlmUnlocked("AI 章节翻译受密码保护，请先解锁模型访问。");
          if (!ok) return;
        }
        const isMock = providerSettings?.name === "mock";
        const dispatch = async (mtConsent = false) => {
          try {
            const { job_id } = await translateChapterApi(
              paper.id,
              chId,
              false,
              translateEngine,
              mtConsent
            );
            const job = await getJob(job_id);
            setActiveJob(job);
            if (job.status === "succeeded") {
              await refreshTranslationMap();
              setPdfVersion((v) => v + 1);
            }
          } catch (err) {
            if (translateEngine === "ai" && onHandleLlmApiError?.(err) === "password_required") {
              setStatusError("访问令牌已过期或未解锁，请重新输入密码解锁。");
              return;
            }
            setStatusError(err instanceof Error ? err.message : "启动章节翻译失败。");
          }
        };
        if (translateEngine === "ai") {
          const preview = await getTranslatePreviewApi(paper.id, "chapter", chId, "ai");
          await withCloudConsent(
            preview.scope_label,
            preview.paragraph_count,
            preview.char_count,
            () => dispatch(false),
            () => dispatch(false)
          );
        } else if (!isMock && onEnsureMtConsent) {
          const preview = await getTranslatePreviewApi(paper.id, "chapter", chId, "default");
          const ok = await onEnsureMtConsent(
            preview.scope_label,
            preview.paragraph_count,
            preview.char_count
          );
          if (!ok) return;
          await dispatch(true);
        } else {
          await dispatch(false);
        }
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : "启动章节翻译失败。");
      }
    };

    const handleClickPaperTranslate = async () => {
      setStatusError(null);
      onCloseMenu();
      if (translateEngine === "ai" && aiNotReady) {
        setStatusError("当前未启用大模型，无法使用 AI 翻译，请切换到「默认翻译系统」。");
        return;
      }
      try {
        const preview = await getTranslatePreviewApi(
          paper.id,
          "paper",
          undefined,
          translateEngine
        );
        setPaperConfirmPreview(preview);
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : "获取全文翻译统计失败。");
      }
    };

    const dispatchPaperTranslate = async (preview: TranslatePreview) => {
      if (translateEngine === "ai" && onEnsureLlmUnlocked) {
        const ok = await onEnsureLlmUnlocked("AI 全文翻译受密码保护，请先解锁模型访问。");
        if (!ok) return;
      }
      const isMock = providerSettings?.name === "mock";
      const dispatch = async (mtConsent = false) => {
        try {
          const { job_id } = await translatePaperApi(paper.id, false, translateEngine, mtConsent);
          const job = await getJob(job_id);
          setActiveJob(job);
          if (job.status === "succeeded") {
            await refreshTranslationMap();
            setPdfVersion((v) => v + 1);
          }
        } catch (err) {
          if (translateEngine === "ai" && onHandleLlmApiError?.(err) === "password_required") {
            setStatusError("访问令牌已过期或未解锁，请重新输入密码解锁。");
            return;
          }
          setStatusError(err instanceof Error ? err.message : "启动全文翻译失败。");
        }
      };
      if (translateEngine === "ai") {
        await withCloudConsent(
          preview.scope_label,
          preview.paragraph_count,
          preview.char_count,
          () => dispatch(false),
          () => dispatch(false)
        );
      } else if (!isMock && onEnsureMtConsent) {
        const ok = await onEnsureMtConsent(
          preview.scope_label,
          preview.paragraph_count,
          preview.char_count
        );
        if (!ok) return;
        await dispatch(true);
      } else {
        await dispatch(false);
      }
    };

    const handleAddGlossary = async (e: React.FormEvent) => {
      e.preventDefault();
      setGlossaryError(null);
      const en = termEnInput.trim();
      const zh = termZhInput.trim();
      if (!en || !zh) {
        setGlossaryError("请填写英文术语和中文目标译法。");
        return;
      }
      try {
        await createGlossaryTermApi(paper.id, { term_en: en, term_zh: zh });
        setTermEnInput("");
        setTermZhInput("");
        await refreshGlossary();
        onAnnounce(`已保存术语：${en} → ${zh}`);
      } catch (err) {
        setGlossaryError(err instanceof Error ? err.message : "保存术语失败。");
      }
    };

    const handleDeleteGlossary = async (termId: string) => {
      try {
        await deleteGlossaryTermApi(termId);
        await refreshGlossary();
        onAnnounce("已删除术语");
      } catch {
        setGlossaryError("删除术语失败。");
      }
    };

    const handleOpenEditPara = useCallback(
      (para: ParagraphItem) => {
        const existing = translationMap.get(para.id)?.translation?.text ?? "";
        setEditingPara(para);
        setEditDraft(existing);
        setEditError(null);
      },
      [translationMap]
    );

    const handleSaveEditedTranslation = async () => {
      if (!editingPara) return;
      const trimmed = editDraft.trim();
      if (!trimmed) {
        setEditError("译文内容不能为空。");
        return;
      }
      setSavingEdit(true);
      setEditError(null);
      try {
        await updateTranslationApi(paper.id, editingPara.id, trimmed, translateEngine);
        await refreshTranslationMap();
        setPdfVersion((v) => v + 1);
        setEditingPara(null);
        onAnnounce("译文已修改并更新到译文 PDF");
      } catch (err) {
        setEditError(err instanceof Error ? err.message : "保存译文修改失败。");
      } finally {
        setSavingEdit(false);
      }
    };

    const handleRetranslateEditingPara = async () => {
      if (!editingPara) return;
      setEditError(null);
      if (translateEngine === "ai" && aiNotReady) {
        setEditError("当前未启用大模型，无法使用 AI 重译，请切换到「默认翻译系统」。");
        return;
      }
      if (translateEngine === "ai" && onEnsureLlmUnlocked) {
        const ok = await onEnsureLlmUnlocked("AI 单段重译受密码保护，请先解锁模型访问。");
        if (!ok) return;
      }
      const targetPara = editingPara;
      const isMock = providerSettings?.name === "mock";
      const dispatch = async (mtConsent = false) => {
        try {
          const { job_id } = await translateParagraphApi(
            paper.id,
            targetPara.id,
            translateEngine,
            mtConsent
          );
          const job = await getJob(job_id);
          setActiveJob(job);
          if (job.status === "succeeded") {
            await refreshTranslationMap();
            setPdfVersion((v) => v + 1);
            const items = await listTranslationsApi(paper.id, undefined, translateEngine);
            const found = items.find((i) => i.paragraph_id === targetPara.id);
            if (found?.translation?.text) {
              setEditDraft(found.translation.text);
            }
          }
        } catch (err) {
          if (translateEngine === "ai" && onHandleLlmApiError?.(err) === "password_required") {
            setEditError("访问令牌已过期或未解锁，请重新输入密码解锁。");
            return;
          }
          setEditError(err instanceof Error ? err.message : "单段重译失败。");
        }
      };
      if (translateEngine === "ai") {
        await withCloudConsent(
          `单段重译 · 第 ${targetPara.page} 页`,
          1,
          targetPara.text.length,
          () => dispatch(false),
          () => dispatch(false)
        );
      } else if (!isMock && onEnsureMtConsent) {
        const ok = await onEnsureMtConsent(
          `单段重译 · 第 ${targetPara.page} 页`,
          1,
          targetPara.text.length
        );
        if (!ok) return;
        await dispatch(true);
      } else {
        await dispatch(false);
      }
    };

    // Sync editDraft when a single-paragraph retranslate job finishes while dialog stays open
    const editingItem = editingPara ? translationMap.get(editingPara.id) ?? null : null;
    useEffect(() => {
      if (editingPara && activeJob?.status === "succeeded" && editingItem?.translation?.text) {
        setEditDraft(editingItem.translation.text);
      }
    }, [editingPara, activeJob?.status, editingItem?.translation?.text]);

    return (
      <section
        aria-label="中文译文 PDF 区域"
        data-testid="pb-translated-pdf-pane"
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: "var(--pb-bg)",
          borderLeft: "1px solid var(--pb-border-light)",
          position: "relative",
        }}
      >
        {/* Dropdown action menu anchored at top-right (0px layout offset so PDFs stay 100% aligned!) */}
        {menuOpen && (
          <div
            ref={menuRef}
            role="region"
            aria-label="译文 PDF 操作菜单"
            data-testid="pb-translated-pdf-menu"
            style={{
              position: "absolute",
              top: "8px",
              right: "12px",
              zIndex: 50,
              width: "min(330px, calc(100% - 24px))",
              maxHeight: "calc(100% - 24px)",
              overflowY: "auto",
              background: "var(--pb-surface)",
              border: "1px solid var(--pb-border)",
              borderRadius: "10px",
              boxShadow: "0 10px 28px rgba(15, 23, 42, 0.18)",
              padding: "12px",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
              <span style={{ fontSize: "0.78rem", color: "var(--pb-text-muted)" }}>
                已译 <strong style={{ color: "var(--pb-text)" }}>{translatedCount}/{nonRefCount}</strong> 段 · 点击译文段落可修改
              </span>
              <button
                type="button"
                aria-label="关闭操作菜单"
                onClick={onCloseMenu}
                style={{
                  minHeight: "24px",
                  minWidth: "24px",
                  border: "none",
                  background: "transparent",
                  color: "var(--pb-text-muted)",
                  cursor: "pointer",
                }}
              >
                ×
              </button>
            </div>

            {/* Chapter selector */}
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <label
                htmlFor="pb-tr-chapter-select"
                style={{ fontSize: "0.76rem", color: "var(--pb-text-muted)", whiteSpace: "nowrap" }}
              >
                目标章节
              </label>
              <select
                id="pb-tr-chapter-select"
                data-testid="pb-tr-chapter-select"
                value={selectedChapterId}
                onChange={(e) => setSelectedChapterId(e.target.value)}
                style={{
                  flex: 1,
                  minHeight: "28px",
                  padding: "2px 6px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontSize: "0.78rem",
                }}
              >
                {chapters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}（p{c.page_start}–{c.page_end}）
                  </option>
                ))}
              </select>
            </div>

            {/* Primary actions: Translate chapter, Translate paper, Download PDF */}
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
              <button
                type="button"
                data-testid="pb-translate-chapter-btn"
                disabled={translateActionDisabled || paper.file_missing}
                onClick={() => void handleTranslateCurrentChapter()}
                style={{
                  flex: 1,
                  minWidth: "96px",
                  minHeight: "30px",
                  padding: "4px 10px",
                  borderRadius: "6px",
                  border: "none",
                  background:
                    translateActionDisabled || paper.file_missing
                      ? "var(--pb-border-light)"
                      : "var(--pb-accent)",
                  color:
                    translateActionDisabled || paper.file_missing
                      ? "var(--pb-text-muted)"
                      : "var(--pb-accent-contrast)",
                  fontWeight: 600,
                  fontSize: "0.78rem",
                  cursor: translateActionDisabled || paper.file_missing ? "not-allowed" : "pointer",
                }}
              >
                翻译当前章节
              </button>
              <button
                type="button"
                data-testid="pb-translate-paper-btn"
                disabled={translateActionDisabled || paper.file_missing}
                onClick={() => void handleClickPaperTranslate()}
                style={{
                  minHeight: "30px",
                  padding: "4px 10px",
                  borderRadius: "6px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: translateActionDisabled ? "var(--pb-text-muted)" : "var(--pb-text)",
                  fontSize: "0.78rem",
                  cursor: translateActionDisabled || paper.file_missing ? "not-allowed" : "pointer",
                }}
              >
                翻译全文
              </button>
              {!paper.file_missing && (
                <a
                  href={getTranslatedPdfUrl(paper.id, pdfVersion, true, translateEngine)}
                  download
                  data-testid="pb-download-translated-pdf"
                  onClick={onCloseMenu}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    minHeight: "30px",
                    padding: "4px 10px",
                    borderRadius: "6px",
                    border: "1px solid var(--pb-border-light)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    textDecoration: "none",
                    fontSize: "0.78rem",
                  }}
                >
                  下载 PDF
                </a>
              )}
            </div>

            {/* Translation engine */}
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <label
                  htmlFor="pb-tr-engine-select"
                  style={{ fontSize: "0.76rem", color: "var(--pb-text-muted)", whiteSpace: "nowrap" }}
                >
                  翻译引擎
                </label>
                <select
                  id="pb-tr-engine-select"
                  data-testid="pb-tr-engine-select"
                  value={translateEngine}
                  onChange={(e) => onChangeTranslateEngine(e.target.value as TranslateEngine)}
                  style={{
                    flex: 1,
                    minHeight: "28px",
                    padding: "2px 6px",
                    borderRadius: "5px",
                    border: "1px solid var(--pb-border-light)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    fontSize: "0.76rem",
                  }}
                >
                  <option value="default">默认翻译系统</option>
                  <option value="ai">AI 大模型翻译</option>
                </select>
              </div>
              <div
                data-testid="pb-tr-engine-hint"
                style={{
                  fontSize: "0.72rem",
                  color:
                    translateEngine === "ai" && (aiNotReady || llmLocked)
                      ? "var(--pb-warn)"
                      : "var(--pb-text-muted)",
                  lineHeight: 1.4,
                }}
              >
                {translateEngine === "default"
                  ? "仅使用非大模型机器翻译，失败时不会隐式回退大模型。"
                  : aiNotReady
                    ? "当前服务端未启用大模型，请切换为「默认翻译系统」。"
                    : llmLocked
                      ? "AI 翻译受密码保护，启动翻译时将提示输入密码解锁。"
                      : "将调用已配置的 AI 大模型翻译并校验术语表。"}
              </div>
            </div>

            {/* Reading order & reparse */}
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <label
                htmlFor="pb-tr-order-select"
                style={{ fontSize: "0.76rem", color: "var(--pb-text-muted)", whiteSpace: "nowrap" }}
              >
                解析顺序
              </label>
              <select
                id="pb-tr-order-select"
                value={selectedOrder}
                onChange={(e) => setSelectedOrder(e.target.value as ReadingOrder)}
                style={{
                  flex: 1,
                  minHeight: "28px",
                  padding: "2px 6px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontSize: "0.76rem",
                }}
              >
                <option value="auto">智能分栏（自动）</option>
                <option value="top_to_bottom">从上到下</option>
                <option value="left_to_right">从左到右</option>
              </select>
              <button
                type="button"
                disabled={reparsingPaper || paper.file_missing}
                onClick={() => {
                  onCloseMenu();
                  void onReparsePaper(selectedOrder);
                }}
                style={{
                  minHeight: "28px",
                  padding: "2px 8px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-border-light)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontSize: "0.75rem",
                  cursor: reparsingPaper ? "wait" : "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                {reparsingPaper ? "解析中…" : "重新解析"}
              </button>
            </div>

            {/* Glossary toggle & inline panel */}
            <div style={{ borderTop: "1px solid var(--pb-border-subtle)", paddingTop: "8px", display: "flex", flexDirection: "column", gap: "6px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                <button
                  type="button"
                  data-testid="pb-toggle-glossary-btn"
                  aria-expanded={showGlossary}
                  onClick={() => setShowGlossary((v) => !v)}
                  style={{
                    minHeight: "28px",
                    padding: "2px 9px",
                    borderRadius: "5px",
                    border: "1px solid var(--pb-border-light)",
                    background: showGlossary ? "var(--pb-ai-bg)" : "var(--pb-surface)",
                    color: showGlossary ? "var(--pb-accent)" : "var(--pb-text)",
                    fontSize: "0.76rem",
                    cursor: "pointer",
                  }}
                >
                  术语表 ({glossary.length}) {showGlossary ? "▴" : "▾"}
                </button>
                <button
                  type="button"
                  data-testid="pb-close-translated-pdf-btn"
                  onClick={() => {
                    onCloseMenu();
                    onClose();
                  }}
                  style={{
                    minHeight: "28px",
                    padding: "2px 9px",
                    borderRadius: "5px",
                    border: "1px solid var(--pb-border-light)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text-muted)",
                    fontSize: "0.76rem",
                    cursor: "pointer",
                  }}
                >
                  关闭译文 PDF
                </button>
              </div>

              {showGlossary && (
                <div
                  data-testid="pb-glossary-panel"
                  style={{
                    padding: "8px",
                    borderRadius: "6px",
                    border: "1px solid var(--pb-border-light)",
                    background: "var(--pb-surface-subtle)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                  }}
                >
                  <form onSubmit={(e) => void handleAddGlossary(e)} style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                    <input
                      type="text"
                      data-testid="pb-glossary-en-input"
                      aria-label="英文术语"
                      placeholder="英文术语"
                      value={termEnInput}
                      onChange={(e) => setTermEnInput(e.target.value)}
                      style={{
                        flex: 1,
                        minWidth: "90px",
                        minHeight: "28px",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        border: "1px solid var(--pb-border-light)",
                        background: "var(--pb-surface)",
                        color: "var(--pb-text)",
                        fontSize: "0.76rem",
                      }}
                    />
                    <input
                      type="text"
                      data-testid="pb-glossary-zh-input"
                      aria-label="中文目标译法"
                      placeholder="中文译法"
                      value={termZhInput}
                      onChange={(e) => setTermZhInput(e.target.value)}
                      style={{
                        flex: 1,
                        minWidth: "84px",
                        minHeight: "28px",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        border: "1px solid var(--pb-border-light)",
                        background: "var(--pb-surface)",
                        color: "var(--pb-text)",
                        fontSize: "0.76rem",
                      }}
                    />
                    <button
                      type="submit"
                      data-testid="pb-glossary-save-btn"
                      style={{
                        minHeight: "28px",
                        padding: "2px 9px",
                        borderRadius: "4px",
                        border: "none",
                        background: "var(--pb-accent)",
                        color: "var(--pb-accent-contrast)",
                        fontWeight: 600,
                        fontSize: "0.75rem",
                        cursor: "pointer",
                      }}
                    >
                      保存
                    </button>
                  </form>
                  {glossaryError && (
                    <div role="alert" style={{ fontSize: "0.74rem", color: "var(--pb-danger)" }}>
                      {glossaryError}
                    </div>
                  )}
                  {glossary.length === 0 ? (
                    <div style={{ fontSize: "0.74rem", color: "var(--pb-text-muted)" }}>
                      暂无术语，添加后将在翻译与校验时统一译法。
                    </div>
                  ) : (
                    <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: "4px" }}>
                      {glossary.map((g) => (
                        <li
                          key={g.id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "6px",
                            fontSize: "0.76rem",
                            padding: "3px 6px",
                            borderRadius: "4px",
                            background: "var(--pb-surface)",
                          }}
                        >
                          <span>
                            <strong>{g.term_en}</strong> → {g.term_zh}
                          </span>
                          <button
                            type="button"
                            aria-label={`删除术语 ${g.term_en}`}
                            onClick={() => void handleDeleteGlossary(g.id)}
                            style={{
                              minHeight: "22px",
                              minWidth: "22px",
                              border: "none",
                              background: "transparent",
                              color: "var(--pb-danger)",
                              cursor: "pointer",
                            }}
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Floating status / batch progress pill (position: absolute -> 0px vertical shift!) */}
        {statusError && (
          <div
            role="alert"
            style={{
              position: "absolute",
              top: "10px",
              left: "50%",
              transform: "translateX(-50%)",
              zIndex: 36,
              padding: "6px 12px",
              borderRadius: "8px",
              background: "var(--pb-danger-bg)",
              color: "var(--pb-danger)",
              border: "1px solid var(--pb-danger)",
              boxShadow: "var(--pb-shadow-md)",
              fontSize: "0.78rem",
              display: "flex",
              alignItems: "center",
              gap: "8px",
            }}
          >
            <span>{statusError}</span>
            <button
              type="button"
              aria-label="关闭错误提示"
              onClick={() => setStatusError(null)}
              style={{ border: "none", background: "transparent", color: "inherit", cursor: "pointer" }}
            >
              ×
            </button>
          </div>
        )}

        {activeJob && (
          <div
            data-testid="pb-batch-translate-job"
            data-job-status={activeJob.status}
            style={{
              position: "absolute",
              top: "10px",
              left: "50%",
              transform: "translateX(-50%)",
              zIndex: 35,
              maxWidth: "calc(100% - 28px)",
              padding: "6px 12px",
              borderRadius: "999px",
              background: "var(--pb-surface)",
              border: "1px solid var(--pb-border)",
              boxShadow: "0 4px 14px rgba(15, 23, 42, 0.14)",
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              fontSize: "0.78rem",
            }}
          >
            <span>
              {activeJob.status === "succeeded"
                ? "译文 PDF 已更新"
                : activeJob.status === "failed"
                  ? activeJob.error?.message || "翻译失败"
                  : activeJob.progress_text || "正在翻译并生成译文 PDF…"}
            </span>
            {(activeJob.status === "queued" || activeJob.status === "running") ? (
              <button
                type="button"
                data-testid="pb-cancel-translate-job-btn"
                onClick={async () => {
                  try {
                    const updated = await cancelJob(activeJob.id);
                    setActiveJob(updated);
                    await refreshTranslationMap();
                    setPdfVersion((v) => v + 1);
                  } catch {
                    // ignore
                  }
                }}
                style={{
                  minHeight: "24px",
                  padding: "1px 8px",
                  borderRadius: "999px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface-subtle)",
                  color: "var(--pb-text)",
                  fontSize: "0.74rem",
                  cursor: "pointer",
                }}
              >
                取消
              </button>
            ) : (
              <button
                type="button"
                aria-label="关闭翻译状态提示"
                onClick={() => setActiveJob(null)}
                style={{
                  minHeight: "22px",
                  minWidth: "22px",
                  border: "none",
                  background: "transparent",
                  color: "var(--pb-text-muted)",
                  cursor: "pointer",
                }}
              >
                ×
              </button>
            )}
          </div>
        )}

        {/* Side-by-side Chinese-replaced PDF scroll area (matches Reader.tsx padding & top=0 identically!) */}
        <div
          ref={scrollRef}
          data-testid="pb-translated-pdf-scroll"
          onScroll={() => {
            const el = scrollRef.current;
            if (!el) return;
            const nowMs = performance.now();
            if (
              nowMs < externalSyncUntilRef.current ||
              (lastExternalTopRef.current >= 0 && Math.abs(el.scrollTop - lastExternalTopRef.current) <= 2)
            ) {
              return;
            }
            lastExternalTopRef.current = -1;
            onSyncScrollTop(el.scrollTop);
          }}
          style={{
            flex: 1,
            minHeight: 0,
            overflow: "auto",
            padding: "16px 12px 48px",
            background: "var(--pb-bg)",
            position: "relative",
            willChange: "scroll-position",
          }}
        >
          {paper.file_missing ? (
            <div style={{ padding: "40px", textAlign: "center", color: "var(--pb-text-muted)" }}>
              原始 PDF 文件已丢失，无法生成译文 PDF。
            </div>
          ) : !pdfDoc ? (
            <div style={{ padding: "40px", textAlign: "center", color: "var(--pb-text-muted)" }}>
              {pdfLoading ? "正在生成中文译文 PDF…" : "正在加载译文 PDF…"}
            </div>
          ) : (
            Array.from({ length: paper.page_count }, (_, idx) => {
              const pageNum = idx + 1;
              const isNear = Math.abs(pageNum - currentPage) <= 2;
              return (
                <TranslatedPageSlot
                  key={`tr-pg-${pageNum}`}
                  pdfDoc={pdfDoc}
                  pageNumber={pageNum}
                  scale={scale}
                  baseWidth={pageDims.width}
                  baseHeight={pageDims.height}
                  isNearViewport={isNear}
                  pageParagraphs={paragraphsByPage.get(pageNum) ?? EMPTY_PARAGRAPHS}
                  translationMap={translationMap}
                  editingParaId={editingPara?.id ?? null}
                  onClickParagraph={handleOpenEditPara}
                />
              );
            })
          )}
        </div>

        {/* Inline Translation Editor Overlay (edit any paragraph directly on the Translated PDF!) */}
        {editingPara && (
          <div
            role="dialog"
            aria-label="修改中文译文"
            data-testid="pb-edit-translation-dialog"
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditingPara(null);
            }}
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(15, 23, 42, 0.35)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "16px",
              zIndex: 45,
            }}
          >
            <div
              style={{
                width: "min(520px, 96%)",
                maxHeight: "84%",
                overflowY: "auto",
                background: "var(--pb-surface)",
                border: "1px solid var(--pb-border)",
                borderRadius: "10px",
                boxShadow: "var(--pb-shadow-md)",
                padding: "14px 16px",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                  <strong style={{ fontSize: "0.92rem" }}>
                    修改第 {editingPara.page} 页段落译文
                  </strong>
                  {editingPara.has_formula && (
                    <span
                      style={{
                        fontSize: "0.72rem",
                        padding: "1px 6px",
                        borderRadius: "999px",
                        background: "var(--pb-warn-bg)",
                        color: "var(--pb-warn)",
                        fontWeight: 600,
                      }}
                    >
                      ∑ 公式提示
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="关闭译文编辑"
                  onClick={() => setEditingPara(null)}
                  style={{
                    minHeight: "26px",
                    minWidth: "26px",
                    border: "none",
                    background: "transparent",
                    color: "var(--pb-text-muted)",
                    cursor: "pointer",
                  }}
                >
                  ×
                </button>
              </div>

              <div
                style={{
                  padding: "8px 10px",
                  borderRadius: "6px",
                  background: "var(--pb-surface-subtle)",
                  border: "1px solid var(--pb-border-subtle)",
                  fontSize: "0.78rem",
                  lineHeight: 1.5,
                  color: "var(--pb-text-muted)",
                  maxHeight: "110px",
                  overflowY: "auto",
                  fontFamily: "var(--pb-font-serif)",
                }}
                lang="en"
              >
                {editingPara.text}
              </div>

              {editingItem?.translation && editingItem.translation.term_issues.length > 0 && (
                <div
                  data-testid={`pb-term-warning-${editingPara.id}`}
                  style={{
                    padding: "7px 10px",
                    borderRadius: "6px",
                    background: "var(--pb-warn-bg)",
                    border: "1px solid var(--pb-warn)",
                    color: "var(--pb-warn)",
                    fontSize: "0.78rem",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    flexWrap: "wrap",
                  }}
                >
                  <span>
                    ⚠ {editingItem.translation.term_issues.map((t) => t.message).join("；")}
                  </span>
                  <button
                    type="button"
                    data-testid={`pb-retranslate-para-${editingPara.id}`}
                    disabled={translateActionDisabled}
                    onClick={() => void handleRetranslateEditingPara()}
                    style={{
                      minHeight: "26px",
                      padding: "2px 9px",
                      borderRadius: "5px",
                      border: "1px solid var(--pb-warn)",
                      background: "var(--pb-surface)",
                      color: "var(--pb-text)",
                      fontSize: "0.75rem",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    按术语表重译该段
                  </button>
                </div>
              )}

              <div>
                <label
                  htmlFor="pb-pdf-edit-tr-textarea"
                  style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "4px" }}
                >
                  中文译文（保存后立即更新译文 PDF）
                </label>
                <textarea
                  id="pb-pdf-edit-tr-textarea"
                  data-testid="pb-pdf-edit-translation-input"
                  rows={5}
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  placeholder="输入或修改该段中文译文…"
                  style={{
                    width: "100%",
                    padding: "8px 10px",
                    borderRadius: "6px",
                    border: "1px solid var(--pb-border)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    lineHeight: 1.55,
                    resize: "vertical",
                  }}
                />
              </div>

              {editError && (
                <div role="alert" style={{ fontSize: "0.78rem", color: "var(--pb-danger)" }}>
                  {editError}
                </div>
              )}

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  flexWrap: "wrap",
                }}
              >
                <button
                  type="button"
                  disabled={translateActionDisabled || savingEdit}
                  onClick={() => void handleRetranslateEditingPara()}
                  style={{
                    minHeight: "30px",
                    padding: "4px 10px",
                    borderRadius: "6px",
                    border: "1px solid var(--pb-border-light)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    fontSize: "0.78rem",
                    cursor: translateActionDisabled ? "not-allowed" : "pointer",
                  }}
                >
                  重新翻译该段
                </button>
                <div style={{ display: "inline-flex", gap: "8px" }}>
                  <button
                    type="button"
                    onClick={() => setEditingPara(null)}
                    style={{
                      minHeight: "30px",
                      padding: "4px 12px",
                      borderRadius: "6px",
                      border: "1px solid var(--pb-border-light)",
                      background: "var(--pb-surface)",
                      color: "var(--pb-text)",
                      fontSize: "0.8rem",
                      cursor: "pointer",
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    data-testid="pb-pdf-save-translation-btn"
                    disabled={savingEdit}
                    onClick={() => void handleSaveEditedTranslation()}
                    style={{
                      minHeight: "30px",
                      padding: "4px 14px",
                      borderRadius: "6px",
                      border: "none",
                      background: "var(--pb-accent)",
                      color: "var(--pb-accent-contrast)",
                      fontWeight: 600,
                      fontSize: "0.8rem",
                      cursor: savingEdit ? "wait" : "pointer",
                    }}
                  >
                    {savingEdit ? "保存中…" : "保存并更新 PDF"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Step 1: Full-paper translation confirmation */}
        {paperConfirmPreview && (
          <ConfirmDialog
            testId="pb-translate-confirm-dialog"
            title="确认翻译全文"
            description={
              <div>
                <p style={{ margin: "0 0 6px" }}>
                  即将翻译全文正文（自动跳过参考文献），共计{" "}
                  <strong>{paperConfirmPreview.paragraph_count} 段</strong>、约{" "}
                  <strong>{paperConfirmPreview.char_count} 字符</strong>。
                </p>
                <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--pb-text-muted)" }}>
                  翻译完成后将自动生成并更新中文译文 PDF；运行期间可随时取消，已完成的译文会保留。
                </p>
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
                label: "继续翻译全文",
                variant: "primary",
                onClick: () => {
                  const p = paperConfirmPreview;
                  setPaperConfirmPreview(null);
                  if (translateEngine === "ai" && p.needs_extra_confirm) {
                    setExtraCloudConfirmPreview(p);
                  } else {
                    void dispatchPaperTranslate(p);
                  }
                },
              },
            ]}
          />
        )}

        {/* Step 2: Extra cloud cost confirmation */}
        {extraCloudConfirmPreview && (
          <ConfirmDialog
            testId="pb-translate-extra-confirm-dialog"
            title="云端长文本翻译二次确认"
            description={
              <p style={{ margin: 0 }}>
                本次全文翻译共{" "}
                <strong>{extraCloudConfirmPreview.char_count} 字符</strong>，已超过云端提示阈值（
                {extraCloudConfirmPreview.confirm_chars} 字符）。确认发送到云端提供方{" "}
                <strong>{providerSettings?.name ?? "云端模型"}</strong> 开始翻译吗？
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
                variant: "primary",
                onClick: () => {
                  const p = extraCloudConfirmPreview;
                  setExtraCloudConfirmPreview(null);
                  void dispatchPaperTranslate(p);
                },
              },
            ]}
          />
        )}
      </section>
    );
  }
);
