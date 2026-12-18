import { create } from "zustand";
import { AnchorObject, SearchHit } from "../api/client";
import { SelectionUnit, SelectionUnitCandidates } from "../utils/selectionSnap";

export type LeftTab = "toc" | "search" | "notes";
export type RightTab = "qa" | "translate";
export type BreakpointMode = "wide" | "medium" | "narrow";

export interface PersistedLayout {
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  leftTab: LeftTab;
  rightTab?: RightTab;
}

export interface ReturnPosition {
  page: number;
  scrollRatio: number;
  scale: number;
  scaleMode: "numeric" | "fit";
  triggerElement: HTMLElement | null;
}

export interface ActiveHighlight {
  page: number;
  paragraphId?: string;
  chapterId?: string;
  bboxes: number[][];
  quote?: string;
  kind?: "default" | "search" | "toc" | "evidence";
  matchTerms?: string[];
}

export interface SelectionState {
  text: string;
  page: number;
  rect: { top: number; left: number; bottom: number } | null;
  resolving: boolean;
  anchor: AnchorObject | null;
  error: string | null;
  unit?: SelectionUnit;
  unitCandidates?: SelectionUnitCandidates;
}

const LAYOUT_KEY = "pb:layout";
const SINGLE_KEY_STORAGE = "pb:single-key";
const DBLCLICK_UNIT_KEY = "pb:dblclick-unit";

function readDoubleClickUnit(): SelectionUnit {
  try {
    const v = localStorage.getItem(DBLCLICK_UNIT_KEY);
    if (v === "word" || v === "sentence" || v === "paragraph") return v;
  } catch {
    // ignore
  }
  return "word";
}

function readInitialLayout(): PersistedLayout {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedLayout>;
      return {
        leftCollapsed: Boolean(parsed.leftCollapsed),
        rightCollapsed: Boolean(parsed.rightCollapsed),
        leftTab:
          parsed.leftTab === "search" || parsed.leftTab === "notes" ? parsed.leftTab : "toc",
        rightTab: parsed.rightTab === "translate" ? "translate" : "qa",
      };
    }
  } catch {
    // ignore invalid JSON
  }
  const w = typeof window !== "undefined" ? window.innerWidth : 1440;
  return {
    leftCollapsed: w < 960,
    rightCollapsed: w < 1280,
    leftTab: "toc",
    rightTab: "qa",
  };
}

function readSingleKeyEnabled(): boolean {
  try {
    const v = localStorage.getItem(SINGLE_KEY_STORAGE);
    if (v === "0" || v === "false") return false;
  } catch {
    // ignore
  }
  return true;
}

