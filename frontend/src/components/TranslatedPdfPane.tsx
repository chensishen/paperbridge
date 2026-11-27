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
  getJob,
  getTranslatedPdfUrl,
  getTranslatePreviewApi,
  JobObject,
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
import { TranslationPanel } from "./TranslationPanel";

GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";

const PAGE_GAP = 16;
const DEFAULT_PAGE_W = 595;
const DEFAULT_PAGE_H = 842;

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
  readingOrder: ReadingOrder;
  reparsingPaper: boolean;
  translateEngine: TranslateEngine;
  onChangeTranslateEngine: (engine: TranslateEngine) => void;
  onReparsePaper: (order: ReadingOrder) => Promise<void>;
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
  translatedIds: Set<string>;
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
  translatedIds,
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
        boxShadow: "var(--pb-shadow-paper)",
        borderRadius: "3px",
        overflow: "hidden",
        flexShrink: 0,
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
              const isTranslated = translatedIds.has(p.id);
              const isEditing = editingParaId === p.id;
              return (
                <button
                  key={`tr-hit-${p.id}-${pageNumber}`}
                  type="button"
                  data-testid={`pb-translated-para-hit-${p.id}`}
                  aria-label={`编辑第 ${pageNumber} 页段落译文`}
                  title={isTranslated ? "点击修改该段中文译文" : "该段尚未翻译，点击可手动填写或单独翻译"}
                  onClick={() => onClickParagraph(p)}
                  className={`pb-translated-para-hit${isEditing ? " is-editing" : ""}`}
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
      readingOrder,
      reparsingPaper,
      translateEngine,
      onChangeTranslateEngine,
      onReparsePaper,
      withCloudConsent,
      onJumpToParagraph,
      onSyncScrollTop,
      getLeaderScrollTop,
      onAnnounce,
      onClose,
    },
    ref
  ): React.ReactElement {
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const externalSyncRef = useRef<boolean>(false);

    const [viewMode, setViewMode] = useState<"pdf" | "list">("pdf");
    const [pdfVersion, setPdfVersion] = useState<number>(1);
    const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
    const [pdfLoading, setPdfLoading] = useState<boolean>(false);
    const [pageDims, setPageDims] = useState({ width: DEFAULT_PAGE_W, height: DEFAULT_PAGE_H });

    const [translationMap, setTranslationMap] = useState<Map<string, BilingualParagraphItem>>(
      () => new Map()
    );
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

    const syncScrollTop = useCallback((nextTop: number) => {
      const el = scrollRef.current;
      if (!el) return;
      if (Math.abs(el.scrollTop - nextTop) < 1) return;
      externalSyncRef.current = true;
      el.scrollTop = nextTop;
      window.requestAnimationFrame(() => {
        externalSyncRef.current = false;
      });
    }, []);

    useImperativeHandle(ref, () => ({ syncScrollTop }), [syncScrollTop]);

    const refreshTranslationMap = useCallback(async () => {
      try {
        const items = await listTranslationsApi(paper.id);
        const map = new Map<string, BilingualParagraphItem>();
        for (const it of items) {
          map.set(it.paragraph_id, it);
        }
        setTranslationMap(map);
      } catch {
        // ignore transient error
      }
    }, [paper.id]);

    useEffect(() => {
      void refreshTranslationMap();
    }, [refreshTranslationMap, chapters]);

    // Load generated Chinese-replaced PDF via PDF.js whenever paper or pdfVersion changes
    useEffect(() => {
      if (paper.file_missing || viewMode !== "pdf") {
        return;
      }
      let cancelled = false;
      setPdfLoading(true);
      const url = getTranslatedPdfUrl(paper.id, pdfVersion, false);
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
    }, [paper.id, paper.file_missing, pdfVersion, viewMode, getLeaderScrollTop, syncScrollTop]);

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
    }, [activeJobId, refreshTranslationMap, onAnnounce]);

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

    const translatedIds = useMemo(() => {
      const s = new Set<string>();
      translationMap.forEach((item, pid) => {
        if (item.translation?.text) s.add(pid);
      });
      return s;
    }, [translationMap]);

    const nonRefCount = useMemo(
      () => paragraphs.filter((p) => p.kind !== "reference").length,
      [paragraphs]
    );

    const providerNotReady = providerSettings ? !providerSettings.configured : false;

    const handleTranslateCurrentChapter = async () => {
      const chId = activeChapterId ?? chapters[0]?.id;
      if (!chId) {
        setStatusError("当前没有可翻译的章节。");
        return;
      }
      setStatusError(null);
      try {
        const preview = await getTranslatePreviewApi(paper.id, "chapter", chId);
        const dispatch = async () => {
          const { job_id } = await translateChapterApi(paper.id, chId, false, translateEngine);
          const job = await getJob(job_id);
          setActiveJob(job);
          if (job.status === "succeeded") {
            await refreshTranslationMap();
            setPdfVersion((v) => v + 1);
          }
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
        const preview = await getTranslatePreviewApi(paper.id, "paper");
        setPaperConfirmPreview(preview);
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : "获取全文翻译统计失败。");
      }
    };

    const dispatchPaperTranslate = async (preview: TranslatePreview) => {
      const dispatch = async () => {
        try {
          const { job_id } = await translatePaperApi(paper.id, false, translateEngine);
          const job = await getJob(job_id);
          setActiveJob(job);
          if (job.status === "succeeded") {
            await refreshTranslationMap();
            setPdfVersion((v) => v + 1);
          }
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
        await updateTranslationApi(paper.id, editingPara.id, trimmed);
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
      const targetPara = editingPara;
      const dispatch = async () => {
        try {
          const { job_id } = await translateParagraphApi(paper.id, targetPara.id, translateEngine);
          const job = await getJob(job_id);
          setActiveJob(job);
          if (job.status === "succeeded") {
            await refreshTranslationMap();
            setPdfVersion((v) => v + 1);
            const items = await listTranslationsApi(paper.id);
            const found = items.find((i) => i.paragraph_id === targetPara.id);
            if (found?.translation?.text) {
              setEditDraft(found.translation.text);
            }
          }
        } catch (err) {
          setEditError(err instanceof Error ? err.message : "单段重译失败。");
        }
      };
      await withCloudConsent(
        `单段重译 · 第 ${targetPara.page} 页`,
        1,
        targetPara.text.length,
        dispatch,
        dispatch
      );
    };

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
          background: "var(--pb-surface)",
          borderLeft: "1px solid var(--pb-border-light)",
          position: "relative",
        }}
      >
        {/* Header toolbar for independent Translated PDF */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "6px",
            flexWrap: "wrap",
            padding: "6px 10px",
            borderBottom: "1px solid var(--pb-border-light)",
            background: "var(--pb-surface)",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            <div
              role="group"
              aria-label="译文视图切换"
              style={{
                display: "inline-flex",
                padding: "2px",
                borderRadius: "6px",
                background: "var(--pb-surface-subtle)",
                border: "1px solid var(--pb-border-subtle)",
                gap: "2px",
              }}
            >
              <button
                type="button"
                data-testid="pb-tr-view-pdf"
                aria-pressed={viewMode === "pdf"}
                onClick={() => setViewMode("pdf")}
                style={{
                  minHeight: "26px",
                  padding: "2px 8px",
                  borderRadius: "5px",
                  border: "none",
                  background: viewMode === "pdf" ? "var(--pb-accent)" : "transparent",
                  color: viewMode === "pdf" ? "var(--pb-accent-contrast)" : "var(--pb-text)",
                  fontWeight: viewMode === "pdf" ? 600 : 500,
                  fontSize: "0.76rem",
                  cursor: "pointer",
                }}
              >
                译文 PDF
              </button>
              <button
                type="button"
                data-testid="pb-tr-view-list"
                aria-pressed={viewMode === "list"}
                onClick={() => setViewMode("list")}
                style={{
                  minHeight: "26px",
                  padding: "2px 8px",
                  borderRadius: "5px",
                  border: "none",
                  background: viewMode === "list" ? "var(--pb-accent)" : "transparent",
                  color: viewMode === "list" ? "var(--pb-accent-contrast)" : "var(--pb-text)",
                  fontWeight: viewMode === "list" ? 600 : 500,
                  fontSize: "0.76rem",
                  cursor: "pointer",
                }}
              >
                段落列表
              </button>
            </div>

            {viewMode === "pdf" && (
              <>
                <button
                  type="button"
                  data-testid="pb-pdf-translate-chapter-btn"
                  disabled={providerNotReady || paper.file_missing}
                  onClick={() => void handleTranslateCurrentChapter()}
                  style={{
                    minHeight: "28px",
                    padding: "3px 9px",
                    borderRadius: "5px",
                    border: "none",
                    background:
                      providerNotReady || paper.file_missing
                        ? "var(--pb-border-light)"
                        : "var(--pb-accent)",
                    color:
                      providerNotReady || paper.file_missing
                        ? "var(--pb-text-muted)"
                        : "var(--pb-accent-contrast)",
                    fontWeight: 600,
                    fontSize: "0.76rem",
                    cursor: providerNotReady || paper.file_missing ? "not-allowed" : "pointer",
                  }}
                >
                  翻译当前章节
                </button>
                <button
                  type="button"
                  data-testid="pb-pdf-translate-paper-btn"
                  disabled={providerNotReady || paper.file_missing}
                  onClick={() => void handleClickPaperTranslate()}
                  style={{
                    minHeight: "28px",
                    padding: "3px 9px",
                    borderRadius: "5px",
                    border: "1px solid var(--pb-border-light)",
                    background: "var(--pb-surface)",
                    color: providerNotReady ? "var(--pb-text-muted)" : "var(--pb-text)",
                    fontSize: "0.76rem",
                    cursor: providerNotReady || paper.file_missing ? "not-allowed" : "pointer",
                  }}
                >
                  翻译全文
                </button>
                {!paper.file_missing && (
                  <a
                    href={getTranslatedPdfUrl(paper.id, pdfVersion, true)}
                    download
                    data-testid="pb-download-translated-pdf"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      minHeight: "28px",
                      padding: "3px 9px",
                      borderRadius: "5px",
                      border: "1px solid var(--pb-border-light)",
                      background: "var(--pb-surface)",
                      color: "var(--pb-text)",
                      textDecoration: "none",
                      fontSize: "0.76rem",
                    }}
                  >
                    下载 PDF
                  </a>
                )}
              </>
            )}
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <span style={{ fontSize: "0.74rem", color: "var(--pb-text-muted)" }}>
              已译 {translatedIds.size}/{nonRefCount} 段{viewMode === "pdf" ? " · 点击段落可修改" : ""}
            </span>
            <button
              type="button"
              aria-label="关闭译文 PDF"
              onClick={onClose}
              style={{
                minHeight: "26px",
                minWidth: "26px",
                padding: "2px 6px",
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
        </div>

        {/* Status / batch progress bar in PDF view */}
        {viewMode === "pdf" && statusError && (
          <div
            role="alert"
            style={{
              padding: "6px 10px",
              background: "var(--pb-danger-soft)",
              color: "var(--pb-danger)",
              fontSize: "0.78rem",
              borderBottom: "1px solid var(--pb-danger)",
            }}
          >
            {statusError}
          </div>
        )}

        {viewMode === "pdf" &&
          activeJob &&
          (activeJob.status === "queued" || activeJob.status === "running") && (
            <div
              data-testid="pb-pdf-translate-progress"
              style={{
                padding: "6px 10px",
                background: "var(--pb-ai-bg)",
                borderBottom: "1px solid var(--pb-border-light)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
                fontSize: "0.78rem",
              }}
            >
              <span>{activeJob.progress_text || "正在翻译并生成译文 PDF…"}</span>
              <button
                type="button"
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
                  borderRadius: "4px",
                  border: "1px solid var(--pb-border)",
                  background: "var(--pb-surface)",
                  color: "var(--pb-text)",
                  fontSize: "0.74rem",
                  cursor: "pointer",
                }}
              >
                取消
              </button>
            </div>
          )}

        {/* Body: Real Chinese-replaced PDF OR Bilingual Paragraph List */}
        {viewMode === "list" ? (
          <div style={{ flex: 1, overflowY: "auto", padding: "10px 12px", minHeight: 0 }}>
            <TranslationPanel
              paperId={paper.id}
              chapters={chapters}
              activeChapterId={activeChapterId}
              providerSettings={providerSettings}
              paperFileMissing={paper.file_missing}
              readingOrder={readingOrder}
              reparsingPaper={reparsingPaper}
              translateEngine={translateEngine}
              onChangeTranslateEngine={onChangeTranslateEngine}
              onReparsePaper={onReparsePaper}
              onTranslationsUpdated={() => {
                void refreshTranslationMap();
                setPdfVersion((v) => v + 1);
              }}
              withCloudConsent={withCloudConsent}
              onJumpToParagraph={onJumpToParagraph}
              onAnnounce={onAnnounce}
            />
          </div>
        ) : (
          <div
            ref={scrollRef}
            data-testid="pb-translated-pdf-scroll"
            onScroll={() => {
              const el = scrollRef.current;
              if (!el || externalSyncRef.current) return;
              onSyncScrollTop(el.scrollTop);
            }}
            style={{
              flex: 1,
              minHeight: 0,
              overflow: "auto",
              padding: "16px 12px 48px",
              background: "var(--pb-canvas-bg)",
              position: "relative",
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
                const isNear = Math.abs(pageNum - currentPage) <= 1;
                return (
                  <TranslatedPageSlot
                    key={`tr-pg-${pageNum}`}
                    pdfDoc={pdfDoc}
                    pageNumber={pageNum}
                    scale={scale}
                    baseWidth={pageDims.width}
                    baseHeight={pageDims.height}
                    isNearViewport={isNear}
                    pageParagraphs={paragraphsByPage.get(pageNum) ?? []}
                    translatedIds={translatedIds}
                    editingParaId={editingPara?.id ?? null}
                    onClickParagraph={handleOpenEditPara}
                  />
                );
              })
            )}
          </div>
        )}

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
              zIndex: 40,
            }}
          >
            <div
              style={{
                width: "min(520px, 96%)",
                maxHeight: "82%",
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
                <strong style={{ fontSize: "0.92rem" }}>
                  修改第 {editingPara.page} 页段落译文
                </strong>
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

              <div>
                <label
                  htmlFor="pb-pdf-edit-tr-textarea"
                  style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "4px" }}
                >
                  中文译文（保存后将立即替换到译文 PDF 对应位置）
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
                <div role="alert" style={{ color: "var(--pb-danger)", fontSize: "0.78rem" }}>
                  {editError}
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <button
                  type="button"
                  data-testid="pb-pdf-retranslate-btn"
                  disabled={providerNotReady || savingEdit}
                  onClick={() => void handleRetranslateEditingPara()}
                  style={{
                    minHeight: "30px",
                    padding: "4px 10px",
                    borderRadius: "6px",
                    border: "1px solid var(--pb-border-light)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                    fontSize: "0.78rem",
                    cursor: providerNotReady ? "not-allowed" : "pointer",
                  }}
                >
                  重新翻译该段
                </button>

                <div style={{ display: "inline-flex", gap: "6px" }}>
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

        {paperConfirmPreview && (
          <ConfirmDialog
            testId="pb-translate-confirm-dialog"
            title="确认翻译全文"
            description={
              <p style={{ margin: 0 }}>
                将为 <strong>{paperConfirmPreview.scope_label}</strong> 翻译{" "}
                <strong>{paperConfirmPreview.paragraph_count} 段</strong>（约{" "}
                <strong>{paperConfirmPreview.char_count} 字符</strong>）并生成中文译文 PDF。
              </p>
            }
            onCancel={() => setPaperConfirmPreview(null)}
            actions={[
              {
                id: "cancel-paper-translate",
                label: "取消",
                variant: "secondary",
                autoFocus: true,
                onClick: () => setPaperConfirmPreview(null),
              },
              {
                id: "start-paper-translate",
                label: "开始翻译全文",
                variant: "primary",
                onClick: () => {
                  const pv = paperConfirmPreview;
                  setPaperConfirmPreview(null);
                  if (pv.needs_extra_confirm) {
                    setExtraCloudConfirmPreview(pv);
                  } else {
                    void dispatchPaperTranslate(pv);
                  }
                },
              },
            ]}
          />
        )}

        {extraCloudConfirmPreview && (
          <ConfirmDialog
            testId="pb-translate-extra-confirm-dialog"
            title="云端长文本额外确认"
            description={
              <p style={{ margin: 0 }}>
                本次全文翻译约 <strong>{extraCloudConfirmPreview.char_count} 字符</strong>，超过阈值{" "}
                <strong>{extraCloudConfirmPreview.confirm_chars} 字符</strong>，请确认继续。
              </p>
            }
            onCancel={() => setExtraCloudConfirmPreview(null)}
            actions={[
              {
                id: "cancel-extra-confirm",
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
                  const pv = extraCloudConfirmPreview;
                  setExtraCloudConfirmPreview(null);
                  void dispatchPaperTranslate(pv);
                },
              },
            ]}
          />
        )}
      </section>
    );
  }
);
