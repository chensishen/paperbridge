import {
  BookOpen,
  ChevronDown,
  FilePlus2,
  FolderOpen,
  PanelLeft,
  PanelRight,
  RotateCcw,
  Search,
  Settings,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { useAppStore } from "../store/useAppStore";
import type { Paper } from "../types";

interface TopBarProps {
  onImport: () => void;
  onSettings: () => void;
}

export function TopBar({ onImport, onSettings }: TopBarProps) {
  const paper = useAppStore((state) => state.paper);
  const papers = useAppStore((state) => state.papers);
  const reading = useAppStore((state) => state.reading);
  const sidebarOpen = useAppStore((state) => state.sidebarOpen);
  const assistantOpen = useAppStore((state) => state.assistantOpen);
  const assistantBadge = useAppStore((state) => state.assistantBadge);
  const returnPosition = useAppStore((state) => state.returnPosition);
  const setScale = useAppStore((state) => state.setScale);
  const jumpTo = useAppStore((state) => state.jumpTo);
  const loadPaper = useAppStore((state) => state.loadPaper);
  const setSidebarOpen = useAppStore((state) => state.toggleSidebar);
  const setAssistantOpen = useAppStore((state) => state.toggleAssistant);
  const setSidebarTab = useAppStore((state) => state.setSidebarTab);
  const search = useAppStore((state) => state.search);
  const returnToPrevious = useAppStore((state) => state.returnToPrevious);
  const [paperMenu, setPaperMenu] = useState(false);
  const [pageInput, setPageInput] = useState(String(reading.page));
  const [pageError, setPageError] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  if (pageInput !== String(reading.page) && document.activeElement?.id !== "page-input") {
    setPageInput(String(reading.page));
  }

  if (!paper) {
    return (
      <header className="topbar topbar-empty">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            PB
          </span>
          <div>
            <strong>PaperBridge</strong>
            <span>英文论文阅读工作台</span>
          </div>
        </div>
        <button className="button primary" type="button" onClick={onImport}>
          <FilePlus2 size={17} aria-hidden="true" />
          导入论文
        </button>
      </header>
    );
  }

  const goToPage = (event: FormEvent) => {
    event.preventDefault();
    const page = Number(pageInput);
    if (!Number.isInteger(page) || page < 1 || page > paper.page_count) {
      setPageError(`页码须在 1–${paper.page_count} 之间`);
      return;
    }
    setPageError("");
    jumpTo(page, { trigger: document.activeElement as HTMLElement });
  };

  return (
    <header className="topbar">
      <div className="topbar-row">
        <div className="brand compact-brand">
          <span className="brand-mark" aria-hidden="true">
            PB
          </span>
        </div>
        <button
          className={`icon-button rail-toggle ${sidebarOpen ? "is-open" : ""}`}
          type="button"
          onClick={() => setSidebarOpen(!sidebarOpen)}
          aria-label={sidebarOpen ? "折叠目录栏" : "展开目录栏"}
          aria-expanded={sidebarOpen}
          title={sidebarOpen ? "折叠目录栏 (Alt+[)" : "展开目录栏 (Alt+[)"}
        >
          <PanelLeft size={18} aria-hidden="true" />
        </button>

        <div className="paper-identity">
          <button
            type="button"
            className="paper-button"
            onClick={() => setPaperMenu((open) => !open)}
            aria-expanded={paperMenu}
            aria-haspopup="listbox"
          >
            <span className="paper-title">{paper.title}</span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          {paperMenu ? (
            <div className="popover paper-menu" role="listbox" aria-label="论文列表">
              {papers.map((item: Paper) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={item.id === paper.id}
                  className={item.id === paper.id ? "active" : ""}
                  onClick={() => {
                    setPaperMenu(false);
                    void loadPaper(item.id);
                  }}
                >
                  <FolderOpen size={16} aria-hidden="true" />
                  <span>{item.title}</span>
                  <small>p.1–{item.page_count}</small>
                </button>
              ))}
              <button type="button" onClick={() => {
                setPaperMenu(false);
                onImport();
              }}>
                <FilePlus2 size={16} aria-hidden="true" />
                导入另一篇论文
              </button>
            </div>
          ) : null}
        </div>

        <button className="button quiet" type="button" onClick={onImport}>
          <FilePlus2 size={16} aria-hidden="true" />
          <span className="wide-label">导入</span>
        </button>

        <div className="toolbar-separator" aria-hidden="true" />

        <form className="page-jump" onSubmit={goToPage}>
          <label className="sr-only" htmlFor="page-input">
            跳转页码
          </label>
          <input
            id="page-input"
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value)}
            inputMode="numeric"
            aria-describedby={pageError ? "page-error" : undefined}
          />
          <span aria-hidden="true">/</span>
          <span>{paper.page_count}</span>
          {pageError ? (
            <span id="page-error" className="field-error" role="alert">
              {pageError}
            </span>
          ) : null}
        </form>

        <div className="zoom-controls" aria-label="缩放">
          <button
            className="icon-button"
            type="button"
            onClick={() => setScale(reading.scale - 0.1)}
            aria-label="缩小"
            title="缩小 (Alt+-)"
            disabled={reading.scale <= 0.5}
          >
            <ZoomOut size={17} aria-hidden="true" />
          </button>
          <button
            className="zoom-value"
            type="button"
            onClick={() => setScale(1)}
            aria-label="重置为 100%"
          >
            {Math.round(reading.scale * 100)}%
          </button>
          <button
            className="icon-button"
            type="button"
            onClick={() => setScale(reading.scale + 0.1)}
            aria-label="放大"
            title="放大 (Alt+=)"
            disabled={reading.scale >= 3}
          >
            <ZoomIn size={17} aria-hidden="true" />
          </button>
        </div>

        <form
          className="top-search"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            setSidebarTab("search");
            void search(searchRef.current?.value ?? "");
          }}
        >
          <Search size={16} aria-hidden="true" />
          <label className="sr-only" htmlFor="global-search">
            搜索论文内容
          </label>
          <input
            ref={searchRef}
            id="global-search"
            placeholder="搜索原文"
            onFocus={() => setSidebarTab("search")}
          />
        </form>

        {returnPosition ? (
          <button className="button secondary return-button" type="button" onClick={returnToPrevious}>
            <RotateCcw size={16} aria-hidden="true" />
            返回原位置
          </button>
        ) : null}

        <button className="icon-button" type="button" onClick={onSettings} aria-label="设置" title="设置">
          <Settings size={18} aria-hidden="true" />
        </button>
        <button
          className={`icon-button rail-toggle ${assistantOpen ? "is-open" : ""}`}
          type="button"
          onClick={() => setAssistantOpen(!assistantOpen)}
          aria-label={assistantOpen ? "折叠助手" : "展开助手"}
          aria-expanded={assistantOpen}
          title={assistantOpen ? "折叠助手 (Alt+])" : "展开助手 (Alt+])"}
        >
          <PanelRight size={18} aria-hidden="true" />
          {assistantBadge ? <span className="rail-badge">{assistantBadge}</span> : null}
        </button>
      </div>
      <a className="skip-link" href="#reader-region">
        <BookOpen size={15} aria-hidden="true" />
        跳到阅读区
      </a>
    </header>
  );
}
