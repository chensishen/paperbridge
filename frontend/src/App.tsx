import React, { useCallback, useEffect, useState } from "react";
import { apiFetch, ChapterItem, PaperSummary } from "./api/client";
import { ImportDialog } from "./components/ImportDialog";

interface CurrentPaperResponse {
  paper: PaperSummary | null;
  chapters?: ChapterItem[];
}

export function App(): React.ReactElement {
  const [currentPaper, setCurrentPaper] = useState<PaperSummary | null>(null);
  const [chapters, setChapters] = useState<ChapterItem[]>([]);
  const [papersList, setPapersList] = useState<PaperSummary[]>([]);
  const [showImportModal, setShowImportModal] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshPaperState = useCallback(async () => {
    try {
      const [cur, listResp] = await Promise.all([
        apiFetch<CurrentPaperResponse>("/api/papers/current"),
        apiFetch<{ papers: PaperSummary[] }>("/api/papers"),
      ]);
      setCurrentPaper(cur.paper);
      setChapters(cur.chapters ?? []);
      setPapersList(listResp.papers);
    } catch {
      // Initial offline/unit test environment without backend
    }
  }, []);

  useEffect(() => {
    void refreshPaperState();
  }, [refreshPaperState]);

  const handleImported = async (info: {
    paperId: string;
    alreadyImported: boolean;
    fileRestored: boolean;
  }) => {
    setShowImportModal(false);
    if (info.fileRestored) {
      setNotice("已恢复缺失的原始 PDF 文件。");
    } else if (info.alreadyImported) {
      setNotice("该论文已导入，已为您直接打开。");
    } else {
      setNotice("论文导入成功。");
    }
    await refreshPaperState();
  };

  return (
    <div>
      <a href="#pb-reader-main" className="pb-skip-link">
        跳到阅读区
      </a>
      <header
        style={{
          height: "var(--pb-topbar-h)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          padding: "0 16px",
          borderBottom: "1px solid var(--pb-border-light)",
          background: "var(--pb-surface)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <strong style={{ fontSize: "1.05rem" }}>PaperBridge</strong>
          {currentPaper && (
            <span data-testid="pb-current-paper-title" style={{ fontWeight: 500 }}>
              {currentPaper.title}（共 {currentPaper.page_count} 页）
            </span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {papersList.length > 0 && (
            <button
              type="button"
              onClick={() => setShowImportModal(true)}
              style={{
                minHeight: "32px",
                minWidth: "88px",
                padding: "6px 12px",
                borderRadius: "6px",
                border: "1px solid var(--pb-border)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                cursor: "pointer",
              }}
            >
              导入论文
            </button>
          )}
        </div>
      </header>

      <div aria-live="polite" style={{ padding: notice ? "8px 16px" : 0 }}>
        {notice && <span>{notice}</span>}
      </div>

      <main
        id="pb-reader-main"
        tabIndex={-1}
        style={{
          padding: "32px 24px",
          maxWidth: currentPaper ? "1100px" : "680px",
          margin: "0 auto",
        }}
      >
        {!currentPaper ? (
          <ImportDialog inline onImported={handleImported} />
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", gap: "20px" }}>
            <aside
              aria-label="目录"
              style={{
                background: "var(--pb-surface)",
                border: "1px solid var(--pb-border-light)",
                borderRadius: "8px",
                padding: "12px",
              }}
            >
              <h2 style={{ fontSize: "1rem", marginTop: 0 }}>章节目录</h2>
              <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
                {chapters.map((ch) => (
                  <li
                    key={ch.id}
                    style={{
                      padding: "4px 0",
                      paddingLeft: `${(ch.level - 1) * 14}px`,
                    }}
                  >
                    {ch.title}（p.{ch.page_start}）
                  </li>
                ))}
              </ul>
            </aside>
            <section
              aria-label="论文概览"
              style={{
                background: "var(--pb-surface)",
                border: "1px solid var(--pb-border-light)",
                borderRadius: "8px",
                padding: "16px",
              }}
            >
              <p>已成功加载论文：{currentPaper.title}</p>
            </section>
          </div>
        )}
      </main>

      {showImportModal && (
        <ImportDialog
          onImported={handleImported}
          onClose={() => setShowImportModal(false)}
        />
      )}
    </div>
  );
}

export default App;
