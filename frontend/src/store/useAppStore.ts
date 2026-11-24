import { create } from "zustand";
import { api, ApiError, flattenChapters, pollJob } from "../api/client";
import type {
  Anchor,
  Answer,
  Chapter,
  Job,
  Note,
  Paper,
  Provider,
  ReadingSession,
  Scopes,
  SearchHit,
  TranslationItem,
} from "../types";

type SidebarTab = "toc" | "search" | "notes";
type AssistantTab = "qa" | "translation";
type ScopeType = "selection" | "chapter" | "paper";

interface JumpRequest {
  page: number;
  scrollRatio?: number;
  paragraphId?: string;
  quote?: string;
  nonce: number;
  returning?: boolean;
}

interface ReturnPosition {
  page: number;
  scrollRatio: number;
  scale: number;
  trigger: HTMLElement | null;
}

interface AppState {
  paper: Paper | null;
  papers: Paper[];
  chapters: Chapter[];
  flatChapters: Chapter[];
  reading: ReadingSession;
  readingLoaded: boolean;
  provider: Provider | null;
  answers: Answer[];
  notes: Note[];
  selectedNoteId: string | null;
  searchResults: SearchHit[];
  searchState: "idle" | "loading" | "ready" | "error";
  searchError: string | null;
  selectionAnchor: Anchor | null;
  selectionUnresolved: boolean;
  scopes: Scopes | null;
  sidebarTab: SidebarTab;
  assistantTab: AssistantTab;
  sidebarOpen: boolean;
  assistantOpen: boolean;
  assistantBadge: string | null;
  activeJobs: Record<string, Job>;
  jumpRequest: JumpRequest | null;
  returnPosition: ReturnPosition | null;
  online: boolean;
  statusMessage: string;
  translationItems: TranslationItem[];
  translationLoading: boolean;
  glossary: Array<{ id: string; term_en: string; term_zh: string; note: string | null }>;
  hydrate: () => Promise<void>;
  loadPaper: (paperId: string) => Promise<void>;
  setCurrentPage: (page: number, scrollRatio?: number) => void;
  setScale: (scale: number) => void;
  setSelection: (anchor: Anchor | null, unresolved?: boolean) => void;
  setScopes: (scopes: Scopes) => void;
  setSidebarTab: (tab: SidebarTab) => void;
  setAssistantTab: (tab: AssistantTab) => void;
  toggleSidebar: (open?: boolean) => void;
  toggleAssistant: (open?: boolean) => void;
  jumpTo: (page: number, options?: { paragraphId?: string; quote?: string; trigger?: HTMLElement | null }) => void;
  returnToPrevious: () => void;
  clearReturnPosition: () => void;
  search: (query: string) => Promise<void>;
  runAsk: (question: string, scopeType: ScopeType, language: "zh" | "en") => Promise<string>;
  runExplain: (level: "intro" | "academic", language: "zh" | "en") => Promise<string>;
  runSelectionTranslation: () => Promise<string>;
  runChapterTranslation: (chapterId: string, force?: boolean) => Promise<string>;
  runPaperTranslation: (force?: boolean) => Promise<string>;
  watchJob: (jobId: string) => Promise<Job>;
  cancelJob: (jobId: string) => Promise<void>;
  retryJob: (jobId: string) => Promise<string>;
  saveSelectionNote: (annotation?: string) => Promise<Note>;
  saveTranslationNote: (job: Job) => Promise<Note>;
  saveAnswerNote: (answer: Answer) => Promise<Note>;
  updateNote: (noteId: string, annotation: string) => Promise<void>;
  deleteNote: (noteId: string) => Promise<void>;
  selectNote: (noteId: string | null) => void;
  refreshNotes: () => Promise<void>;
  refreshAnswers: () => Promise<void>;
  loadTranslations: (chapterId: string) => Promise<void>;
  loadGlossary: () => Promise<void>;
  setStatus: (message: string) => void;
  setOnline: (online: boolean) => void;
  setAssistantBadge: (badge: string | null) => void;
  clearPaper: () => void;
}

