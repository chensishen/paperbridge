import React from "react";

export function App(): React.ReactElement {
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
          padding: "0 16px",
          borderBottom: "1px solid var(--pb-border-light)",
          background: "var(--pb-surface)",
        }}
      >
        <strong style={{ fontSize: "1.05rem" }}>PaperBridge</strong>
      </header>
      <main
        id="pb-reader-main"
        tabIndex={-1}
        style={{
          padding: "48px 24px",
          maxWidth: "680px",
          margin: "0 auto",
          textAlign: "center",
        }}
      >
        <section
          aria-label="导入论文区域"
          style={{
            border: "2px dashed var(--pb-border)",
            borderRadius: "10px",
            padding: "40px 24px",
            background: "var(--pb-surface)",
          }}
        >
          <h1 style={{ fontSize: "1.35rem", marginTop: 0 }}>导入英文论文 PDF</h1>
          <p style={{ color: "var(--pb-text-muted)" }}>
            拖拽文本型 PDF 到此处，或点击下方按钮选择本地文件（≤ 20 MB，≤ 200 页，默认本地离线处理）。
          </p>
          <label
            htmlFor="pb-initial-file-input"
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              minHeight: "36px",
              minWidth: "120px",
              padding: "8px 18px",
              borderRadius: "6px",
              background: "var(--pb-accent)",
              color: "var(--pb-accent-contrast)",
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            选择 PDF 文件
          </label>
          <input
            id="pb-initial-file-input"
            type="file"
            accept="application/pdf,.pdf"
            style={{ position: "absolute", width: 1, height: 1, opacity: 0 }}
          />
        </section>
      </main>
    </div>
  );
}

export default App;
