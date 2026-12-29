import React, { useEffect, useRef } from "react";

interface MtConsentDialogProps {
  scopeLabel: string;
  paragraphCount: number;
  charCount: number;
  onAllow: (mode: "once" | "session") => void;
  onDeny: () => void;
}

export function MtConsentDialog({
  scopeLabel,
  paragraphCount,
  charCount,
  onAllow,
  onDeny,
}: MtConsentDialogProps): React.ReactElement {
  const denyBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    denyBtnRef.current?.focus();
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="默认机器翻译外部发送确认"
      data-testid="pb-mt-consent-dialog"
      onKeyDown={(e) => {
        if (e.key === "Escape") onDeny();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1560,
        background: "rgba(15, 23, 42, 0.36)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "480px",
          background: "var(--pb-surface)",
          border: "none",
          borderRadius: "24px",
          padding: "24px 26px",
          boxShadow: "var(--pb-shadow-md)",
        }}
      >
        <h2 style={{ marginTop: 0, fontSize: "1.12rem" }}>确认向外部机器翻译服务发送文本</h2>
        <div
          style={{
            padding: "12px 14px",
            borderRadius: "14px",
            background: "var(--pb-warn-bg)",
            color: "var(--pb-warn)",
            border: "1px solid color-mix(in srgb, var(--pb-warn) 24%, transparent)",
            fontSize: "0.85rem",
            lineHeight: 1.5,
            marginBottom: "14px",
          }}
        >
          提示：当前未命中浏览器本地离线翻译，或即将批量翻译正文。默认机器翻译将把以下原文外发至第三方公共服务{" "}
          <strong>Google Translate</strong> 和 <strong>MyMemory</strong>，且
          <strong>无法保证远端删除</strong>。拒绝不会影响本地阅读、搜索、笔记与导出。
        </div>
        <dl
          style={{
            display: "grid",
            gridTemplateColumns: "115px 1fr",
            rowGap: "6px",
            columnGap: "8px",
            margin: "0 0 16px",
            fontSize: "0.86rem",
          }}
        >
          <dt style={{ color: "var(--pb-text-muted)" }}>外部翻译服务</dt>
          <dd style={{ margin: 0, fontWeight: 600 }}>Google Translate / MyMemory</dd>
          <dt style={{ color: "var(--pb-text-muted)" }}>远端删除保障</dt>
          <dd style={{ margin: 0 }}>无法保证远端删除</dd>
          <dt style={{ color: "var(--pb-text-muted)" }}>发送范围</dt>
          <dd style={{ margin: 0 }}>{scopeLabel}</dd>
          <dt style={{ color: "var(--pb-text-muted)" }}>发送规模</dt>
          <dd style={{ margin: 0 }}>
            约 {paragraphCount} 段 / {charCount} 字符
          </dd>
        </dl>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", flexWrap: "wrap" }}>
          <button
            ref={denyBtnRef}
            type="button"
            data-testid="pb-mt-consent-deny"
            onClick={onDeny}
            style={{
              minHeight: "36px",
              padding: "6px 16px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-surface-subtle)",
              color: "var(--pb-text)",
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            取消
          </button>
          <button
            type="button"
            data-testid="pb-mt-consent-once"
            onClick={() => onAllow("once")}
            style={{
              minHeight: "36px",
              padding: "6px 16px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-accent-tonal)",
              color: "var(--pb-accent-tonal-text)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            仅本次允许
          </button>
          <button
            type="button"
            data-testid="pb-mt-consent-session"
            onClick={() => onAllow("session")}
            style={{
              minHeight: "36px",
              padding: "6px 18px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-accent)",
              color: "var(--pb-accent-contrast)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            允许本次会话
          </button>
        </div>
      </div>
    </div>
  );
}