const initialLayout = (): { sidebarOpen: boolean; assistantOpen: boolean; sidebarTab: SidebarTab } => {
  try {
    const stored = JSON.parse(localStorage.getItem("pb:layout") ?? "{}") as {
      sidebarOpen?: boolean;
      assistantOpen?: boolean;
      sidebarTab?: SidebarTab;
    };
    return {
      sidebarOpen: stored.sidebarOpen ?? window.innerWidth >= 960,
      assistantOpen: stored.assistantOpen ?? window.innerWidth >= 1280,
      sidebarTab: stored.sidebarTab ?? "toc",
    };
  } catch {
    return { sidebarOpen: true, assistantOpen: true, sidebarTab: "toc" };
  }
};

const saveLayout = (state: Pick<AppState, "sidebarOpen" | "assistantOpen" | "sidebarTab">) => {
  localStorage.setItem(
    "pb:layout",
    JSON.stringify({
      sidebarOpen: state.sidebarOpen,
      assistantOpen: state.assistantOpen,
      sidebarTab: state.sidebarTab,
    }),
  );
};

let saveReadingTimer = 0;

export const useAppStore = create<AppState>((set, get) => ({
  paper: null,
  papers: [],
  chapters: [],
  flatChapters: [],
  reading: { page: 1, scroll_ratio: 0, scale: 1 },
  readingLoaded: false,
  provider: null,
  answers: [],
  notes: [],
  selectedNoteId: null,
  searchResults: [],
  searchState: "idle",
  searchError: null,
  selectionAnchor: null,
  selectionUnresolved: false,
  scopes: null,
  ...initialLayout(),
  assistantTab: "qa",
  assistantBadge: null,
  activeJobs: {},
  jumpRequest: null,
  returnPosition: null,
  online: true,
  statusMessage: "",
  translationItems: [],
  translationLoading: false,
  glossary: [],

  hydrate: async () => {
    try {
      const [current, provider, papers] = await Promise.all([
        api.current(),
        api.provider(),
        api.papers(),
      ]);
      const paper = current.paper;
      const chapters = current.chapters ?? [];
      set({
        paper,
        papers,
        chapters,
        flatChapters: flattenChapters(chapters),
        reading: current.reading_session ?? { page: 1, scroll_ratio: 0, scale: 1 },
        readingLoaded: true,
        provider,
        online: true,
      });
      if (paper) {
        await Promise.all([get().refreshAnswers(), get().refreshNotes(), get().loadGlossary()]);
      }
    } catch (error) {
      set({ online: false, readingLoaded: true, statusMessage: errorMessage(error) });
    }
  },

  loadPaper: async (paperId) => {
    await api.openPaper(paperId);
    set({
      selectionAnchor: null,
      selectionUnresolved: false,
      answers: [],
      notes: [],
      searchResults: [],
      translationItems: [],
      selectedNoteId: null,
    });
    await get().hydrate();
  },

  setCurrentPage: (page, scrollRatio) => {
    const { paper, reading, selectionAnchor, selectionUnresolved } = get();
    if (!paper) return;
    const next = { ...reading, page, scroll_ratio: scrollRatio ?? reading.scroll_ratio };
    set({ reading: next });
    if (selectionAnchor) {
      const selectionStillHere = selectionAnchor.page !== page;
      if (selectionStillHere) set({ selectionAnchor: null, selectionUnresolved: false });
    }
    window.clearTimeout(saveReadingTimer);
    saveReadingTimer = window.setTimeout(() => {
      void api.saveReading(paper.id, {
        page: next.page,
        scroll_ratio: next.scroll_ratio,
        scale: next.scale,
      }).catch(() => undefined);
    }, 500);
  },

  setScale: (scale) => {
    const { paper, reading } = get();
    const next = { ...reading, scale: Math.max(0.5, Math.min(3, scale)) };
    set({ reading: next });
    if (paper) {
      window.clearTimeout(saveReadingTimer);
      saveReadingTimer = window.setTimeout(() => {
        void api.saveReading(paper.id, {
          page: next.page,
          scroll_ratio: next.scroll_ratio,
          scale: next.scale,
        }).catch(() => undefined);
      }, 500);
    }
  },

  setSelection: (anchor, unresolved = false) => {
    set({
      selectionAnchor: anchor,
      selectionUnresolved: unresolved,
      assistantTab: "qa",
    });
  },

  setScopes: (scopes) => set({ scopes }),

  setSidebarTab: (sidebarTab) => {
    const next = {
      sidebarTab,
      sidebarOpen: true,
      assistantOpen: get().assistantOpen,
    };
    set(next);
    saveLayout({ ...get(), ...next });
  },

  setAssistantTab: (assistantTab) => set({ assistantTab }),

  toggleSidebar: (open) => {
    const sidebarOpen = open ?? !get().sidebarOpen;
    const next = {
      sidebarOpen,
      assistantOpen:
        sidebarOpen && window.innerWidth < 960 ? false : get().assistantOpen,
    };
    set(next);
    saveLayout({ ...get(), ...next });
  },

  toggleAssistant: (open) => {
    const assistantOpen = open ?? !get().assistantOpen;
    const next = {
      assistantOpen,
      sidebarOpen:
        assistantOpen && window.innerWidth < 960 ? false : get().sidebarOpen,
      assistantBadge: open ? null : get().assistantBadge,
    };
    set(next);
    saveLayout({ ...get(), ...next });
  },

  jumpTo: (page, options = {}) => {
    const { reading, returnPosition, paper } = get();
    if (!paper) return;
    const shouldRecord =
      !returnPosition ||
      Math.abs(returnPosition.page - reading.page) > 1 ||
      Math.abs(returnPosition.scrollRatio - reading.scroll_ratio) > 0.05;
    if (shouldRecord) {
      set({
        returnPosition: {
          page: reading.page,
          scrollRatio: reading.scroll_ratio,
          scale: reading.scale,
          trigger: options.trigger ?? (document.activeElement as HTMLElement | null),
        },
      });
    }
    set({
      reading: { ...get().reading, page },
      jumpRequest: {
        page,
        paragraphId: options.paragraphId,
        quote: options.quote,
        nonce: Date.now(),
      },
    });
  },

  returnToPrevious: () => {
    const position = get().returnPosition;
    if (!position) return;
    set({
      reading: { ...get().reading, page: position.page, scale: position.scale },
      jumpRequest: {
        page: position.page,
        scrollRatio: position.scrollRatio,
        nonce: Date.now(),
        returning: true,
      },
      returnPosition: null,
    });
    window.setTimeout(() => position.trigger?.focus(), 320);
  },

  clearReturnPosition: () => set({ returnPosition: null }),

  search: async (query) => {
    const paper = get().paper;
    if (!paper) return;
    if (!query.trim()) {
      set({ searchResults: [], searchState: "idle", searchError: null });
      return;
    }
    set({ searchState: "loading", searchError: null });
    const previous = get().searchResults;
    try {
      const result = await api.search(paper.id, query.trim());
      set({ searchResults: result.items, searchState: "ready" });
    } catch (error) {
      set({
        searchResults: previous,
        searchState: "error",
        searchError: errorMessage(error),
      });
    }
  },

  runAsk: async (question, scopeType, language) => {
    const { paper, selectionAnchor, flatChapters, reading } = get();
    if (!paper) throw new Error("请先导入论文。");
    const chapter = currentChapter(flatChapters, reading.page);
    const job = await api.ask(paper.id, {
      question,
      scope_type: scopeType,
      anchor: scopeType === "selection" ? selectionAnchor : null,
      chapter_id: scopeType === "chapter" ? chapter?.id : null,
      answer_language: language,
    });
    return job.job_id;
  },

  runExplain: async (level, language) => {
    const { paper, selectionAnchor } = get();
    if (!paper || !selectionAnchor) throw new Error("请先在原文中选择文本。");
    const job = await api.explain(paper.id, selectionAnchor, level, language);
    return job.job_id;
  },

  runSelectionTranslation: async () => {
    const { paper, selectionAnchor } = get();
    if (!paper || !selectionAnchor) throw new Error("请先在原文中选择文本。");
    const job = await api.translate(paper.id, { anchor: selectionAnchor });
    return job.job_id;
  },

  runChapterTranslation: async (chapterId, force = false) => {
    const paper = get().paper;
    if (!paper) throw new Error("请先导入论文。");
    const job = await api.translate(paper.id, { chapter_id: chapterId, force });
    return job.job_id;
  },

  runPaperTranslation: async (force = false) => {
    const paper = get().paper;
    if (!paper) throw new Error("请先导入论文。");
    const job = await api.translate(paper.id, { scope: "paper", force });
    return job.job_id;
  },

  watchJob: async (jobId) => {
    set((state) => ({ activeJobs: { ...state.activeJobs, [jobId]: { id: jobId } as Job } }));
    try {
      const job = await pollJob(jobId, (next) =>
        set((state) => ({ activeJobs: { ...state.activeJobs, [jobId]: next } })),
      );
      set((state) => ({ activeJobs: { ...state.activeJobs, [jobId]: job } }));
      if (job.status === "succeeded") {
        if (job.kind === "ask" || job.kind === "explain") {
          await get().refreshAnswers();
          get().setAssistantBadge("新回答");
        }
        if (job.kind === "translate") {
          const result = job.result as { text?: string } | null;
          if (result?.text) get().setAssistantBadge("翻译完成");
        }
      } else if (job.status === "failed") {
        get().setAssistantBadge("失败");
      }
      return job;
    } catch (error) {
      set({ online: false });
      throw error;
    }
  },

  cancelJob: async (jobId) => {
    const job = await api.cancelJob(jobId);
    set((state) => ({ activeJobs: { ...state.activeJobs, [jobId]: job } }));
  },

  retryJob: async (jobId) => {
    const job = await api.retryJob(jobId);
    void get().watchJob(job.job_id);
    return job.job_id;
  },

  saveSelectionNote: async (annotation = "") => {
    const { paper, selectionAnchor } = get();
    if (!paper || !selectionAnchor) throw new Error("请先在原文中选择文本。");
    const note = await api.createNote(paper.id, {
      anchor: selectionAnchor,
      annotation,
    });
    set((state) => ({
      notes: [...state.notes, note].sort(noteSort),
      selectedNoteId: note.id,
      sidebarTab: "notes",
      sidebarOpen: true,
    }));
    return note;
  },

  saveTranslationNote: async (job) => {
    const { paper, selectionAnchor } = get();
    if (!paper || !selectionAnchor) throw new Error("请先在原文中选择文本。");
    const result = job.result as
      | { text?: string; demo?: boolean; provider?: string; scope_label?: string }
      | null;
    if (!result?.text) throw new Error("翻译结果不可用。");
    const note = await api.createNote(paper.id, {
      anchor: selectionAnchor,
      assist_text: result.text,
      assist_kind: "translation",
      assist_meta: {
        scope_type: "selection",
        scope_label: result.scope_label ?? `选中文本 · 第 ${selectionAnchor.page} 页`,
        language: "zh",
        provider: result.provider ?? "mock",
        demo: Boolean(result.demo),
      },
    });
    set((state) => ({
      notes: [...state.notes, note].sort(noteSort),
      selectedNoteId: note.id,
      sidebarTab: "notes",
      sidebarOpen: true,
    }));
    return note;
  },

  saveAnswerNote: async (answer) => {
    const { paper } = get();
    if (!paper) throw new Error("请先导入论文。");
    const evidence = answer.evidence[0];
    if (!evidence) throw new Error("证据不足的回答不能保存为带依据的笔记。");
    const anchor = await buildAnchorFromEvidence(paper.id, evidence.page, evidence.paragraph_id, evidence.quote);
    const note = await api.createNote(paper.id, {
      anchor,
      assist_kind: answer.kind,
      assist_ref: answer.id,
    });
    set((state) => ({
      notes: [...state.notes, note].sort(noteSort),
      selectedNoteId: note.id,
      sidebarTab: "notes",
      sidebarOpen: true,
    }));
    return note;
  },

  updateNote: async (noteId, annotation) => {
    const note = await api.updateNote(noteId, annotation);
    set((state) => ({
      notes: state.notes.map((item) => (item.id === noteId ? note : item)),
    }));
    localStorage.removeItem(`pb:draft:note:${noteId}`);
  },

  deleteNote: async (noteId) => {
    await api.deleteNote(noteId);
    localStorage.removeItem(`pb:draft:note:${noteId}`);
    set((state) => {
      const notes = state.notes.filter((item) => item.id !== noteId);
      return {
        notes,
        selectedNoteId: state.selectedNoteId === noteId ? (notes[0]?.id ?? null) : state.selectedNoteId,
        statusMessage: "已删除 1 条笔记",
      };
    });
  },

  selectNote: (noteId) => set({ selectedNoteId: noteId }),

  refreshNotes: async () => {
    const paper = get().paper;
    if (!paper) return;
    const notes = await api.notes(paper.id);
    set({ notes, selectedNoteId: get().selectedNoteId ?? notes[0]?.id ?? null });
  },

  refreshAnswers: async () => {
    const paper = get().paper;
    if (!paper) return;
    const answers = await api.answers(paper.id);
    set({ answers });
  },

  loadTranslations: async (chapterId) => {
    const paper = get().paper;
    if (!paper) return;
    set({ translationLoading: true });
    try {
      const result = await api.translations(paper.id, chapterId);
      set({ translationItems: result.items, translationLoading: false });
    } catch (error) {
      set({ translationLoading: false, statusMessage: errorMessage(error) });
    }
  },

  loadGlossary: async () => {
    const paper = get().paper;
    if (!paper) return;
    try {
      set({ glossary: await api.glossary(paper.id) });
    } catch {
      set({ glossary: [] });
    }
  },

  setStatus: (statusMessage) => set({ statusMessage }),
  setOnline: (online) => set({ online }),
  setAssistantBadge: (assistantBadge) =>
    set((state) => ({
      assistantBadge,
      assistantOpen: assistantBadge && !state.assistantOpen ? state.assistantOpen : state.assistantOpen,
    })),
  clearPaper: () =>
    set({
      paper: null,
      chapters: [],
      flatChapters: [],
      answers: [],
      notes: [],
      selectedNoteId: null,
      selectionAnchor: null,
      scopes: null,
      translationItems: [],
    }),
}));

