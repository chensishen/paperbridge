import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GlobalWorkerOptions, getDocument, PDFDocumentProxy, TextLayer } from "pdfjs-dist";
import {
  AnchorObject,
  checkHealthApi,
  fetchAllParagraphs,
  getPaperFileUrl,
  NoteItem,
  PaperSummary,
  ParagraphItem,
  ReadingSession,
  resolveAnchorApi,
  saveReadingSessionApi,
} from "../api/client";
import { ActiveHighlight, useAppStore } from "../store/appStore";
import {
  canonicalAlnum,
  computeSelectionUnits,
  findQuoteRectsInTextLayer,
  findSearchTermRectsInBboxes,
  PageRelativeRect,
  SelectionUnit,
  SelectionUnitCandidates,
  snapDomSelectionToQuote,
} from "../utils/selectionSnap";

GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";

const PAGE_GAP = 16;
const DEFAULT_PAGE_W = 595;
const DEFAULT_PAGE_H = 842;
const EMPTY_PARAGRAPHS: ParagraphItem[] = [];
const EMPTY_NOTES: NoteItem[] = [];
const EMPTY_BBOXES: number[][] = [];

/** Return the page number a bbox belongs to (5th element for cross-page continuations, else defaultPage). */
function getBboxPage(bb: number[], defaultPage: number): number {
  return bb.length >= 5 && Number.isFinite(bb[4]) ? Math.round(bb[4]) : defaultPage;
}

/** Return only the bboxes that lie on `targetPage`. */
function filterBboxesForPage(
  bboxes: number[][],
  defaultPage: number,
  targetPage: number
): number[][] {
  return bboxes.filter((bb) => getBboxPage(bb, defaultPage) === targetPage);
}

export interface ReaderHandle {
  jumpToPosition: (
    page: number,
    scrollRatio?: number,
    overrideScale?: number,
    overrideMode?: "numeric" | "fit"
  ) => void;
  applyZoom: (target: number | "fit") => void;
  getEffectiveScale: () => number;
  getPageHeight: () => number;
  getScrollTop: () => number;
  syncScrollTop: (scrollTop: number) => void;
}

interface ReaderProps {
  paper: PaperSummary;
  initialSession: ReadingSession | null;
  paragraphs: ParagraphItem[];
  notes: NoteItem[];
  chapterScopeIds?: Set<string> | null;
  onSyncScrollTop?: (scrollTop: number) => void;
  onEffectiveScaleChange?: (scale: number) => void;
  onClickMark: (note: NoteItem, rect: { top: number; left: number; bottom: number }) => void;
  onDismissMark: () => void;
  onOpenImport: () => void;
  onNetworkError: () => void;
  onNetworkRecovered: () => void;
}

interface PageDimensions {
  width: number;
  height: number;
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  baseWidth: number;
  baseHeight: number;
  isNearViewport: boolean;
  forceFailRender: boolean;
  onRetryRender: (pageNumber: number) => void;
  pageParagraphs: ParagraphItem[];
  pageMarks: NoteItem[];
  onClickMark: (note: NoteItem, rect: { top: number; left: number; bottom: number }) => void;
  focusedParaId: string | null;
  onFocusPara: (paraId: string) => void;
  onActivatePara: (para: ParagraphItem) => void;
  activeHighlight: ActiveHighlight | null;
  pinnedBboxes: number[][];
  chapterScopeIds?: Set<string> | null;
}

