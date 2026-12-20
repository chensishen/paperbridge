import { useCallback, useEffect, useRef, useState } from "react";
import {
  AnswerItem,
  apiFetch,
  ChapterItem,
  checkHealthApi,
  deletePaperApi,
  DeletePreview,
  fetchAllParagraphs,
  getDeletePreviewApi,
  getProviderSettingsApi,
  listAnswersApi,
  listNotesApi,
  NoteItem,
  openPaperApi,
  PaperSummary,
  ParagraphItem,
  ProviderSettings,
  ReadingOrder,
  ReadingSession,
  reparsePaperApi,
} from "../api/client";
import { clearNoteDraft } from "../components/NotesPanel";
import { useAppStore } from "../store/appStore";

interface CurrentPaperResponse {
  paper: PaperSummary | null;
  chapters?: ChapterItem[];
  reading_session?: ReadingSession;
}

interface UsePaperWorkspaceParams {
  runWithDraftGuard: (action: () => void) => void;
  onPaperSwitched: () => void;
  onNoPaper: () => void;
  onReparseResetSelection: () => void;
  onCloseImportModal: () => void;
}

export function usePaperWorkspace({
  runWithDraftGuard,
  onPaperSwitched,
  onNoPaper,
  onReparseResetSelection,
  onCloseImportModal,
}: UsePaperWorkspaceParams) {
  const [currentPaper, setCurrentPaper] = useState<PaperSummary | null>(null);
  const [chapters, setChapters] = useState<ChapterItem[]>([]);
  const [initialSession, setInitialSession] = useState<ReadingSession | null>(null);
  const [paragraphs, setParagraphs] = useState<ParagraphItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [answers, setAnswers] = useState<AnswerItem[]>([]);
  const [papersList, setPapersList] = useState<PaperSummary[]>([]);
  const [providerSettings, setProviderSettings] = useState<ProviderSettings | null>(null);
  const [readingOrder, setReadingOrder] = useState<ReadingOrder>("auto");
  const [reparsingPaper, setReparsingPaper] = useState(false);
  const [deletePaperPreview, setDeletePaperPreview] = useState<DeletePreview | null>(null);

  const currentPaperIdRef = useRef<string | null>(null);
  currentPaperIdRef.current = currentPaper?.id ?? null;

  const {
    backendOffline,
    setBackendOffline,
    announce,
    setInlineNavError,
    resetForNewPaper,
  } = useAppStore();

  const reloadProviderSettings = useCallback(async (): Promise<ProviderSettings> => {
    const ps = await getProviderSettingsApi();
    setBackendOffline(false);
    setProviderSettings(ps);
    return ps;
  }, [setBackendOffline]);

  const refreshProviderSettings = useCallback(async () => {
    try {
      await reloadProviderSettings();
    } catch {
      // ignore offline
    }
  }, [reloadProviderSettings]);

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
          setInitialSession(null);
          onNoPaper();
          return;
        }

        const isSamePaper = currentPaperIdRef.current === cur.paper.id;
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
            onPaperSwitched();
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
    [onNoPaper, onPaperSwitched, resetForNewPaper, setBackendOffline]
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
        const res = await checkHealthApi();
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

  const retryHealthNow = useCallback(async () => {
    try {
      const r = await checkHealthApi();
      if (r.ok) {
        setBackendOffline(false);
        announce("已恢复与本地服务的连接");
      }
    } catch {
      // remain offline
    }
  }, [setBackendOffline, announce]);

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
        onReparseResetSelection();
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
    [currentPaper, loadPaperData, onReparseResetSelection, setInlineNavError, announce]
  );

  const handleImported = useCallback(
    async (info: { paperId: string; alreadyImported: boolean; fileRestored: boolean }) => {
      onCloseImportModal();
      if (info.fileRestored) {
        announce("原始 PDF 文件已恢复，可继续阅读。");
      } else if (info.alreadyImported) {
        announce("该论文已导入，已切换至该论文。");
      } else {
        announce("论文导入完成。");
      }
      await loadPaperData(info.fileRestored);
    },
    [announce, loadPaperData, onCloseImportModal]
  );

  const handleOpenPaper = useCallback(
    async (paperId: string) => {
      await openPaperApi(paperId);
      await loadPaperData();
    },
    [loadPaperData]
  );

  const handleRequestDeletePaper = useCallback(
    (p: PaperSummary) => {
      runWithDraftGuard(async () => {
        try {
          const preview = await getDeletePreviewApi(p.id);
          setDeletePaperPreview(preview);
        } catch {
          setInlineNavError("获取论文删除信息失败。");
        }
      });
    },
    [runWithDraftGuard, setInlineNavError]
  );

  const handleConfirmDeletePaper = useCallback(async () => {
    if (!deletePaperPreview) return;
    const targetId = deletePaperPreview.paper_id;
    setDeletePaperPreview(null);
    try {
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
  }, [deletePaperPreview, currentPaper?.id, notes, announce, loadPaperData, setInlineNavError]);

  return {
    currentPaper,
    chapters,
    initialSession,
    paragraphs,
    notes,
    setNotes,
    answers,
    setAnswers,
    papersList,
    providerSettings,
    readingOrder,
    reparsingPaper,
    deletePaperPreview,
    setDeletePaperPreview,
    refreshProviderSettings,
    reloadProviderSettings,
    loadPaperData,
    retryHealthNow,
    handleReparsePaper,
    handleImported,
    handleOpenPaper,
    handleRequestDeletePaper,
    handleConfirmDeletePaper,
  };
}