function errorMessage(error: unknown): string {
  if (error instanceof ApiError || error instanceof Error) return error.message;
  return "操作失败，请稍后重试。";
}

export function currentChapter(chapters: Chapter[], page: number): Chapter | null {
  const matches = chapters.filter((chapter) => chapter.page_start <= page && page <= chapter.page_end);
  if (!matches.length) return null;
  return matches.sort((a, b) => b.page_start - a.page_start || b.level - a.level)[0];
}

function noteSort(a: Note, b: Note): number {
  return a.page - b.page || a.created_at.localeCompare(b.created_at);
}

async function buildAnchorFromEvidence(
  paperId: string,
  page: number,
  paragraphId: string,
  quote: string,
): Promise<Anchor> {
  const paragraphs = await api.paragraphs(paperId, page);
  const paragraph = paragraphs.find((item) => item.id === paragraphId);
  if (!paragraph) {
    throw new Error("无法读取证据所在段落。");
  }
  const index = paragraph.text.indexOf(quote.trim());
  return {
    paragraph_id: paragraph.id,
    paragraph_ids: [paragraph.id],
    page,
    char_start: Math.max(0, index),
    char_end: Math.max(0, index) + quote.trim().length,
    text_hash: "",
    prefix: index > 0 ? paragraph.text.slice(Math.max(0, index - 32), index) : "",
    suffix: paragraph.text.slice(Math.max(0, index) + quote.length, Math.max(0, index) + quote.length + 32),
    quote: quote.trim(),
  };
}