const PdfPageSlot = React.memo(function PdfPageSlot({
  pdfDoc,
  pageNumber,
  scale,
  baseWidth,
  baseHeight,
  isNearViewport,
  forceFailRender,
  onRetryRender,
  pageParagraphs,
  pageMarks,
  onClickMark,
  focusedParaId,
  onFocusPara,
  onActivatePara,
  activeHighlight,
  pinnedBboxes,
  chapterScopeIds,
}: PdfPageCanvasProps): React.ReactElement {
  const pageElRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [renderFailed, setRenderFailed] = useState(false);
  const [textLayerVersion, setTextLayerVersion] = useState(0);
  const [markRects, setMarkRects] = useState<Array<{ note: NoteItem; rects: PageRelativeRect[] }>>([]);
  const [searchMatchRects, setSearchMatchRects] = useState<PageRelativeRect[]>([]);
  const [evidenceQuoteRects, setEvidenceQuoteRects] = useState<PageRelativeRect[]>([]);

  const widthPx = Math.round(baseWidth * scale);
  const heightPx = Math.round(baseHeight * scale);

  useEffect(() => {
    if (forceFailRender) {
      setRenderFailed(true);
      return;
    }
    setRenderFailed(false);
    if (!isNearViewport) {
      return;
    }

    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<unknown> } | null = null;
    let textLayerInstance: TextLayer | null = null;

    const run = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });

        const canvas = canvasRef.current;
        const textContainer = textLayerRef.current;
        if (!canvas || !textContainer) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas 2D context unavailable");
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        textContainer.innerHTML = "";
        textContainer.style.setProperty("--scale-factor", String(scale));

        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
        if (cancelled) return;

        const textContent = await page.getTextContent();
        if (cancelled) return;

        textLayerInstance = new TextLayer({
          textContentSource: textContent,
          container: textContainer,
          viewport,
        });
        await textLayerInstance.render();
        if (cancelled) return;
        // Official PDF.js v4 endOfContent sentinel prevents blank-gap selection jumps!
        const endOfContent = document.createElement("div");
        endOfContent.className = "endOfContent";
        textContainer.appendChild(endOfContent);
        setTextLayerVersion((v) => v + 1);
      } catch (err) {
        if (!cancelled) {
          const errName = (err as { name?: string })?.name;
          if (errName !== "RenderingCancelledException") {
            setRenderFailed(true);
          }
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
      if (textLayerInstance) {
        try {
          textLayerInstance.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pdfDoc, pageNumber, scale, isNearViewport, forceFailRender]);

  // Compute exact highlight rectangles for user marks on this page (word / sentence / paragraph)
  useEffect(() => {
    if (!isNearViewport || pageMarks.length === 0) {
      setMarkRects([]);
      return;
    }
    const textContainer = textLayerRef.current;
    const pageEl = pageElRef.current;
    const computed: Array<{ note: NoteItem; rects: PageRelativeRect[] }> = [];
    for (const note of pageMarks) {
      if (!note.anchor_valid) continue;
      const bboxesOnPage = filterBboxesForPage(note.relocated_bboxes, note.page, pageNumber);
      let rects: PageRelativeRect[] = [];
      if (textContainer && pageEl) {
        rects = findQuoteRectsInTextLayer(textContainer, pageEl, note.quote, {
          pageEl,
          scale,
          bboxes: bboxesOnPage,
        });
      }
      if (!rects.length && bboxesOnPage.length > 0) {
        rects = bboxesOnPage.map((bb) => ({
          left: bb[0] * scale,
          top: bb[1] * scale,
          width: Math.max(6, (bb[2] - bb[0]) * scale),
          height: Math.max(6, (bb[3] - bb[1]) * scale),
        }));
      }
      if (rects.length > 0) {
        computed.push({ note, rects });
      }
    }
    setMarkRects(computed);
  }, [isNearViewport, pageMarks, pageNumber, scale, textLayerVersion]);

  const pageHighlightBboxes = useMemo(() => {
    if (!activeHighlight) return [];
    return filterBboxesForPage(activeHighlight.bboxes, activeHighlight.page, pageNumber);
  }, [activeHighlight, pageNumber]);
  const hasPageHighlight = pageHighlightBboxes.length > 0;

  // Compute pinpoint keyword highlight rects for search hits (distinct from whole-paragraph highlights!)
  useEffect(() => {
    if (
      !isNearViewport ||
      !activeHighlight ||
      activeHighlight.kind !== "search" ||
      pageHighlightBboxes.length === 0 ||
      !activeHighlight.matchTerms?.length
    ) {
      setSearchMatchRects([]);
      return;
    }
    const textContainer = textLayerRef.current;
    const pageEl = pageElRef.current;
    if (!textContainer || !pageEl) {
      setSearchMatchRects([]);
      return;
    }
    const rects = findSearchTermRectsInBboxes(
      textContainer,
      pageEl,
      activeHighlight.matchTerms,
      pageHighlightBboxes,
      scale
    );
    setSearchMatchRects(rects);
  }, [isNearViewport, activeHighlight, pageHighlightBboxes, scale, textLayerVersion]);

  const searchFrameBox = useMemo(() => {
    if (!hasPageHighlight || activeHighlight?.kind !== "search") return null;
    const minX = Math.min(...pageHighlightBboxes.map((b) => b[0]));
    const minY = Math.min(...pageHighlightBboxes.map((b) => b[1]));
    const maxX = Math.max(...pageHighlightBboxes.map((b) => b[2]));
    const maxY = Math.max(...pageHighlightBboxes.map((b) => b[3]));
    return {
      left: minX * scale - 3,
      top: minY * scale - 2,
      width: Math.max(8, (maxX - minX) * scale + 6),
      height: Math.max(8, (maxY - minY) * scale + 4),
    };
  }, [hasPageHighlight, activeHighlight?.kind, pageHighlightBboxes, scale]);

  // Compute exact text-level highlight rects for Q&A evidence quote (highlights ONLY cited text, NOT entire paragraph!)
  useEffect(() => {
    if (
      !isNearViewport ||
      !activeHighlight ||
      activeHighlight.kind !== "evidence" ||
      pageHighlightBboxes.length === 0 ||
      !activeHighlight.quote
    ) {
      setEvidenceQuoteRects([]);
      return;
    }
    const textContainer = textLayerRef.current;
    const pageEl = pageElRef.current;
    if (!textContainer || !pageEl) {
      setEvidenceQuoteRects([]);
      return;
    }
    const rects = findQuoteRectsInTextLayer(textContainer, pageEl, activeHighlight.quote, {
      pageEl,
      scale,
      bboxes: pageHighlightBboxes,
    });
    setEvidenceQuoteRects(rects);
  }, [isNearViewport, activeHighlight, pageHighlightBboxes, scale, textLayerVersion]);

  // Dashed blue frame(s) indicating the active Q&A chapter scope on this page — guaranteed ZERO overlap!
  const chapterScopeFrames = useMemo(() => {
    if (!chapterScopeIds || chapterScopeIds.size === 0) return [];
    const bbs: number[][] = [];
    for (const p of pageParagraphs) {
      if (p.kind === "reference" || !chapterScopeIds.has(p.chapter_id)) continue;
      for (const bb of filterBboxesForPage(p.bboxes, p.page, pageNumber)) {
        bbs.push(bb);
      }
    }
    if (!bbs.length) return [];

    const toFrame = (group: number[][]) => {
      const minX = Math.min(...group.map((b) => b[0]));
      const minY = Math.min(...group.map((b) => b[1]));
      const maxX = Math.max(...group.map((b) => b[2]));
      const maxY = Math.max(...group.map((b) => b[3]));
      return {
        left: minX * scale - 4,
        top: minY * scale - 3,
        width: Math.max(12, (maxX - minX) * scale + 8),
        height: Math.max(12, (maxY - minY) * scale + 6),
      };
    };

    const midX = baseWidth * 0.5;
    const splitColumnsIfDisjoint = (group: number[][]) => {
      if (!group.length) return [];
      const leftG: number[][] = [];
      const rightG: number[][] = [];
      for (const bb of group) {
        if (bb[0] < midX - 6 && bb[2] > midX + 6) {
          return [toFrame(group)];
        }
        if (bb[2] <= midX + 6) leftG.push(bb);
        else rightG.push(bb);
      }
      if (leftG.length > 0 && rightG.length > 0) {
        const leftMaxX = Math.max(...leftG.map((b) => b[2]));
        const rightMinX = Math.min(...rightG.map((b) => b[0]));
        if (rightMinX - leftMaxX >= 8) {
          return [toFrame(leftG), toFrame(rightG)];
        }
      }
      return [toFrame(group)];
    };

    const fullBbs = bbs.filter((bb) => bb[0] < midX - 10 && bb[2] > midX + 10);
    if (fullBbs.length === 0) {
      return splitColumnsIfDisjoint(bbs);
    }

    // Partition into strictly non-overlapping vertical bands around full-width blocks
    const fullMinY = Math.min(...fullBbs.map((b) => b[1]));
    const fullMaxY = Math.max(...fullBbs.map((b) => b[3]));
    const aboveBbs: number[][] = [];
    const midBbs: number[][] = [];
    const belowBbs: number[][] = [];
    for (const bb of bbs) {
      if (bb[3] <= fullMinY - 4) {
        aboveBbs.push(bb);
      } else if (bb[1] >= fullMaxY + 4) {
        belowBbs.push(bb);
      } else {
        midBbs.push(bb);
      }
    }

    const frames = [
      ...splitColumnsIfDisjoint(aboveBbs),
      ...(midBbs.length > 0 ? [toFrame(midBbs)] : []),
      ...splitColumnsIfDisjoint(belowBbs),
    ];
    return frames;
  }, [chapterScopeIds, pageParagraphs, pageNumber, baseWidth, scale]);

  return (
    <div
      ref={pageElRef}
      role="region"
      aria-label={`第 ${pageNumber} 页`}
      data-page={pageNumber}
      data-testid={`pb-pdf-page-${pageNumber}`}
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
      {renderFailed ? (
        <div
          data-testid={`pb-page-render-error-${pageNumber}`}
          style={{
            inset: 0,
            position: "absolute",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "10px",
            padding: "20px",
            background: "var(--pb-surface)",
            color: "var(--pb-danger)",
            border: "1px solid color-mix(in srgb, var(--pb-danger) 28%, transparent)",
            borderRadius: "16px",
          }}
        >
          <span>此页渲染失败（第 {pageNumber} 页）</span>
          <button
            type="button"
            onClick={() => onRetryRender(pageNumber)}
            style={{
              minHeight: "32px",
              padding: "6px 16px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-danger-bg)",
              color: "var(--pb-danger)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            重试
          </button>
        </div>
      ) : isNearViewport ? (
        <>
          <canvas ref={canvasRef} style={{ display: "block" }} />

          {/* Q&A current-chapter scope dashed frame (same visual language as search frame) */}
          {chapterScopeFrames.map((f, i) => (
            <div
              key={`chscope-${i}`}
              data-testid={i === 0 ? "pb-chapter-scope-frame" : undefined}
              className="pb-search-para-frame"
              style={{
                left: `${f.left}px`,
                top: `${f.top}px`,
                width: `${f.width}px`,
                height: `${f.height}px`,
              }}
            />
          ))}

          {/* Layer 1: active jump highlights — cleanly distinguished between search keyword, TOC chapter, and passage */}
          {activeHighlight?.kind === "search" ? (
            <>
              {searchFrameBox && (
                <div
                  data-testid="pb-search-para-frame"
                  className="pb-search-para-frame"
                  style={{
                    left: `${searchFrameBox.left}px`,
                    top: `${searchFrameBox.top}px`,
                    width: `${searchFrameBox.width}px`,
                    height: `${searchFrameBox.height}px`,
                  }}
                />
              )}
              {searchMatchRects.map((r, i) => (
                <div
                  key={`shl-${i}`}
                  data-testid="pb-search-match-highlight"
                  className="pb-search-match-highlight"
                  style={{
                    left: `${r.left}px`,
                    top: `${r.top}px`,
                    width: `${Math.max(4, r.width)}px`,
                    height: `${Math.max(4, r.height)}px`,
                  }}
                />
              ))}
            </>
          ) : activeHighlight?.kind === "toc" ? (
            pageHighlightBboxes.map((bb, i) => (
              <div
                key={`thl-${i}`}
                data-testid={i === 0 ? "pb-toc-highlight" : undefined}
                className="pb-toc-highlight"
                style={{
                  left: `${bb[0] * scale - 3}px`,
                  top: `${bb[1] * scale - 1}px`,
                  width: `${Math.max(6, (bb[2] - bb[0]) * scale + 6)}px`,
                  height: `${Math.max(6, (bb[3] - bb[1]) * scale + 2)}px`,
                }}
              />
            ))
          ) : activeHighlight?.kind === "evidence" && evidenceQuoteRects.length > 0 ? (
            evidenceQuoteRects.map((r, i) => (
              <div
                key={`evhl-${i}`}
                data-testid={i === 0 ? "pb-evidence-quote-highlight" : undefined}
                className="pb-bbox-highlight"
                style={{
                  left: `${r.left}px`,
                  top: `${r.top}px`,
                  width: `${Math.max(4, r.width)}px`,
                  height: `${Math.max(4, r.height)}px`,
                }}
              />
            ))
          ) : (
            pageHighlightBboxes.map((bb, i) => (
              <div
                key={`hl-${i}`}
                className="pb-bbox-highlight"
                style={{
                  left: `${bb[0] * scale}px`,
                  top: `${bb[1] * scale}px`,
                  width: `${Math.max(4, (bb[2] - bb[0]) * scale)}px`,
                  height: `${Math.max(4, (bb[3] - bb[1]) * scale)}px`,
                }}
              />
            ))
          )}

          {/* Layer 2: accessible & verifiable quote highlight marker (§9.2, T-32) */}
          {hasPageHighlight && activeHighlight && activeHighlight.page === pageNumber && (
            <div
              data-testid="pb-active-highlight"
              style={{
                position: "absolute",
                left: `${pageHighlightBboxes[0][0] * scale}px`,
                top: `${pageHighlightBboxes[0][1] * scale}px`,
                width: `${Math.max(8, (pageHighlightBboxes[0][2] - pageHighlightBboxes[0][0]) * scale)}px`,
                height: `${Math.max(8, (pageHighlightBboxes[0][3] - pageHighlightBboxes[0][1]) * scale)}px`,
                background:
                  activeHighlight.kind === "search" ||
                  activeHighlight.kind === "toc" ||
                  (activeHighlight.kind === "evidence" && evidenceQuoteRects.length > 0)
                    ? "transparent"
                    : "var(--pb-hl-bg)",
                pointerEvents: "none",
                color: "transparent",
                overflow: "hidden",
                fontSize: "1px",
                zIndex: 1,
              }}
            >
              {activeHighlight.quote ?? ""}
            </div>
          )}

          {/* Persistent custom selection mark (.pb-selection-mark, §9.2) */}
          {pinnedBboxes.map((bb, i) => (
            <div
              key={`pin-${i}`}
              className="pb-selection-mark"
              data-testid="pb-selection-mark"
              style={{
                left: `${bb[0] * scale}px`,
                top: `${bb[1] * scale}px`,
                width: `${Math.max(4, (bb[2] - bb[0]) * scale)}px`,
                height: `${Math.max(4, (bb[3] - bb[1]) * scale)}px`,
              }}
            />
          ))}

          {/* User-created mark highlights (clickable to view mark details; zero automatic badges on paper) */}
          {markRects.map(({ note, rects }) =>
            rects.map((r, idx) => (
              <div
                key={`mark-${note.id}-${idx}`}
                role="button"
                tabIndex={idx === 0 ? 0 : -1}
                data-testid={idx === 0 ? `pb-mark-highlight-${note.id}` : undefined}
                data-mark-id={note.id}
                aria-label={`查看标记：${note.quote.slice(0, 36)}`}
                className="pb-mark-highlight"
                onClick={(e) => {
                  e.stopPropagation();
                  const sel = window.getSelection();
                  if (sel && !sel.isCollapsed) return;
                  const box = e.currentTarget.getBoundingClientRect();
                  onClickMark(note, { top: box.top, left: box.left, bottom: box.bottom });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    const box = e.currentTarget.getBoundingClientRect();
                    onClickMark(note, { top: box.top, left: box.left, bottom: box.bottom });
                  }
                }}
                style={{
                  left: `${r.left}px`,
                  top: `${r.top}px`,
                  width: `${Math.max(4, r.width)}px`,
                  height: `${Math.max(4, r.height)}px`,
                }}
              />
            ))
          )}

          {/* Keyboard-focusable paragraph overlays for J/K/Enter flow (§9.5, T-45) */}
          {pageParagraphs
            .filter((p) => p.page === pageNumber)
            .map((p) => {
              const bboxesOnPage = filterBboxesForPage(p.bboxes, p.page, pageNumber);
              if (!bboxesOnPage.length) return null;
              const minX = Math.min(...bboxesOnPage.map((b) => b[0]));
              const minY = Math.min(...bboxesOnPage.map((b) => b[1]));
              const maxX = Math.max(...bboxesOnPage.map((b) => b[2]));
              const maxY = Math.max(...bboxesOnPage.map((b) => b[3]));
              const isFocused = focusedParaId === p.id;
              return (
                <div
                  key={p.id}
                  role="button"
                  tabIndex={isFocused ? 0 : -1}
                  aria-label={`第 ${pageNumber} 页段落：${p.text.slice(0, 40)}`}
                  data-paragraph-id={p.id}
                  className="pb-para-focus-ring"
                  onFocus={() => onFocusPara(p.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      onActivatePara(p);
                    }
                  }}
                  style={{
                    left: `${minX * scale - 2}px`,
                    top: `${minY * scale - 2}px`,
                    width: `${Math.max(16, (maxX - minX) * scale + 4)}px`,
                    height: `${Math.max(16, (maxY - minY) * scale + 4)}px`,
                  }}
                />
              );
            })}

          <div ref={textLayerRef} className="textLayer" />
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
          第 {pageNumber} 页
        </div>
      )}
    </div>
  );
});

