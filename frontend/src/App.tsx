import {
  ArrowRight,
  FilePlus2,
  Files,
  LockKeyhole,
  ScanText,
  WifiOff,
} from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { api } from "./api/client";
import { AssistantPanel } from "./components/AssistantPanel";
import { ImportDialog } from "./components/ImportDialog";
import { PdfReader } from "./components/PdfReader";
import { SettingsPanel } from "./components/SettingsPanel";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { currentChapter, useAppStore } from "./store/useAppStore";

export function App() {
  const paper = useAppStore((state) => state.paper);
  const papers = useAppStore((state) => state.papers);
  const flatChapters = useAppStore((state) => state.flatChapters);
  const reading = useAppStore((state) => state.reading);
  const selectionAnchor = useAppStore((state) => state.selectionAnchor);
  const selectionUnresolved = useAppStore((state) => state.selectionUnresolved);
  const provider = useAppStore((state) => state.provider);
  const sidebarOpen = useAppStore((state) => state.sidebarOpen);
  const assistantOpen = useAppStore((state) => state.assistantOpen);
  const online = useAppStore((state) => state.online);
  const statusMessage = useAppStore((state) => state.statusMessage);
  const hydrate = useAppStore((state) => state.hydrate);
  const setScopes = useAppStore((state) => state.setScopes);
  const setOnline = useAppStore((state) => state.setOnline);
  const setStatus = useAppStore((state) => state.setStatus);
  const setSelection = useAppStore((state) => state.setSelection);
  const loadPaper = useAppStore((state) => state.loadPaper);
  const setSidebarTab = useAppStore((state) => state.setSidebarTab);
  const toggleSidebar = useAppStore((state) => state.toggleSidebar);
  const toggleAssistant = useAppStore((state) => state.toggleAssistant);
  const returnToPrevious = useAppStore((state) => state.returnToPrevious);
  const setScale = useAppStore((state) => state.setScale);
  const [importOpen, setImportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const readerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (!statusMessage) return;
    const timeout = window.setTimeout(() => setStatus(""), 4000);
    return () => window.clearTimeout(timeout);
  }, [statusMessage, setStatus]);

  useEffect(() => {
    if (!paper) return;
    const chapter = currentChapter(flatChapters, reading.page);
    const timeout = window.setTimeout(() => {
      void api
        .scopes(
          paper.id,
          chapter?.id ?? null,
          selectionAnchor ? "ok" : selectionUnresolved ? "unresolved" : "none",
          selectionAnchor?.paragraph_ids ?? [],
        )
        .then(setScopes)
        .catch((error: unknown) =>
          setStatus(error instanceof Error ? error.message : "范围可用性检查失败"),
        );
    }, 200);
    return () => window.clearTimeout(timeout);
  }, [paper, reading.page, selectionAnchor, selectionUnresolved, flatChapters, setScopes, setStatus]);

  useEffect(() => {
    if (online) return;
    const interval = window.setInterval(async () => {
      try {
        await api.health();
        setOnline(true);
        await hydrate();
      } catch {
        // Keep the retry loop quiet until the local service returns.
      }
    }, 5000);
    return () => window.clearInterval(interval);
  }, [online, hydrate, setOnline]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const state = useAppStore.getState();
      const target = event.target as HTMLElement | null;
      const typing =
        target?.matches("input, textarea, select, [contenteditable='true']") ?? false;
      const reader = document.getElementById("reader-region");
      const readerFocused =
        document.activeElement === reader || Boolean(reader?.contains(document.activeElement));

      if (event.key === "Escape" && state.selectionAnchor) {
        state.setSelection(null);
        window.getSelection()?.removeAllRanges();
        return;
      }
      if (event.altKey && event.code === "BracketLeft") {
        event.preventDefault();
        state.toggleSidebar();
        return;
      }
      if (event.altKey && event.code === "BracketRight") {
        event.preventDefault();
        state.toggleAssistant();
        return;
      }
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        state.returnToPrevious();
        return;
      }
      if (event.altKey && (event.key === "=" || event.key === "+")) {
        event.preventDefault();
        state.setScale(state.reading.scale + 0.1);
        return;
      }
      if (event.altKey && event.key === "-") {
        event.preventDefault();
        state.setScale(state.reading.scale - 0.1);
        return;
      }
      if (event.altKey && ["1", "2", "3"].includes(event.key)) {
        event.preventDefault();
        state.setSidebarTab(event.key === "1" ? "toc" : event.key === "2" ? "search" : "notes");
        return;
      }
      if (event.altKey && event.key.toLowerCase() === "q") {
        event.preventDefault();
        state.toggleAssistant(true);
        window.setTimeout(() => document.getElementById("ask-input")?.focus(), 30);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g") {
        event.preventDefault();
        document.getElementById("page-input")?.focus();
        return;
      }
      const singleKeys = localStorage.getItem("pb:single-key") !== "false";
      if (!singleKeys || typing) return;
      if (event.key === "/" && !readerFocused) {
        event.preventDefault();
        document.getElementById("global-search")?.focus();
      } else if (readerFocused && (event.key === "j" || event.key === "J" || event.key === "k" || event.key === "K")) {
        event.preventDefault();
        const paragraphs = Array.from(document.querySelectorAll<HTMLElement>(".paragraph-focus"));
        const currentIndex = paragraphs.indexOf(document.activeElement as HTMLElement);
        const direction = event.key.toLowerCase() === "j" ? 1 : -1;
        const next = paragraphs[Math.max(0, Math.min(paragraphs.length - 1, currentIndex + direction))];
        next?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const handlePageDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    setImportOpen(true);
  };

  return (
    <div className="app-shell">
      <a className="global-skip" href="#main-workspace">
        跳到主要内容
      </a>
      <TopBar onImport={() => setImportOpen(true)} onSettings={() => setSettingsOpen(true)} />
      {!online ? (
        <div className="connection-banner" role="status">
          <WifiOff size={15} aria-hidden="true" />
          与本地服务失去连接，正在重试
        </div>
      ) : null}
      {paper ? (
        <main
          id="main-workspace"
          className={`workspace ${sidebarOpen ? "sidebar-open" : "sidebar-closed"} ${
            assistantOpen ? "assistant-open" : "assistant-closed"
          }`}
          onDrop={handlePageDrop}
        >
          <Sidebar />
          <div className="reader-column">
            <PdfReader readerRef={readerRef} />
          </div>
          <AssistantPanel />
          <button
            type="button"
            className="drawer-scrim"
            aria-label="关闭侧栏"
            tabIndex={-1}
            onClick={() => {
              if (window.innerWidth < 960) {
                if (sidebarOpen) toggleSidebar(false);
                if (assistantOpen) toggleAssistant(false);
              }
            }}
          />
        </main>
      ) : (
        <main
          id="main-workspace"
          className="workspace workspace-empty"
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handlePageDrop}
        >
          <EmptyWorkspace
            dragging={dragging}
            papers={papers}
            provider={provider}
            onImport={() => setImportOpen(true)}
            onOpen={(id) => void loadPaper(id)}
          />
        </main>
      )}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {statusMessage}
      </div>
      {statusMessage ? <div className="toast" role="status">{statusMessage}</div> : null}
      {importOpen ? <ImportDialog onClose={() => setImportOpen(false)} /> : null}
      {settingsOpen ? <SettingsPanel onClose={() => setSettingsOpen(false)} /> : null}
    </div>
  );
}

