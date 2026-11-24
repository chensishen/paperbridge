import {
  AlertTriangle,
  FileWarning,
  Highlighter,
  Languages,
  MessageSquareText,
  Save,
} from "lucide-react";
import {
  GlobalWorkerOptions,
  TextLayer,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import {
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { api, ApiError } from "../api/client";
import { useAppStore } from "../store/useAppStore";
import type { Anchor, Paragraph } from "../types";

GlobalWorkerOptions.workerSrc = workerUrl;

interface ReaderProps {
  readerRef: RefObject<HTMLDivElement>;
}

interface ToolbarState {
  left: number;
  top: number;
  above: boolean;
}

interface HighlightState {
  paragraphId?: string;
  quote?: string;
}

export function PdfReader({ readerRef }: ReaderProps) {
  const paper = useAppStore((state) => state.paper);
  const reading = useAppStore((state) => state.reading);
  const jumpRequest = useAppStore((state) => state.jumpRequest);
  const selectionAnchor = useAppStore((state) => state.selectionAnchor);
  const setSelection = useAppStore((state) => state.setSelection);
  const setCurrentPage = useAppStore((state) => state.setCurrentPage);
  const [pdfDocument, setPdfDocument] = useState<PDFDocumentProxy | null>(null);
  const [loadError, setLoadError] = useState("");
  const [toolbar, setToolbar] = useState<ToolbarState | null>(null);
  const [highlight, setHighlight] = useState<HighlightState>({});
  const [formulaSelection, setFormulaSelection] = useState(false);
  const lastScrollFrame = useRef(0);

  useEffect(() => {
    if (!paper || paper.file_missing) {
      setPdfDocument(null);
      return;
    }
    let cancelled = false;
    let loadedDocument: PDFDocumentProxy | null = null;
    const task = getDocument({
      url: `/api/papers/${paper.id}/file`,
      withCredentials: false,
    });
    setLoadError("");
    task.promise.then(
      (loaded) => {
        loadedDocument = loaded;
        if (!cancelled) setPdfDocument(loaded);
      },
      (reason: unknown) => {
        if (!cancelled) {
          setLoadError(reason instanceof Error ? reason.message : "PDF 加载失败");
        }
      },
    );
    return () => {
      cancelled = true;
      // Let child page render tasks cancel before the shared PDF worker is torn down.
      window.setTimeout(() => {
        if (loadedDocument) {
          void loadedDocument.destroy();
        } else {
          void task.destroy();
        }
      }, 350);
    };
  }, [paper?.id, paper?.file_missing]);

  useEffect(() => {
    if (!jumpRequest || !readerRef.current) return;
    if (!jumpRequest.returning) {
      setHighlight(
        jumpRequest.paragraphId
          ? { paragraphId: jumpRequest.paragraphId, quote: jumpRequest.quote }
          : {},
      );
    } else {
      setHighlight({});
    }
    const timeout = window.setTimeout(() => {
      const root = readerRef.current;
      const page = root?.querySelector<HTMLElement>(`[data-page="${jumpRequest.page}"]`);
      if (!root || !page) return;
      const target =
        page.offsetTop +
        (jumpRequest.scrollRatio !== undefined
          ? jumpRequest.scrollRatio * page.offsetHeight
          : jumpRequest.paragraphId
            ? page.offsetHeight * 0.18
            : 0);
      root.scrollTo({ top: Math.max(0, target - 54), behavior: "auto" });
      if (jumpRequest.paragraphId) {
        window.setTimeout(() => {
          page
            .querySelector<HTMLElement>(`[data-paragraph-focus="${jumpRequest.paragraphId}"]`)
            ?.focus({ preventScroll: true });
        }, 80);
      }
    }, 120);
    return () => window.clearTimeout(timeout);
  }, [jumpRequest, readerRef]);

  useEffect(() => {
    if (!pdfDocument || !readerRef.current) return;
    const root = readerRef.current;
    const timeout = window.setTimeout(() => {
      const page = root.querySelector<HTMLElement>(`[data-page="${reading.page}"]`);
      if (page) {
        root.scrollTop =
          page.offsetTop + reading.scroll_ratio * page.offsetHeight - 54;
      }
    }, 160);
    return () => window.clearTimeout(timeout);
    // Only restore once after the document becomes ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfDocument]);

  useEffect(() => {
    const handleSelection = async (event?: Event) => {
      if (!paper) return;
      if (
        event?.target instanceof Element &&
        event.target.closest(".selection-toolbar")
      ) {
        return;
      }
      const selection = window.getSelection();
      const text = selection?.toString().trim() ?? "";
      if (!selection || selection.rangeCount === 0 || !text) {
        setToolbar(null);
        return;
      }
      const range = selection.getRangeAt(0);
      const startElement =
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement;
      const endElement =
        range.endContainer instanceof Element
          ? range.endContainer
          : range.endContainer.parentElement;
      const pageElement = startElement?.closest<HTMLElement>("[data-page]");
      if (!pageElement || endElement?.closest("[data-page]") !== pageElement) return;
      const page = Number(pageElement.dataset.page);
      const pageText = pageElement.querySelector(".page-text")?.textContent ?? "";
      const index = pageText.indexOf(text);
      const prefix = index > 0 ? pageText.slice(Math.max(0, index - 32), index) : "";
      const suffix =
        index >= 0 ? pageText.slice(index + text.length, index + text.length + 32) : "";
      const rect = range.getBoundingClientRect();
      setToolbar({
        left: Math.max(16, Math.min(window.innerWidth - 280, rect.left + rect.width / 2 - 130)),
        top: rect.bottom + 8,
        above: rect.bottom + 110 > window.innerHeight,
      });
      try {
        const anchor = await api.resolveAnchor(paper.id, page, text, prefix, suffix);
        setSelection(anchor);
        const paragraphs = await api.paragraphs(paper.id, page);
        setFormulaSelection(
          paragraphs.some(
            (paragraph) => anchor.paragraph_ids.includes(paragraph.id) && paragraph.has_formula,
          ),
        );
      } catch (error) {
        setSelection(null, true);
        useAppStore.getState().setStatus(
          error instanceof ApiError ? error.message : "无法定位所选文本，请重新选择",
        );
      }
    };
    document.addEventListener("mouseup", handleSelection);
    document.addEventListener("keyup", handleSelection);
    return () => {
      document.removeEventListener("mouseup", handleSelection);
      document.removeEventListener("keyup", handleSelection);
    };
  }, [paper, setSelection]);

  if (!paper) return null;
  if (paper.file_missing) {
    return (
      <section className="reader-empty reader-missing" aria-label="阅读区">
        <FileWarning size={38} aria-hidden="true" />
        <h2>原始 PDF 文件已丢失</h2>
        <p>重新导入同一文件即可恢复。笔记、已有回答与导出仍然可用。</p>
      </section>
    );
  }

  return (
    <section className="reader-shell" aria-label="PDF 阅读区">
      <div
        id="reader-region"
        ref={readerRef}
        className="reader-scroll"
        tabIndex={0}
        aria-label={`论文阅读区，当前第 ${reading.page} 页，共 ${paper.page_count} 页`}
        onScroll={(event) => {
          const root = event.currentTarget;
          if (lastScrollFrame.current) return;
          lastScrollFrame.current = window.requestAnimationFrame(() => {
            lastScrollFrame.current = 0;
            const marker = root.scrollTop + 90;
            const pages = Array.from(root.querySelectorAll<HTMLElement>("[data-page]"));
            const current =
              pages.find((page) => page.offsetTop <= marker && page.offsetTop + page.offsetHeight > marker) ??
              pages[0];
            if (!current) return;
            const pageNumber = Number(current.dataset.page);
            const ratio = Math.max(
              0,
              Math.min(1, (marker - current.offsetTop) / Math.max(1, current.offsetHeight)),
            );
            setCurrentPage(pageNumber, ratio);
          });
        }}
      >
        {loadError ? (
          <div className="reader-error" role="alert">
            <AlertTriangle size={24} aria-hidden="true" />
            <strong>PDF 加载失败</strong>
            <span>{loadError}</span>
          </div>
        ) : null}
        {!pdfDocument && !loadError ? <div className="reader-loading">正在准备论文页面…</div> : null}
        {pdfDocument
          ? Array.from({ length: paper.page_count }, (_, index) => (
              <PdfPage
                key={index + 1}
                document={pdfDocument}
                paperId={paper.id}
                pageNumber={index + 1}
                scale={reading.scale}
                selectionParagraphIds={selectionAnchor?.paragraph_ids ?? []}
                highlight={highlight}
                rootRef={readerRef}
              />
            ))
          : null}
      </div>
      {toolbar && selectionAnchor ? (
        <SelectionToolbar
          anchor={selectionAnchor}
          toolbar={toolbar}
          hasFormula={formulaSelection}
          onClose={() => {
            setToolbar(null);
            setSelection(null);
            window.getSelection()?.removeAllRanges();
          }}
        />
      ) : null}
    </section>
  );
}

interface PdfPageProps {
  document: PDFDocumentProxy;
  paperId: string;
  pageNumber: number;
  scale: number;
  selectionParagraphIds: string[];
  highlight: HighlightState;
  rootRef: RefObject<HTMLDivElement>;
}

function PdfPage({
  document,
  paperId,
  pageNumber,
  scale,
  selectionParagraphIds,
  highlight,
  rootRef,
}: PdfPageProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [paragraphs, setParagraphs] = useState<Paragraph[]>([]);
  const [visible, setVisible] = useState(pageNumber <= 2);
  const [renderError, setRenderError] = useState("");
  const [renderNonce, setRenderNonce] = useState(0);
  const pageHeight = page ? page.view[3] - page.view[1] : 792;

  useEffect(() => {
    const node = shellRef.current;
    if (!node || !rootRef.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      { root: rootRef.current, rootMargin: "900px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [rootRef]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void Promise.all([document.getPage(pageNumber), api.paragraphs(paperId, pageNumber)])
      .then(([loadedPage, items]) => {
        if (!cancelled) {
          setPage(loadedPage);
          setParagraphs(items);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setRenderError(error instanceof Error ? error.message : "此页加载失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [document, paperId, pageNumber, visible, renderNonce]);

  const viewport = page?.getViewport({ scale: scale * 1.15 });

  useEffect(() => {
    if (!page || !viewport || !canvasRef.current || !textLayerRef.current) return;
    const failPage = Number(new URLSearchParams(location.search).get("pb_fail_page"));
    if (failPage === pageNumber) {
      setRenderError("此页渲染失败");
      return;
    }
    let cancelled = false;
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d");
    if (!context) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    const textLayerElement = textLayerRef.current;
    textLayerElement.replaceChildren();
    textLayerElement.style.width = `${viewport.width}px`;
    textLayerElement.style.height = `${viewport.height}px`;
    setRenderError("");

    const renderTask = page.render({
      canvasContext: context,
      viewport,
      transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
    });
    const textLayer = new TextLayer({
      textContentSource: page.streamTextContent(),
      container: textLayerElement,
      viewport,
    });
    Promise.all([renderTask.promise, textLayer.render()])
      .then(() => {
        if (cancelled) return;
        const layerRect = textLayerElement.getBoundingClientRect();
        const spans = Array.from(textLayerElement.querySelectorAll<HTMLElement>("span"));
        for (const span of spans) {
          const rect = span.getBoundingClientRect();
          const centerX = rect.left - layerRect.left + rect.width / 2;
          const centerY = rect.top - layerRect.top + rect.height / 2;
          const owner = paragraphs.find((paragraph) =>
            paragraph.bboxes.some((box) => {
              const [x0, y0, x1, y1] = toViewportBox(box, viewport, pageHeight);
              return centerX >= Math.min(x0, x1) && centerX <= Math.max(x0, x1) &&
                centerY >= Math.min(y0, y1) && centerY <= Math.max(y0, y1);
            }),
          );
          if (owner) {
            span.dataset.paragraphId = owner.id;
            if (highlight.paragraphId === owner.id) span.classList.add("evidence-text");
            if (selectionParagraphIds.includes(owner.id)) span.classList.add("selected-text");
            if (
              highlight.paragraphId === owner.id &&
              highlight.quote &&
              highlight.quote.length > 4 &&
              span.textContent &&
              highlight.quote.includes(span.textContent.trim())
            ) {
              span.classList.add("evidence-quote");
            }
          }
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setRenderError(error instanceof Error ? error.message : "此页渲染失败");
        }
      });
    return () => {
      cancelled = true;
      renderTask.cancel();
      textLayer.cancel();
    };
  }, [page, viewport, paragraphs, highlight, selectionParagraphIds, pageNumber, pageHeight]);

  return (
    <article
      ref={shellRef}
      className="pdf-page"
      data-page={pageNumber}
      aria-label={`第 ${pageNumber} 页`}
    >
      <div className="page-number-rail" aria-hidden="true">
        {pageNumber}
      </div>
      <div
        className="page-surface"
        style={viewport ? { width: viewport.width, height: viewport.height } : undefined}
      >
        {renderError ? (
          <div className="page-render-error" role="alert">
            <AlertTriangle size={20} aria-hidden="true" />
            <strong>此页渲染失败</strong>
            <span>{renderError}</span>
            <button
              type="button"
              className="button small secondary"
              onClick={() => {
                setRenderError("");
                setRenderNonce((value) => value + 1);
              }}
            >
              重试
            </button>
          </div>
        ) : null}
        <canvas ref={canvasRef} className="pdf-canvas" aria-hidden="true" />
        <div ref={textLayerRef} className="page-text textLayer" />
        {paragraphs.map((paragraph) => (
          <button
            key={paragraph.id}
            type="button"
            className="paragraph-focus"
            data-paragraph-focus={paragraph.id}
            aria-label={`段落：${paragraph.text.slice(0, 80)}`}
            style={focusStyle(paragraph, viewport, pageHeight)}
            onClick={(event) => {
              event.preventDefault();
              const selection = useAppStore.getState();
              if (!selection.paper) return;
              void api
                .resolveAnchor(selection.paper.id, pageNumber, paragraph.text, "", "")
                .then((anchor) => selection.setSelection(anchor));
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              const state = useAppStore.getState();
              if (!state.paper) return;
              void api
                .resolveAnchor(state.paper.id, pageNumber, paragraph.text, "", "")
                .then((anchor) => state.setSelection(anchor));
            }}
          />
        ))}
        {paragraphs.map((paragraph) =>
          paragraph.bboxes.map((box, index) => {
            const line = viewport ? toViewportBox(box, viewport, pageHeight) : box;
            const selected = selectionParagraphIds.includes(paragraph.id);
            const isHighlighted =
              highlight.paragraphId === paragraph.id || selected;
            if (!isHighlighted) return null;
            return (
              <span
                key={`${paragraph.id}-${index}`}
                className={`paragraph-highlight ${highlight.paragraphId === paragraph.id ? "evidence" : "selection"}`}
                style={{
                  left: Math.min(line[0], line[2]),
                  top: Math.min(line[1], line[3]),
                  width: Math.abs(line[2] - line[0]),
                  height: Math.abs(line[3] - line[1]),
                }}
              />
            );
          }),
        )}
      </div>
    </article>
  );
}

function focusStyle(
  paragraph: Paragraph,
  viewport: ReturnType<PDFPageProxy["getViewport"]> | undefined,
  pageHeight: number,
) {
  if (!viewport || !paragraph.bboxes.length) return { display: "none" };
  const boxes = paragraph.bboxes.map((box) => toViewportBox(box, viewport, pageHeight));
  const left = Math.min(...boxes.map((box) => Math.min(box[0], box[2])));
  const top = Math.min(...boxes.map((box) => Math.min(box[1], box[3])));
  const right = Math.max(...boxes.map((box) => Math.max(box[0], box[2])));
  const bottom = Math.max(...boxes.map((box) => Math.max(box[1], box[3])));
  return { left, top, width: right - left, height: bottom - top };
}

function toViewportBox(
  box: number[],
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
  pageHeight: number,
): number[] {
  return viewport.convertToViewportRectangle([
    box[0],
    pageHeight - box[3],
    box[2],
    pageHeight - box[1],
  ]);
}

function SelectionToolbar({
  anchor,
  toolbar,
  hasFormula,
  onClose,
}: {
  anchor: Anchor;
  toolbar: ToolbarState;
  hasFormula: boolean;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState("");
  const runExplain = useAppStore((state) => state.runExplain);
  const runTranslation = useAppStore((state) => state.runSelectionTranslation);
  const saveNote = useAppStore((state) => state.saveSelectionNote);
  const watchJob = useAppStore((state) => state.watchJob);
  const toggleAssistant = useAppStore((state) => state.toggleAssistant);
  const setAssistantTab = useAppStore((state) => state.setAssistantTab);
  const setStatus = useAppStore((state) => state.setStatus);
  const prefs = readAiPrefs();

  const explain = async () => {
    setBusy("explain");
    try {
      const job = await runExplain(prefs.level, prefs.language);
      toggleAssistant(true);
      setAssistantTab("qa");
      void watchJob(job);
      setStatus("已提交解释任务");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "解释任务提交失败");
    } finally {
      setBusy("");
    }
  };
  const translate = async () => {
    setBusy("translate");
    try {
      const job = await runTranslation();
      toggleAssistant(true);
      setAssistantTab("translation");
      void watchJob(job);
      setStatus("已提交选区翻译");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "翻译任务提交失败");
    } finally {
      setBusy("");
    }
  };
  const save = async () => {
    try {
      await saveNote();
      setStatus("已保存为笔记");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "保存笔记失败");
    }
  };

  return (
    <div
      className="selection-toolbar"
      role="toolbar"
      aria-label="选中文本操作"
      style={{
        left: toolbar.left,
        top: toolbar.above ? toolbar.top - 118 : toolbar.top,
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
        if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
        );
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          event.key === "ArrowRight"
            ? buttons[(index + 1) % buttons.length]
            : buttons[(index - 1 + buttons.length) % buttons.length];
        next?.focus();
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <p className="selection-preview">{anchor.quote.slice(0, 40)}{anchor.quote.length > 40 ? "…" : ""}</p>
      {hasFormula ? (
        <p className="formula-warning">
          <AlertTriangle size={13} aria-hidden="true" /> 包含公式，AI 结果可能不准确
        </p>
      ) : null}
      <div>
        <button type="button" onClick={() => void explain()} disabled={Boolean(busy)}>
          <Highlighter size={15} aria-hidden="true" />
          解释
        </button>
        <button
          type="button"
          onClick={() => {
            toggleAssistant(true);
            setAssistantTab("qa");
            window.setTimeout(() => document.getElementById("ask-input")?.focus(), 50);
          }}
        >
          <MessageSquareText size={15} aria-hidden="true" />
          提问
        </button>
        <button type="button" onClick={() => void translate()} disabled={Boolean(busy)}>
          <Languages size={15} aria-hidden="true" />
          翻译
        </button>
        <button type="button" onClick={() => void save()}>
          <Save size={15} aria-hidden="true" />
          保存
        </button>
      </div>
    </div>
  );
}

function readAiPrefs(): { level: "intro" | "academic"; language: "zh" | "en" } {
  try {
    const value = JSON.parse(localStorage.getItem("pb:ai-prefs") ?? "{}") as {
      level?: "intro" | "academic";
      language?: "zh" | "en";
    };
    return { level: value.level ?? "intro", language: value.language ?? "zh" };
  } catch {
    return { level: "intro", language: "zh" };
  }
}
