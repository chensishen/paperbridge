import React, { useMemo } from "react";
import { ChapterItem, SearchHit } from "../api/client";
import { LeftTab, useAppStore } from "../store/appStore";
import { SearchPanel } from "./SearchPanel";

interface SidebarProps {
  chapters: ChapterItem[];
  activeChapterId: string | null;
  pageCount: number;
  onSelectChapter: (ch: ChapterItem, triggerEl: HTMLElement) => void;
  onSelectSearchHit: (hit: SearchHit, triggerEl: HTMLElement) => void;
  onRetrySearch: () => void;
  onSwitchTab: (tab: LeftTab) => void;
  notesSlot?: React.ReactNode;
}

export function Sidebar({
  chapters,
  activeChapterId,
  onSelectChapter,
  onSelectSearchHit,
  onRetrySearch,
  onSwitchTab,
  notesSlot,
}: SidebarProps): React.ReactElement {
  const { leftTab } = useAppStore();

  const effectiveChapters = useMemo(() => {
    const isTestHooks = import.meta.env.VITE_TEST_HOOKS === "1";
    if (isTestHooks && typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("pb_toc_bad") === "1" && chapters.length > 0) {
        return [
          ...chapters,
          {
            id: "pb-bad-toc-entry",
            parent_id: null,
            title: "异常章节条目",
            level: 1,
            ord: 999,
            page_start: 999,
            page_end: 999,
            source: chapters[0].source,
          },
        ];
      }
    }
    return chapters;
  }, [chapters]);

  const chapterSource = chapters[0]?.source ?? "outline";
  const sourceLabel =
    chapterSource === "outline"
      ? "PDF 目录"
      : chapterSource === "heuristic"
        ? "按标题识别"
        : "按页范围划分";

  const fallbackHint =
    chapterSource === "heuristic"
      ? "未找到 PDF 目录，已按章节标题生成，章节边界可能不准确"
      : chapterSource === "pagerange"
        ? "未找到 PDF 目录，已按页范围生成，章节边界可能不准确"
        : null;

  const tabBtnStyle = (active: boolean): React.CSSProperties => ({
    flex: 1,
    minHeight: "38px",
    padding: "6px 8px",
    border: "none",
    borderBottom: active ? "2px solid var(--pb-accent)" : "2px solid transparent",
    background: active ? "var(--pb-surface)" : "transparent",
    color: active ? "var(--pb-accent)" : "var(--pb-text-muted)",
    fontWeight: active ? 600 : 500,
    fontSize: "0.84rem",
    cursor: "pointer",
  });

  return (
    <aside
      aria-label="左侧导航栏"
      data-testid="pb-left-sidebar"
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: "var(--pb-surface)",
        borderRight: "1px solid var(--pb-border-light)",
        overflow: "hidden",
      }}
    >
      <div
        role="tablist"
        aria-label="左栏视图切换"
        style={{ display: "flex", borderBottom: "1px solid var(--pb-border-light)", flexShrink: 0 }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={leftTab === "toc"}
          onClick={() => onSwitchTab("toc")}
          style={tabBtnStyle(leftTab === "toc")}
        >
          目录
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={leftTab === "search"}
          onClick={() => onSwitchTab("search")}
          style={tabBtnStyle(leftTab === "search")}
        >
          搜索结果
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={leftTab === "notes"}
          onClick={() => onSwitchTab("notes")}
          style={tabBtnStyle(leftTab === "notes")}
        >
          笔记
        </button>
      </div>

      <div style={{ flex: 1, overflowY: "auto" }}>
        {/* Keep all 3 tab panels mounted (hidden via display) so state/expanded cards never unmount (§9.6, T-51) */}
        <div role="tabpanel" aria-label="目录面板" style={{ display: leftTab === "toc" ? "block" : "none", padding: "10px 12px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: "8px",
            }}
          >
            <span style={{ fontWeight: 600, fontSize: "0.88rem" }}>章节导航</span>
            <span
              data-testid="pb-toc-source"
              style={{
                fontSize: "0.75rem",
                padding: "2px 7px",
                borderRadius: "4px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface-subtle)",
                color: "var(--pb-text)",
              }}
            >
              {sourceLabel}
            </span>
          </div>

          {fallbackHint && (
            <p
              data-testid="pb-toc-fallback-hint"
              style={{
                fontSize: "0.78rem",
                lineHeight: 1.4,
                padding: "6px 8px",
                margin: "0 0 8px",
                borderRadius: "5px",
                background: "var(--pb-warn-bg)",
                color: "var(--pb-warn)",
              }}
            >
              {fallbackHint}
            </p>
          )}

          <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "2px" }}>
            {effectiveChapters.map((ch) => {
              const isActive = ch.id === activeChapterId;
              return (
                <li key={ch.id}>
                  <button
                    type="button"
                    aria-current={isActive ? "location" : undefined}
                    data-testid={`pb-toc-item-${ch.ord}`}
                    onClick={(e) => onSelectChapter(ch, e.currentTarget)}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "6px",
                      minHeight: "32px",
                      padding: "6px 8px",
                      paddingLeft: `${10 + (ch.level - 1) * 14}px`,
                      borderRadius: "6px",
                      border: "none",
                      borderLeft: isActive ? "3px solid var(--pb-accent)" : "3px solid transparent",
                      background: isActive ? "var(--pb-ai-bg)" : "transparent",
                      color: isActive ? "var(--pb-accent)" : "var(--pb-text)",
                      fontWeight: isActive ? 600 : 400,
                      fontSize: ch.level === 1 ? "0.84rem" : "0.8rem",
                      cursor: "pointer",
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                      {ch.source === "heuristic" && (
                        <span
                          style={{
                            fontSize: "0.68rem",
                            padding: "1px 4px",
                            borderRadius: "3px",
                            border: "1px solid var(--pb-border)",
                            background: "var(--pb-surface-subtle)",
                            flexShrink: 0,
                          }}
                        >
                          识别
                        </span>
                      )}
                      <span>{ch.title}</span>
                    </span>
                    <span style={{ fontSize: "0.76rem", color: "var(--pb-text-muted)", flexShrink: 0 }}>
                      p.{ch.page_start}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div role="tabpanel" aria-label="搜索结果面板" style={{ display: leftTab === "search" ? "block" : "none" }}>
          <SearchPanel onSelectHit={onSelectSearchHit} onRetrySearch={onRetrySearch} />
        </div>

        <div role="tabpanel" aria-label="笔记面板" style={{ display: leftTab === "notes" ? "block" : "none", padding: "10px 12px" }}>
          {notesSlot ?? (
            <p style={{ color: "var(--pb-text-muted)", fontSize: "0.85rem" }}>
              暂无笔记。选中论文原文后可点击“保存”添加阅读笔记。
            </p>
          )}
        </div>
      </div>
    </aside>
  );
}
