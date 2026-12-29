import React, { useEffect, useRef } from "react";

interface ConsentDialogProps {
  providerName: string;
  modelName: string | null;
  scopeLabel: string;
  paragraphCount: number;
  charCount: number;
  onAllow: (mode: "session" | "always") => void;
  onDeny: () => void;
}

export function ConsentDialog({
  providerName,
  modelName,
  scopeLabel,
  paragraphCount,
  charCount,
  onAllow,
  onDeny,
}: ConsentDialogProps): React.ReactElement {
  const denyBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    denyBtnRef.current?.focus();
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="第三方云端模型调用授权"
      data-testid="pb-consent-dialog"
      onKeyDown={(e) => {
        if (e.key === "Escape") onDeny();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1550,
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
        <h2 style={{ marginTop: 0, fontSize: "1.12rem" }}>确认向第三方模型发送论文内容</h2>
        <div
          style={{
            padding: "12px 14px",
            borderRadius: "14px",
            background: "var(--pb-warn-bg)",
            color: "var(--pb-warn)",
            border: "1px solid color-mix(in srgb, var(--pb-warn) 24%, transparent)",
            fontSize: "0.85rem",
            marginBottom: "14px",
          }}
        >
          提示：本次请求的内容将发送到第三方服务进行处理。拒绝授权不会影响本地阅读、搜索、证据回跳、笔记与导出。
        </div>
        <dl
          style={{
            display: "grid",
            gridTemplateColumns: "110px 1fr",
            rowGap: "6px",
            columnGap: "8px",
            margin: "0 0 16px",
            fontSize: "0.86rem",
          }}
        >
          <dt style={{ color: "var(--pb-text-muted)" }}>提供方 / 模型</dt>
          <dd style={{ margin: 0, fontWeight: 600 }}>
            {providerName}
            {modelName ? ` · ${modelName}` : ""}
          </dd>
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
            data-testid="pb-consent-deny"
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
            拒绝
          </button>
          <button
            type="button"
            data-testid="pb-consent-session"
            onClick={() => onAllow("session")}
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
            允许本次会话
          </button>
          <button
            type="button"
            data-testid="pb-consent-always"
            onClick={() => onAllow("always")}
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
            始终允许
          </button>
        </div>
      </div>
    </div>
  );
}