function persistLayout(next: PersistedLayout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function computeBreakpoint(width: number): BreakpointMode {
  if (width >= 1280) return "wide";
  if (width >= 960) return "medium";
  return "narrow";
}

interface AppStoreState {
  breakpoint: BreakpointMode;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  leftTab: LeftTab;
  rightTab: RightTab;
  singleKeyEnabled: boolean;
  doubleClickUnit: SelectionUnit;
  backendOffline: boolean;
  liveAnnouncement: string;
  inlineNavError: string | null;

  // Reading viewport state
  currentPage: number;
  scrollRatio: number;
  scale: number;
  scaleMode: "numeric" | "fit";
  returnPosition: ReturnPosition | null;
  activeHighlight: ActiveHighlight | null;
  selection: SelectionState | null;
  pinnedSelection: { anchor: AnchorObject; bboxes: number[][] } | null;

  // Search state (preserved across tab switches/collapses & failed searches)
  searchQuery: string;
  searchHits: SearchHit[];
  searchTotal: number;
  searchExecuted: boolean;
  searchLoading: boolean;
  searchError: string | null;

  setBreakpoint: (bp: BreakpointMode, prevBp?: BreakpointMode) => void;
  setLeftCollapsed: (collapsed: boolean) => void;
  toggleLeftCollapsed: () => void;
  setRightCollapsed: (collapsed: boolean) => void;
  toggleRightCollapsed: () => void;
  setLeftTab: (tab: LeftTab) => void;
  setRightTab: (tab: RightTab) => void;
  setSingleKeyEnabled: (enabled: boolean) => void;
  setDoubleClickUnit: (unit: SelectionUnit) => void;
  setBackendOffline: (offline: boolean) => void;
  announce: (msg: string) => void;
  setInlineNavError: (msg: string | null) => void;

  setViewportPosition: (page: number, scrollRatio: number) => void;
  setScaleState: (scale: number, mode: "numeric" | "fit") => void;
  recordReturnPositionIfEmpty: (triggerEl: HTMLElement | null) => void;
  clearReturnPosition: () => void;
  setActiveHighlight: (hl: ActiveHighlight | null) => void;
  setSelection: (sel: SelectionState | null) => void;
  setPinnedSelection: (pin: { anchor: AnchorObject; bboxes: number[][] } | null) => void;

  setSearchQuery: (q: string) => void;
  setSearchResult: (hits: SearchHit[], total: number) => void;
  setSearchLoading: (loading: boolean) => void;
  setSearchError: (err: string | null) => void;
  resetForNewPaper: () => void;
}

const initLayout = readInitialLayout();

export const useAppStore = create<AppStoreState>((set, get) => ({
  breakpoint: computeBreakpoint(typeof window !== "undefined" ? window.innerWidth : 1440),
  leftCollapsed: initLayout.leftCollapsed,
  rightCollapsed: initLayout.rightCollapsed,
  leftTab: initLayout.leftTab,
  rightTab: initLayout.rightTab ?? "qa",
  singleKeyEnabled: readSingleKeyEnabled(),
  doubleClickUnit: readDoubleClickUnit(),
  backendOffline: false,
  liveAnnouncement: "",
  inlineNavError: null,

  currentPage: 1,
  scrollRatio: 0,
  scale: 1.0,
  scaleMode: "numeric",
  returnPosition: null,
  activeHighlight: null,
  selection: null,
  pinnedSelection: null,

  searchQuery: "",
  searchHits: [],
  searchTotal: 0,
  searchExecuted: false,
  searchLoading: false,
  searchError: null,

  setBreakpoint: (bp, prevBp) => {
    set(() => {
      if (prevBp && prevBp !== bp) {
        if (bp === "narrow") {
          return { breakpoint: bp, leftCollapsed: true, rightCollapsed: true };
        }
        if (bp === "medium") {
          return { breakpoint: bp, leftCollapsed: false, rightCollapsed: true };
        }
        // wide: restore persisted layout
        const saved = readInitialLayout();
        return {
          breakpoint: bp,
          leftCollapsed: saved.leftCollapsed,
          rightCollapsed: saved.rightCollapsed,
        };
      }
      return { breakpoint: bp };
    });
  },

  setLeftCollapsed: (collapsed) => {
    set((s) => {
      const next = {
        leftCollapsed: collapsed,
        rightCollapsed: s.rightCollapsed,
        leftTab: s.leftTab,
        rightTab: s.rightTab,
      };
      if (s.breakpoint === "wide") persistLayout(next);
      return { leftCollapsed: collapsed };
    });
  },

  toggleLeftCollapsed: () => {
    const s = get();
    s.setLeftCollapsed(!s.leftCollapsed);
  },

  setRightCollapsed: (collapsed) => {
    set((s) => {
      const next = {
        leftCollapsed: s.leftCollapsed,
        rightCollapsed: collapsed,
        leftTab: s.leftTab,
        rightTab: s.rightTab,
      };
      if (s.breakpoint === "wide") persistLayout(next);
      return { rightCollapsed: collapsed };
    });
  },

  toggleRightCollapsed: () => {
    const s = get();
    s.setRightCollapsed(!s.rightCollapsed);
  },

  setLeftTab: (tab) => {
    set((s) => {
      const next = {
        leftCollapsed: false,
        rightCollapsed: s.rightCollapsed,
        leftTab: tab,
        rightTab: s.rightTab,
      };
      persistLayout({
        ...next,
        leftCollapsed: s.breakpoint === "narrow" ? s.leftCollapsed : false,
      });
      return { leftTab: tab, leftCollapsed: false };
    });
  },

  setRightTab: (tab) => {
    set((s) => {
      const next = {
        leftCollapsed: s.leftCollapsed,
        rightCollapsed: false,
        leftTab: s.leftTab,
        rightTab: tab,
      };
      persistLayout(next);
      return { rightTab: tab, rightCollapsed: false };
    });
  },

  setSingleKeyEnabled: (enabled) => {
    try {
      localStorage.setItem(SINGLE_KEY_STORAGE, enabled ? "1" : "0");
    } catch {
      // ignore
    }
    set({ singleKeyEnabled: enabled });
  },

  setDoubleClickUnit: (unit) => {
    try {
      localStorage.setItem(DBLCLICK_UNIT_KEY, unit);
    } catch {
      // ignore
    }
    set({ doubleClickUnit: unit });
  },

  setBackendOffline: (offline) => set({ backendOffline: offline }),
  announce: (msg) => set({ liveAnnouncement: msg }),
  setInlineNavError: (msg) => set({ inlineNavError: msg }),

  setViewportPosition: (page, scrollRatio) => set({ currentPage: page, scrollRatio }),
  setScaleState: (scale, mode) => set({ scale, scaleMode: mode }),

  recordReturnPositionIfEmpty: (triggerEl) => {
    set((s) => {
      if (s.returnPosition !== null) {
        // §9.10: consecutive jumps keep the FIRST recorded return position!
        return {};
      }
      return {
        returnPosition: {
          page: s.currentPage,
          scrollRatio: s.scrollRatio,
          scale: s.scale,
          scaleMode: s.scaleMode,
          triggerElement: triggerEl,
        },
      };
    });
  },

  clearReturnPosition: () => set({ returnPosition: null }),
  setActiveHighlight: (hl) => set({ activeHighlight: hl }),
  setSelection: (sel) => set({ selection: sel }),
  setPinnedSelection: (pin) => set({ pinnedSelection: pin }),

  setSearchQuery: (q) => set({ searchQuery: q }),
  setSearchResult: (hits, total) =>
    set({ searchHits: hits, searchTotal: total, searchExecuted: true, searchError: null, searchLoading: false }),
  setSearchLoading: (loading) => set({ searchLoading: loading }),
  setSearchError: (err) => set({ searchError: err, searchLoading: false }),

  resetForNewPaper: () =>
    set({
      currentPage: 1,
      scrollRatio: 0,
      scale: 1.0,
      scaleMode: "numeric",
      returnPosition: null,
      activeHighlight: null,
      selection: null,
      pinnedSelection: null,
      searchQuery: "",
      searchHits: [],
      searchTotal: 0,
      searchExecuted: false,
      searchError: null,
      inlineNavError: null,
    }),
}));