export const Reader = forwardRef<ReaderHandle, ReaderProps>(function Reader(
  {
    paper,
    initialSession,
    paragraphs,
    notes,
    chapterScopeIds,
    onSyncScrollTop,
    onEffectiveScaleChange,
    onClickMark,
    onDismissMark,
    onOpenImport,
    onNetworkError,
    onNetworkRecovered,
  },
  ref
): React.ReactElement {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [fileMissing, setFileMissing] = useState<boolean>(paper.file_missing);
  const [pageDims, setPageDims] = useState<PageDimensions>({
    width: DEFAULT_PAGE_W,
    height: DEFAULT_PAGE_H,
  });
  const [containerWidth, setContainerWidth] = useState<number>(800);
  const [recoveredFailPages, setRecoveredFailPages] = useState<Set<number>>(new Set());
  const [focusedParaId, setFocusedParaId] = useState<string | null>(null);
  const dragContextRef = useRef<{
    x: number;
    y: number;
    pageNum: number;
    textLayer: HTMLElement | null;
    anchorSpanText: string;
  } | null>(null);

  // Release PDF.js `.selecting` & cross-page lock cleanly even when mouseup occurs outside reader
  useEffect(() => {
    const clearDragState = () => {
      const ctx = dragContextRef.current;
      if (!ctx) return;
      ctx.textLayer?.classList.remove("selecting");
      scrollContainerRef.current
        ?.querySelectorAll<HTMLElement>(".textLayer.pb-textlayer-locked")
        .forEach((el) => el.classList.remove("pb-textlayer-locked"));
    };
    window.addEventListener("mouseup", clearDragState);
    return () => window.removeEventListener("mouseup", clearDragState);
  }, []);

  const programmaticLockUntilRef = useRef<number>(0);
  const pendingScrollTargetRef = useRef<{ page: number; ratio: number } | null>(null);
  const userNavigatedRef = useRef<boolean>(false);
  const jumpLandingPageRef = useRef<number | null>(null);
  const initialRestoredPaperRef = useRef<string | null>(null);
  const saveSessionTimerRef = useRef<number | null>(null);
  const hasUserInteractedOrRestoredRef = useRef<boolean>(false);
  const onNetworkErrorRef = useRef(onNetworkError);
  const onNetworkRecoveredRef = useRef(onNetworkRecovered);
  onNetworkErrorRef.current = onNetworkError;
  onNetworkRecoveredRef.current = onNetworkRecovered;

  const {
    currentPage,
    scrollRatio,
    scale,
    scaleMode,
    singleKeyEnabled,
    doubleClickUnit,
    activeHighlight,
    selection,
    pinnedSelection,
    returnPosition,
    setViewportPosition,
    setScaleState,
    clearReturnPosition,
    setActiveHighlight,
    setSelection,
    setPinnedSelection,
  } = useAppStore();

  // Read ?pb_fail_page=N test hook only when VITE_TEST_HOOKS=1 (§12.1)
  const forcedFailPage = useMemo(() => {
    if (import.meta.env.VITE_TEST_HOOKS !== "1" || typeof window === "undefined") {
      return null;
    }
    const val = new URLSearchParams(window.location.search).get("pb_fail_page");
    if (!val) return null;
    const n = Number.parseInt(val, 10);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }, []);

  const effectiveScale = useMemo(() => {
    if (scaleMode === "fit") {
      const usable = Math.max(240, containerWidth - 36);
      return Math.max(0.4, Math.min(3.5, Number((usable / pageDims.width).toFixed(3))));
    }
    return scale;
  }, [scaleMode, containerWidth, pageDims.width, scale]);

  useEffect(() => {
    onEffectiveScaleChange?.(effectiveScale);
  }, [effectiveScale, onEffectiveScaleChange]);

  const pageHeightPx = Math.round(pageDims.height * effectiveScale);
  const pageStridePx = pageHeightPx + PAGE_GAP;

  const computeScrollTopFor = useCallback(
    (page: number, ratio: number, targetScale: number) => {
      const clampedPage = Math.max(1, Math.min(paper.page_count, page));
      const clampedRatio = Math.max(0, Math.min(1, ratio));
      const h = Math.round(pageDims.height * targetScale);
      const stride = h + PAGE_GAP;
      // 16px top padding in container
      return 16 + (clampedPage - 1) * stride + clampedRatio * h;
    },
    [paper.page_count, pageDims.height]
  );

  // Measure container width while preserving (currentPage, scrollRatio) in fit mode (§9.6)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 0) {
        setContainerWidth((prev) => {
          if (Math.abs(prev - w) >= 2) {
            if (useAppStore.getState().scaleMode === "fit" && initialRestoredPaperRef.current === paper.id) {
              const st = useAppStore.getState();
              pendingScrollTargetRef.current = { page: st.currentPage, ratio: st.scrollRatio };
            }
            return w;
          }
          return prev;
        });
      }
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [paper.id]);

  // Apply pending scroll target synchronously after zoom/fit resize
  useLayoutEffect(() => {
    const target = pendingScrollTargetRef.current;
    const el = scrollContainerRef.current;
    if (!target || !el || !pdfDoc) return;
    pendingScrollTargetRef.current = null;
    programmaticLockUntilRef.current = Date.now() + 400;
    el.scrollTop = computeScrollTopFor(target.page, target.ratio, effectiveScale);
    setViewportPosition(target.page, target.ratio);
  }, [effectiveScale, pdfDoc, computeScrollTopFor, setViewportPosition]);

  // Load PDF document via local PDF.js assets
  useEffect(() => {
    setFileMissing(paper.file_missing);
    if (paper.file_missing) {
      setPdfDoc(null);
      return;
    }

    let cancelled = false;
    const fileUrl = getPaperFileUrl(paper.id);
    const loadingTask = getDocument({
      url: fileUrl,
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
        const firstPage = await doc.getPage(1);
        const vp1 = firstPage.getViewport({ scale: 1.0 });
        setPageDims({ width: vp1.width || DEFAULT_PAGE_W, height: vp1.height || DEFAULT_PAGE_H });
        setPdfDoc(doc);
        onNetworkRecoveredRef.current();
      })
      .catch(async (err) => {
        if (cancelled) return;
        const status = (err as { status?: number })?.status;
        if (status === 409) {
          setFileMissing(true);
        } else {
          // Verify whether file_missing on server or backend unreachable
          try {
            const check = await fetch(fileUrl, {
              headers: { Range: "bytes=0-15" },
            });
            if (check.status === 409) {
              setFileMissing(true);
            }
          } catch {
            onNetworkErrorRef.current();
          }
        }
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [paper.id, paper.file_missing]);

  // Restore saved reading session once PDF document is ready (§9.2, T-14)
  useEffect(() => {
    if (!pdfDoc || initialRestoredPaperRef.current === paper.id) return;
    initialRestoredPaperRef.current = paper.id;

    // If caller already requested a jump before pdfDoc finished loading, honor that jump!
    if (userNavigatedRef.current) {
      const st = useAppStore.getState();
      const el = scrollContainerRef.current;
      if (el) {
        programmaticLockUntilRef.current = Date.now() + 450;
        el.scrollTop = computeScrollTopFor(st.currentPage, st.scrollRatio, effectiveScale);
      }
      hasUserInteractedOrRestoredRef.current = true;
      return;
    }

    const sess = initialSession ?? { page: 1, scroll_ratio: 0, scale: 1.0, updated_at: "" };
    const initScale = sess.scale > 0 ? sess.scale : 1.0;
    setScaleState(initScale, "numeric");
    pendingScrollTargetRef.current = { page: sess.page, ratio: sess.scroll_ratio };
    const el = scrollContainerRef.current;
    if (el) {
      programmaticLockUntilRef.current = Date.now() + 450;
      el.scrollTop = computeScrollTopFor(sess.page, sess.scroll_ratio, initScale);
      setViewportPosition(sess.page, sess.scroll_ratio);
    }
    hasUserInteractedOrRestoredRef.current = true;
  }, [pdfDoc, paper.id, initialSession, effectiveScale, computeScrollTopFor, setScaleState, setViewportPosition]);

  // Persist reading session debounced 500ms with 3 silent retries (§9.2, §9.6)
  const scheduleReadingSessionSave = useCallback(
    (page: number, ratio: number, sc: number) => {
      if (!hasUserInteractedOrRestoredRef.current) return;
      if (saveSessionTimerRef.current !== null) {
        window.clearTimeout(saveSessionTimerRef.current);
      }
      saveSessionTimerRef.current = window.setTimeout(async () => {
        const roundedRatio = Math.max(0, Math.min(1, Number(ratio.toFixed(4))));
        const roundedScale = Number(sc.toFixed(3));
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await saveReadingSessionApi(paper.id, {
              page,
              scroll_ratio: roundedRatio,
              scale: roundedScale,
            });
            onNetworkRecovered();
            return;
          } catch {
            if (attempt === 2) {
              // Silent after 3 retries per §9.6; check health for offline banner
              try {
                await checkHealthApi();
              } catch {
                onNetworkError();
              }
            } else {
              await new Promise((r) => setTimeout(r, 250));
            }
          }
        }
      }, 500);
    },
    [paper.id, onNetworkError, onNetworkRecovered]
  );

  // Keepalive flush on page unload (§9.2)
  useEffect(() => {
    const onPageHide = () => {
      if (!hasUserInteractedOrRestoredRef.current || fileMissing) return;
      const st = useAppStore.getState();
      void saveReadingSessionApi(
        paper.id,
        {
          page: st.currentPage,
          scroll_ratio: Number(st.scrollRatio.toFixed(4)),
          scale: Number(effectiveScale.toFixed(3)),
        },
        true
      ).catch(() => undefined);
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [paper.id, effectiveScale, fileMissing]);

  const jumpToPosition = useCallback(
    (
      page: number,
      ratio = 0,
      overrideScale?: number,
      overrideMode?: "numeric" | "fit"
    ) => {
      const clampedPage = Math.max(1, Math.min(paper.page_count, page));
      const clampedRatio = Math.max(0, Math.min(1, ratio));
      let nextEffective = effectiveScale;

      if (overrideMode === "fit") {
        setScaleState(scale, "fit");
        const usable = Math.max(240, containerWidth - 36);
        nextEffective = Math.max(0.4, Math.min(3.5, Number((usable / pageDims.width).toFixed(3))));
        pendingScrollTargetRef.current = { page: clampedPage, ratio: clampedRatio };
      } else if (overrideScale !== undefined) {
        setScaleState(overrideScale, "numeric");
        nextEffective = overrideScale;
        pendingScrollTargetRef.current = { page: clampedPage, ratio: clampedRatio };
      }

      userNavigatedRef.current = true;
      jumpLandingPageRef.current = clampedPage;
      if (!pdfDoc) {
        pendingScrollTargetRef.current = { page: clampedPage, ratio: clampedRatio };
        setViewportPosition(clampedPage, clampedRatio);
        return;
      }

      const el = scrollContainerRef.current;
      if (el) {
        programmaticLockUntilRef.current = Date.now() + 450;
        el.scrollTop = computeScrollTopFor(clampedPage, clampedRatio, nextEffective);
      }
      setViewportPosition(clampedPage, clampedRatio);
      scheduleReadingSessionSave(clampedPage, clampedRatio, nextEffective);
    },
    [
      pdfDoc,
      paper.page_count,
      effectiveScale,
      scale,
      containerWidth,
      pageDims.width,
      computeScrollTopFor,
      setScaleState,
      setViewportPosition,
      scheduleReadingSessionSave,
    ]
  );

  const applyZoom = useCallback(
    (target: number | "fit") => {
      const el = scrollContainerRef.current;
      // Preserve viewport center position across zoom (§9.2, T-12)
      let centerPage = currentPage;
      let centerRatio = scrollRatio;
      if (el && pageStridePx > 0) {
        const centerOffset = Math.max(0, el.scrollTop + el.clientHeight * 0.5 - 16);
        const pIdx = Math.min(
          paper.page_count - 1,
          Math.max(0, Math.floor(centerOffset / pageStridePx))
        );
        centerPage = pIdx + 1;
        const withinPage = centerOffset - pIdx * pageStridePx;
        centerRatio = Math.max(0, Math.min(1, withinPage / Math.max(1, pageHeightPx)));
      }

      let nextEff = effectiveScale;
      if (target === "fit") {
        const usable = Math.max(240, containerWidth - 36);
        nextEff = Math.max(0.4, Math.min(3.5, Number((usable / pageDims.width).toFixed(3))));
        setScaleState(nextEff, "fit");
      } else {
        const clamped = Math.max(0.5, Math.min(3.0, Number(target.toFixed(2))));
        nextEff = clamped;
        setScaleState(clamped, "numeric");
      }

      // Compute top ratio so viewport center lands back at (centerPage, centerRatio)
      if (el) {
        const newPageH = Math.round(pageDims.height * nextEff);
        const newStride = newPageH + PAGE_GAP;
        const newCenterOffset = 16 + (centerPage - 1) * newStride + centerRatio * newPageH;
        const desiredScrollTop = Math.max(0, newCenterOffset - el.clientHeight * 0.5);
        const topOffset = Math.max(0, desiredScrollTop - 16);
        const topPageIdx = Math.min(
          paper.page_count - 1,
          Math.max(0, Math.floor(topOffset / newStride))
        );
        const topPage = topPageIdx + 1;
        const topRatio = Math.max(
          0,
          Math.min(1, (topOffset - topPageIdx * newStride) / Math.max(1, newPageH))
        );
        pendingScrollTargetRef.current = { page: topPage, ratio: topRatio };
        scheduleReadingSessionSave(topPage, topRatio, nextEff);
      }
    },
    [
      currentPage,
      scrollRatio,
      pageStridePx,
      pageHeightPx,
      paper.page_count,
      effectiveScale,
      containerWidth,
      pageDims.width,
      pageDims.height,
      setScaleState,
      scheduleReadingSessionSave,
    ]
  );

  const externalSyncUntilRef = useRef<number>(0);
  const lastExternalTopRef = useRef<number>(-1);
  const syncRafRef = useRef<number | null>(null);
  const pendingExternalTopRef = useRef<number | null>(null);
  const lastPublishedPageRef = useRef<number>(currentPage);
  const lastRatioCommitMsRef = useRef<number>(0);
  const trailingViewportTimerRef = useRef<number | null>(null);

  useEffect(() => {
    lastPublishedPageRef.current = currentPage;
  }, [currentPage]);

  useEffect(() => {
    return () => {
      if (syncRafRef.current !== null) window.cancelAnimationFrame(syncRafRef.current);
      if (trailingViewportTimerRef.current !== null) window.clearTimeout(trailingViewportTimerRef.current);
    };
  }, []);

  const handleRetryRender = useCallback((pNum: number) => {
    setRecoveredFailPages((prev) => new Set(prev).add(pNum));
  }, []);

  const syncScrollTop = useCallback((nextScrollTop: number) => {
    pendingExternalTopRef.current = nextScrollTop;
    if (syncRafRef.current !== null) return;
    syncRafRef.current = window.requestAnimationFrame(() => {
      syncRafRef.current = null;
      const target = pendingExternalTopRef.current;
      const el = scrollContainerRef.current;
      if (target === null || !el) return;
      if (Math.abs(el.scrollTop - target) < 1) return;
      externalSyncUntilRef.current = performance.now() + 90;
      lastExternalTopRef.current = target;
      el.scrollTop = target;
    });
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      jumpToPosition,
      applyZoom,
      getEffectiveScale: () => effectiveScale,
      getPageHeight: () => pageDims.height || DEFAULT_PAGE_H,
      getScrollTop: () => scrollContainerRef.current?.scrollTop ?? 0,
      syncScrollTop,
    }),
    [jumpToPosition, applyZoom, effectiveScale, pageDims.height, syncScrollTop]
  );

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el || pageStridePx <= 0) return;

    const nowMs = performance.now();
    const isEcho =
      nowMs < externalSyncUntilRef.current ||
      (lastExternalTopRef.current >= 0 && Math.abs(el.scrollTop - lastExternalTopRef.current) <= 2);

    if (!isEcho && onSyncScrollTop) {
      lastExternalTopRef.current = -1;
      onSyncScrollTop(el.scrollTop);
    }

    const topRel = Math.max(0, el.scrollTop - 16);
    const pageIdx = Math.min(
      paper.page_count - 1,
      Math.max(0, Math.floor((topRel + 24) / pageStridePx))
    );
    const page = pageIdx + 1;
    const within = Math.max(0, topRel - pageIdx * pageStridePx);
    const ratio = Math.max(0, Math.min(1, within / Math.max(1, pageHeightPx)));

    const isProgrammatic = Date.now() < programmaticLockUntilRef.current;
    if (!isProgrammatic) {
      // Clear returnPosition if user manually scrolls more than 1 full page away from jump landing (§9.10)
      if (returnPosition && jumpLandingPageRef.current !== null) {
        if (Math.abs(page - jumpLandingPageRef.current) > 1) {
          jumpLandingPageRef.current = null;
          clearReturnPosition();
        }
      }
      // Update Zustand immediately on page transitions; throttle scrollRatio-only updates to avoid per-pixel re-renders!
      if (page !== lastPublishedPageRef.current || nowMs - lastRatioCommitMsRef.current >= 160) {
        lastPublishedPageRef.current = page;
        lastRatioCommitMsRef.current = nowMs;
        setViewportPosition(page, ratio);
      } else {
        if (trailingViewportTimerRef.current !== null) {
          window.clearTimeout(trailingViewportTimerRef.current);
        }
        trailingViewportTimerRef.current = window.setTimeout(() => {
          trailingViewportTimerRef.current = null;
          lastPublishedPageRef.current = page;
          lastRatioCommitMsRef.current = performance.now();
          setViewportPosition(page, ratio);
        }, 160);
      }
      scheduleReadingSessionSave(page, ratio, effectiveScale);
    }
  }, [
    pageStridePx,
    pageHeightPx,
    paper.page_count,
    effectiveScale,
    returnPosition,
    setViewportPosition,
    scheduleReadingSessionSave,
    clearReturnPosition,
    onSyncScrollTop,
  ]);

  // Group paragraphs and user marks by EVERY page covered by their bboxes (supports cross-page continuations)
  const paragraphsByPage = useMemo(() => {
    const map = new Map<number, ParagraphItem[]>();
    for (const p of paragraphs) {
      const pages = new Set<number>([p.page]);
      for (const bb of p.bboxes) {
        pages.add(getBboxPage(bb, p.page));
      }
      for (const pg of pages) {
        const list = map.get(pg);
        if (list) list.push(p);
        else map.set(pg, [p]);
      }
    }
    return map;
  }, [paragraphs]);

  const notesByPage = useMemo(() => {
    const map = new Map<number, NoteItem[]>();
    for (const n of notes) {
      if (!n.anchor_valid) continue;
      const pages = new Set<number>([n.page]);
      for (const bb of n.relocated_bboxes) {
        pages.add(getBboxPage(bb, n.page));
      }
      for (const pg of pages) {
        const list = map.get(pg);
        if (list) list.push(n);
        else map.set(pg, [n]);
      }
    }
    return map;
  }, [notes]);

  const resolveAndOpenToolbar = useCallback(
    async (
      page: number,
      text: string,
      prefix: string,
      suffix: string,
      rect: { top: number; left: number; bottom: number } | null,
      unit?: SelectionUnit,
      unitCandidates?: SelectionUnitCandidates
    ) => {
      setSelection({
        text,
        page,
        rect,
        resolving: true,
        anchor: null,
        error: null,
        unit,
        unitCandidates,
      });
      try {
        const anchor: AnchorObject = await resolveAnchorApi(paper.id, {
          page,
          text,
          prefix,
          suffix,
        });
        setSelection({
          text,
          page: anchor.page,
          rect,
          resolving: false,
          anchor,
          error: null,
          unit,
          unitCandidates,
        });
      } catch {
        setSelection({
          text,
          page,
          rect,
          resolving: false,
          anchor: null,
          error: "无法定位所选文本，请重新选择",
          unit,
          unitCandidates,
        });
      }
    },
    [paper.id, setSelection]
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const tgt = e.target as HTMLElement | null;
      const textLayer = tgt?.closest<HTMLElement>(".textLayer") ?? null;
      const pageRegion = tgt?.closest<HTMLElement>("[data-page]") ?? null;
      if (!textLayer || !pageRegion) {
        dragContextRef.current = null;
        return;
      }
      const pageNum = Number.parseInt(pageRegion.dataset.page || "1", 10) || currentPage;
      // Activate official PDF.js v4 endOfContent barrier on this page & lock other pages!
      textLayer.classList.add("selecting");
      scrollContainerRef.current
        ?.querySelectorAll<HTMLElement>(".textLayer")
        .forEach((el) => {
          if (el !== textLayer) el.classList.add("pb-textlayer-locked");
        });
      dragContextRef.current = {
        x: e.clientX,
        y: e.clientY,
        pageNum,
        textLayer,
        anchorSpanText: tgt?.tagName === "SPAN" ? (tgt.textContent || "").trim() : "",
      };
    },
    [currentPage]
  );

  const handleMouseUp = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const dragCtx = dragContextRef.current;
      dragContextRef.current = null;
      if (dragCtx?.textLayer) {
        dragCtx.textLayer.classList.remove("selecting");
      }
      scrollContainerRef.current
        ?.querySelectorAll<HTMLElement>(".textLayer.pb-textlayer-locked")
        .forEach((el) => el.classList.remove("pb-textlayer-locked"));

      // Double-click is handled cleanly by handleDoubleClick (word/sentence/paragraph smart snap)
      if (e.detail === 2) {
        return;
      }

      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        return;
      }
      let rawText = sel.toString().trim();
      if (!rawText) return;

      const anchorNode = sel.anchorNode;
      const elem =
        anchorNode instanceof HTMLElement ? anchorNode : anchorNode?.parentElement ?? null;
      const pageRegion =
        elem?.closest<HTMLElement>("[data-page]") ??
        (dragCtx
          ? scrollContainerRef.current?.querySelector<HTMLElement>(
              `[data-page="${dragCtx.pageNum}"]`
            ) ?? null
          : null);
      if (!pageRegion) return;

      const pageNum = Number.parseInt(pageRegion.dataset.page || "1", 10) || currentPage;
      const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const bRect = range ? range.getBoundingClientRect() : null;
      const pageRect = pageRegion.getBoundingClientRect();
      const pageParas = paragraphsByPage.get(pageNum) ?? [];

      // Detect pointer-local paragraph via backend bboxes so slight mouse drift NEVER jumps to another column/region!
      const findParaAtClientPoint = (cx: number, cy: number): ParagraphItem | undefined => {
        const px = (cx - pageRect.left) / effectiveScale;
        const py = (cy - pageRect.top) / effectiveScale;
        let best: ParagraphItem | undefined;
        let bestDist = Infinity;
        for (const p of pageParas) {
          for (const bb of filterBboxesForPage(p.bboxes, p.page, pageNum)) {
            const dx = px < bb[0] ? bb[0] - px : px > bb[2] ? px - bb[2] : 0;
            const dy = py < bb[1] ? bb[1] - py : py > bb[3] ? py - bb[3] : 0;
            const d = Math.hypot(dx, dy);
            if (d < bestDist) {
              bestDist = d;
              best = p;
            }
          }
        }
        return bestDist <= 28 ? best : undefined;
      };

      const startPara = dragCtx ? findParaAtClientPoint(dragCtx.x, dragCtx.y) : undefined;
      const dragDy = dragCtx ? Math.abs(e.clientY - dragCtx.y) : 0;
      const dragDx = dragCtx ? Math.abs(e.clientX - dragCtx.x) : 0;

      // Guard against runaway cross-column/cross-region PDF.js selection jumps!
      const isRunawayJump = Boolean(
        dragCtx &&
          bRect &&
          ((bRect.height > dragDy + 120 && dragDy < 80) ||
            (bRect.width > Math.max(260, dragDx + 180) && bRect.height > 100 && dragDy < 60))
      );

      let matchedPara: ParagraphItem | undefined;
      if (isRunawayJump && startPara) {
        matchedPara = startPara;
        rawText = dragCtx?.anchorSpanText || startPara.text;
      } else {
        const normRawLower = rawText.replace(/\s+/g, " ").trim().toLowerCase();
        matchedPara =
          (startPara &&
          startPara.text.replace(/\s+/g, " ").toLowerCase().includes(normRawLower)
            ? startPara
            : undefined) ??
          pageParas.find((p) =>
            p.text.replace(/\s+/g, " ").toLowerCase().includes(normRawLower)
          ) ??
          startPara ??
          (normRawLower.length >= 12
            ? pageParas.find((p) =>
                p.text.replace(/\s+/g, " ").toLowerCase().includes(normRawLower.slice(0, 20))
              )
            : undefined);
      }

      const textLayerEl = pageRegion.querySelector<HTMLElement>(".textLayer");
      const fullPageText = textLayerEl?.textContent ?? "";
      const candidates = computeSelectionUnits(
        rawText,
        matchedPara ? matchedPara.text : fullPageText
      );

      // Triple-click snaps to full paragraph; normal drag preserves user's exact selection!
      let selectedText = rawText;
      let activeUnit: SelectionUnit | undefined = undefined;
      const snapHint = {
        clientPoint: dragCtx ? { x: dragCtx.x, y: dragCtx.y } : { x: e.clientX, y: e.clientY },
        pageEl: pageRegion,
        scale: effectiveScale,
        bboxes: matchedPara ? filterBboxesForPage(matchedPara.bboxes, matchedPara.page, pageNum) : undefined,
      };
      if (e.detail >= 3) {
        selectedText = candidates.paragraph || rawText;
        activeUnit = "paragraph";
        if (textLayerEl) snapDomSelectionToQuote(textLayerEl, selectedText, snapHint);
      } else if (isRunawayJump) {
        selectedText = candidates.sentence || rawText;
        activeUnit = "sentence";
        if (textLayerEl) snapDomSelectionToQuote(textLayerEl, selectedText, snapHint);
      }

      const finalSel = window.getSelection();
      const finalRange = finalSel && finalSel.rangeCount > 0 ? finalSel.getRangeAt(0) : range;
      const finalRect = finalRange ? finalRange.getBoundingClientRect() : bRect;
      const rect = finalRect
        ? { top: finalRect.top, left: finalRect.left, bottom: finalRect.bottom }
        : dragCtx
          ? { top: dragCtx.y - 14, left: dragCtx.x, bottom: dragCtx.y + 14 }
          : null;

      // Extract surrounding 32 chars from containing paragraph or page textLayer
      let prefix = "";
      let suffix = "";
      const contextText = matchedPara ? matchedPara.text : fullPageText;
      const idx = contextText.indexOf(selectedText);
      if (idx !== -1) {
        prefix = contextText.slice(Math.max(0, idx - 32), idx);
        suffix = contextText.slice(idx + selectedText.length, idx + selectedText.length + 32);
      }

      onDismissMark();
      setActiveHighlight(null);
      setPinnedSelection(null);
      void resolveAndOpenToolbar(
        pageNum,
        selectedText,
        prefix,
        suffix,
        rect,
        activeUnit,
        candidates
      );
    },
    [
      currentPage,
      effectiveScale,
      doubleClickUnit,
      paragraphsByPage,
      resolveAndOpenToolbar,
      setActiveHighlight,
      setPinnedSelection,
      onDismissMark,
    ]
  );

  // Double-click smartly snaps selection to a clean Word / Sentence / Paragraph!
  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const tgt = e.target as HTMLElement | null;
      const pageRegion = tgt?.closest<HTMLElement>("[data-page]");
      if (!pageRegion) return;
      const textLayerEl = pageRegion.querySelector<HTMLElement>(".textLayer");
      if (!textLayerEl || !tgt?.closest(".textLayer")) return;

      const pageNum = Number.parseInt(pageRegion.dataset.page || "1", 10) || currentPage;
      const pageRect = pageRegion.getBoundingClientRect();
      const pageParas = paragraphsByPage.get(pageNum) ?? [];

      const sel = window.getSelection();
      const browserWord = sel && !sel.isCollapsed ? sel.toString().trim() : "";
      const spanText = tgt.tagName === "SPAN" ? (tgt.textContent || "").trim() : "";

      // Locate paragraph at double-click pointer coordinates, preferring a paragraph whose text matches the clicked span!
      const px = (e.clientX - pageRect.left) / effectiveScale;
      const py = (e.clientY - pageRect.top) / effectiveScale;
      const scoredParas: Array<{ para: ParagraphItem; dist: number }> = [];
      for (const p of pageParas) {
        let minD = Infinity;
        for (const bb of filterBboxesForPage(p.bboxes, p.page, pageNum)) {
          const dx = px < bb[0] ? bb[0] - px : px > bb[2] ? px - bb[2] : 0;
          const dy = py < bb[1] ? bb[1] - py : py > bb[3] ? py - bb[3] : 0;
          const d = Math.hypot(dx, dy);
          if (d < minD) minD = d;
        }
        if (minD <= 40) {
          scoredParas.push({ para: p, dist: minD });
        }
      }
      scoredParas.sort((a, b) => a.dist - b.dist);

      const canonCheck = canonicalAlnum(spanText || browserWord);
      let matchedPara: ParagraphItem | undefined =
        (canonCheck.length >= 2
          ? scoredParas.find(({ para }) => canonicalAlnum(para.text).includes(canonCheck))?.para
          : undefined) ?? scoredParas[0]?.para;

      const seedText = browserWord || spanText || matchedPara?.text || "";
      if (!seedText) return;

      if (!matchedPara) {
        const canonSeed = canonicalAlnum(seedText);
        matchedPara = pageParas.find((p) =>
          canonSeed.length >= 2
            ? canonicalAlnum(p.text).includes(canonSeed)
            : p.text.toLowerCase().includes(seedText.toLowerCase())
        );
      }

      // Grab local prefix/suffix around the clicked span so repeated words snap to the exact clicked sentence!
      let seedPrefix = "";
      let seedSuffix = "";
      if (tgt.tagName === "SPAN") {
        const spans = Array.from(textLayerEl.querySelectorAll<HTMLElement>("span"));
        const spIdx = spans.indexOf(tgt);
        if (spIdx !== -1) {
          const beforeSpan = spans
            .slice(Math.max(0, spIdx - 3), spIdx)
            .map((s) => s.textContent || "")
            .join(" ");
          const afterSpan = spans
            .slice(spIdx + 1, spIdx + 4)
            .map((s) => s.textContent || "")
            .join(" ");
          const wordOffset =
            browserWord && spanText
              ? spanText.toLowerCase().indexOf(browserWord.toLowerCase())
              : -1;
          if (wordOffset !== -1) {
            seedPrefix = `${beforeSpan} ${spanText.slice(0, wordOffset)}`.slice(-32);
            seedSuffix = `${spanText.slice(wordOffset + browserWord.length)} ${afterSpan}`.slice(0, 32);
          } else {
            seedPrefix = beforeSpan.slice(-32);
            seedSuffix = afterSpan.slice(0, 32);
          }
        }
      }

      const fullPageText = textLayerEl.textContent ?? "";
      const candidates = computeSelectionUnits(
        seedText,
        matchedPara ? matchedPara.text : fullPageText,
        { prefix: seedPrefix, suffix: seedSuffix }
      );
      const snappedUnit = doubleClickUnit;
      const snappedText = candidates[snappedUnit] || seedText;

      snapDomSelectionToQuote(textLayerEl, snappedText, {
        clientPoint: { x: e.clientX, y: e.clientY },
        pageEl: pageRegion,
        scale: effectiveScale,
        bboxes: matchedPara ? filterBboxesForPage(matchedPara.bboxes, matchedPara.page, pageNum) : undefined,
      });

      const finalSel = window.getSelection();
      const finalRange = finalSel && finalSel.rangeCount > 0 ? finalSel.getRangeAt(0) : null;
      const finalRect = finalRange ? finalRange.getBoundingClientRect() : null;
      const rect = finalRect
        ? { top: finalRect.top, left: finalRect.left, bottom: finalRect.bottom }
        : { top: e.clientY - 14, left: e.clientX, bottom: e.clientY + 14 };

      let prefix = "";
      let suffix = "";
      const contextText = matchedPara ? matchedPara.text : fullPageText;
      const idx = contextText.indexOf(snappedText);
      if (idx !== -1) {
        prefix = contextText.slice(Math.max(0, idx - 32), idx);
        suffix = contextText.slice(idx + snappedText.length, idx + snappedText.length + 32);
      }

      onDismissMark();
      setActiveHighlight(null);
      setPinnedSelection(null);
      void resolveAndOpenToolbar(
        pageNum,
        snappedText,
        prefix,
        suffix,
        rect,
        snappedUnit,
        candidates
      );
    },
    [
      currentPage,
      effectiveScale,
      doubleClickUnit,
      paragraphsByPage,
      resolveAndOpenToolbar,
      setActiveHighlight,
      setPinnedSelection,
      onDismissMark,
    ]
  );

  const handleActivatePara = useCallback(
    (para: ParagraphItem) => {
      const paraEl = scrollContainerRef.current?.querySelector<HTMLElement>(
        `[data-paragraph-id="${para.id}"]`
      );
      const r = paraEl?.getBoundingClientRect();
      const rect = r ? { top: r.top, left: r.left, bottom: r.bottom } : { top: 140, left: 320, bottom: 180 };
      const candidates: SelectionUnitCandidates = {
        ...computeSelectionUnits(para.text, para.text),
        defaultUnit: "paragraph",
      };
      onDismissMark();
      setPinnedSelection(null);
      void resolveAndOpenToolbar(
        para.page,
        para.text,
        "",
        "",
        rect,
        "paragraph",
        candidates
      ).then(() => {
        window.setTimeout(() => {
          const firstToolbarBtn = document.querySelector<HTMLButtonElement>(
            '[data-testid="pb-selection-toolbar"] button'
          );
          firstToolbarBtn?.focus();
        }, 40);
      });
    },
    [resolveAndOpenToolbar, setPinnedSelection, onDismissMark]
  );

  // J / K single-key paragraph navigation inside focused reader (§9.5, T-45)
  const handleReaderKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Escape") {
        setSelection(null);
        setPinnedSelection(null);
        if (returnPosition) clearReturnPosition();
        return;
      }
      if (!singleKeyEnabled) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && ["INPUT", "TEXTAREA", "SELECT"].includes(tgt.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "Enter" && focusedParaId) {
        const curPara = paragraphs.find((p) => p.id === focusedParaId);
        if (curPara) {
          e.preventDefault();
          e.stopPropagation();
          handleActivatePara(curPara);
          return;
        }
      }

      if (e.key === "j" || e.key === "J" || e.key === "k" || e.key === "K") {
        e.preventDefault();
        if (!paragraphs.length) return;
        const delta = e.key === "j" || e.key === "J" ? 1 : -1;
        const curIdx = focusedParaId
          ? paragraphs.findIndex((p) => p.id === focusedParaId)
          : paragraphs.findIndex((p) => p.page >= currentPage) - (delta > 0 ? 1 : 0);
        const nextIdx = Math.max(0, Math.min(paragraphs.length - 1, curIdx + delta));
        const nextPara = paragraphs[nextIdx];
        if (!nextPara) return;

        setFocusedParaId(nextPara.id);
        const minY = nextPara.bboxes.length ? Math.min(...nextPara.bboxes.map((b) => b[1])) : 0;
        const ratio = Math.max(0, Math.min(0.9, (minY - 40) / pageDims.height));
        jumpToPosition(nextPara.page, ratio);

        const immediateDom = scrollContainerRef.current?.querySelector<HTMLElement>(
          `[data-paragraph-id="${nextPara.id}"]`
        );
        if (immediateDom) {
          immediateDom.focus({ preventScroll: true });
        } else {
          window.setTimeout(() => {
            const domEl = scrollContainerRef.current?.querySelector<HTMLElement>(
              `[data-paragraph-id="${nextPara.id}"]`
            );
            domEl?.focus({ preventScroll: true });
          }, 60);
        }
      }
    },
    [
      singleKeyEnabled,
      paragraphs,
      focusedParaId,
      currentPage,
      pageDims.height,
      returnPosition,
      jumpToPosition,
      handleActivatePara,
      setSelection,
      setPinnedSelection,
      clearReturnPosition,
    ]
  );

  if (fileMissing) {
    return (
      <div
        id="pb-reader-main"
        tabIndex={-1}
        data-testid="pb-file-missing-banner"
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          padding: "32px",
          textAlign: "center",
          gap: "14px",
        }}
      >
        <p style={{ fontSize: "1.05rem", fontWeight: 600, margin: 0 }}>
          原始 PDF 文件已丢失，重新导入同一文件即可恢复
        </p>
        <p style={{ color: "var(--pb-text-muted)", margin: 0 }}>
          您已保存的笔记、问答记录与 Markdown 导出功能仍可正常使用。
        </p>
        <button
          type="button"
          onClick={onOpenImport}
          style={{
            minHeight: "36px",
            padding: "8px 18px",
            borderRadius: "6px",
            border: "none",
            background: "var(--pb-accent)",
            color: "var(--pb-accent-contrast)",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          重新导入 PDF 文件
        </button>
      </div>
    );
  }

  return (
    <div
      id="pb-reader-scroll"
      ref={scrollContainerRef}
      tabIndex={0}
      role="region"
      aria-label="PDF 论文阅读区"
      data-testid="pb-reader-scroll"
      onScroll={handleScroll}
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onDoubleClick={handleDoubleClick}
      onClick={(e) => {
        // Clicking empty area closes mark popover and clears selection mark
        onDismissMark();
        if (e.target === scrollContainerRef.current) {
          setSelection(null);
          setPinnedSelection(null);
        }
      }}
      onKeyDown={handleReaderKeyDown}
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        overflow: "auto",
        padding: "16px 12px 48px",
        background: "var(--pb-bg)",
        position: "relative",
        willChange: "scroll-position",
      }}
    >
      {!pdfDoc ? (
        <div style={{ padding: "40px", textAlign: "center", color: "var(--pb-text-muted)" }}>
          正在加载 PDF 页面…
        </div>
      ) : (
        Array.from({ length: paper.page_count }, (_, idx) => {
          const pageNum = idx + 1;
          const isNear = Math.abs(pageNum - currentPage) <= 2;
          const forceFail =
            forcedFailPage === pageNum && !recoveredFailPages.has(pageNum);
          const pinnedOnPage = pinnedSelection
            ? filterBboxesForPage(pinnedSelection.bboxes, pinnedSelection.anchor.page, pageNum)
            : EMPTY_BBOXES;
          // If user selected a cross-page paragraph, also show its continuation lines on the adjacent page!
          const crossPageSelBboxes =
            !pinnedOnPage.length &&
            selection?.unit === "paragraph" &&
            selection.anchor
              ? (() => {
                  const sp = paragraphs.find((p) => p.id === selection.anchor?.paragraph_id);
                  if (!sp || pageNum === selection.page) return EMPTY_BBOXES;
                  const bbs = filterBboxesForPage(sp.bboxes, sp.page, pageNum);
                  return bbs.length > 0 ? bbs : EMPTY_BBOXES;
                })()
              : EMPTY_BBOXES;
          const combinedPinnedOnPage =
            pinnedOnPage.length > 0 ? pinnedOnPage : crossPageSelBboxes;

          return (
            <PdfPageSlot
              key={pageNum}
              pdfDoc={pdfDoc}
              pageNumber={pageNum}
              scale={effectiveScale}
              baseWidth={pageDims.width}
              baseHeight={pageDims.height}
              isNearViewport={isNear}
              forceFailRender={forceFail}
              onRetryRender={handleRetryRender}
              pageParagraphs={paragraphsByPage.get(pageNum) ?? EMPTY_PARAGRAPHS}
              pageMarks={notesByPage.get(pageNum) ?? EMPTY_NOTES}
              onClickMark={onClickMark}
              focusedParaId={focusedParaId}
              onFocusPara={setFocusedParaId}
              onActivatePara={handleActivatePara}
              activeHighlight={activeHighlight}
              pinnedBboxes={combinedPinnedOnPage}
              chapterScopeIds={chapterScopeIds}
            />
          );
        })
      )}
    </div>
  );
});

export { fetchAllParagraphs };