function EmptyWorkspace({
  dragging,
  papers,
  provider,
  onImport,
  onOpen,
}: {
  dragging: boolean;
  papers: Array<{ id: string; title: string; page_count: number }>;
  provider: { name: string; configured: boolean } | null;
  onImport: () => void;
  onOpen: (id: string) => void;
}) {
  return (
    <section className={`empty-workspace ${dragging ? "dragging" : ""}`} aria-labelledby="empty-title">
      <div className="empty-grid" aria-hidden="true" />
      <div className="empty-content">
        <span className="empty-brand-mark" aria-hidden="true">PB</span>
        <div>
          <p className="empty-eyebrow">本地优先 · 证据可回跳</p>
          <h1 id="empty-title">把 AI 回答放回论文原文里</h1>
          <p className="empty-lead">
            导入文本型 PDF，围绕选中文本、当前章节或全文提问。每条引用都由本地后端核验，并可回到原文页码。
          </p>
        </div>
        <button type="button" className="import-drop-card" onClick={onImport}>
          <span className="import-icon">
            <FilePlus2 size={26} aria-hidden="true" />
          </span>
          <span>
            <strong>拖入 PDF 或点击选择文件</strong>
            <small>最大 20 MB、200 页；原始文件与笔记默认只保存在本机</small>
          </span>
          <ArrowRight size={20} aria-hidden="true" />
        </button>
        <div className="proof-rail">
          <div>
            <ScanText size={18} aria-hidden="true" />
            <span>
              <strong>原文始终可见</strong>
              <small>PDF 位于工作台中心</small>
            </span>
          </div>
          <div>
            <LockKeyhole size={18} aria-hidden="true" />
            <span>
              <strong>引用经过校验</strong>
              <small>未通过的证据不会显示</small>
            </span>
          </div>
          <div>
            <Files size={18} aria-hidden="true" />
            <span>
              <strong>完整笔记导出</strong>
              <small>保留使用范围与批注</small>
            </span>
          </div>
        </div>
        {papers.length ? (
          <div className="recent-papers" aria-label="最近论文">
            <span>最近打开</span>
            {papers.slice(0, 3).map((item) => (
              <button key={item.id} type="button" onClick={() => onOpen(item.id)}>
                {item.title}
                <small>{item.page_count} 页</small>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="provider-note">
        <span className={`provider-dot ${provider?.configured ? "ready" : ""}`} aria-hidden="true" />
        {provider?.name === "mock"
          ? "演示模式：AI 结果由本地确定性适配器生成"
          : provider?.configured
            ? `模型提供方：${provider.name}`
            : "尚未配置模型，仍可阅读、搜索、处理和导出笔记"}
      </div>
    </section>
  );
}
