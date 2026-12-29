import React, { useEffect, useRef, useState } from "react";

interface UnlockDialogProps {
  reason?: string | null;
  onUnlock: (password: string) => Promise<void>;
  onCancel: () => void;
}

export function UnlockDialog({
  reason,
  onUnlock,
  onCancel,
}: UnlockDialogProps): React.ReactElement {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      setPassword("");
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const raw = password;
    if (!raw.trim()) {
      setErrorMsg("请输入访问密码或 pbllm_ 限时令牌。");
      inputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onUnlock(raw);
      setPassword("");
    } catch (err) {
      setPassword("");
      setErrorMsg(err instanceof Error ? err.message : "解锁失败，请重试。");
      inputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const isTokenInput = password.trim().startsWith("pbllm_");

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="输入访问密码或限时令牌"
      data-testid="pb-unlock-dialog"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setPassword("");
          onCancel();
        }
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1600,
        background: "rgba(15, 23, 42, 0.36)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        style={{
          width: "100%",
          maxWidth: "420px",
          background: "var(--pb-surface)",
          border: "none",
          borderRadius: "24px",
          padding: "24px 26px",
          boxShadow: "var(--pb-shadow-md)",
          display: "flex",
          flexDirection: "column",
          gap: "12px",
        }}
      >
        <h2 style={{ margin: 0, fontSize: "1.08rem" }}>解锁模型访问</h2>
        <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--pb-text-muted)", lineHeight: 1.55 }}>
          {reason ||
            "当前服务端已启用模型访问保护。支持输入共享访问密码，或管理员在后台签发的限时令牌（pbllm_ 开头）。解锁后仅在内存中保留短期会话令牌，不保存凭据；刷新页面或重新锁定后需重新验证。"}
        </p>

        <div>
          <label
            htmlFor="pb-unlock-password-input"
            style={{ display: "block", fontSize: "0.82rem", fontWeight: 600, marginBottom: "5px" }}
          >
            访问密码或限时令牌（pbllm_）
          </label>
          <input
            id="pb-unlock-password-input"
            ref={inputRef}
            data-testid="pb-unlock-password-input"
            type="password"
            autoComplete="off"
            value={password}
            disabled={submitting}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="输入访问密码或 pbllm_ 限时令牌"
            style={{
              width: "100%",
              minHeight: "40px",
              padding: "8px 14px",
              borderRadius: "14px",
              border: "1px solid transparent",
              background: "var(--pb-surface-subtle)",
              color: "var(--pb-text)",
            }}
          />
          {isTokenInput && (
            <div
              data-testid="pb-unlock-token-hint"
              style={{ marginTop: "4px", fontSize: "0.76rem", color: "var(--pb-accent)" }}
            >
              已识别为 pbllm_ 限时令牌，将通过 token 方式提交验证。
            </div>
          )}
        </div>

        {errorMsg && (
          <div
            role="alert"
            data-testid="pb-unlock-error"
            style={{
              padding: "10px 14px",
              borderRadius: "14px",
              background: "var(--pb-danger-bg)",
              color: "var(--pb-danger)",
              border: "1px solid color-mix(in srgb, var(--pb-danger) 24%, transparent)",
              fontSize: "0.82rem",
            }}
          >
            {errorMsg}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
          <button
            type="button"
            data-testid="pb-unlock-cancel-btn"
            onClick={() => {
              setPassword("");
              onCancel();
            }}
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
            type="submit"
            data-testid="pb-unlock-submit-btn"
            disabled={submitting}
            style={{
              minHeight: "36px",
              padding: "6px 18px",
              borderRadius: "999px",
              border: "none",
              background: "var(--pb-accent)",
              color: "var(--pb-accent-contrast)",
              fontWeight: 600,
              cursor: submitting ? "wait" : "pointer",
            }}
          >
            {submitting ? "验证中…" : "解锁"}
          </button>
        </div>
      </form>
    </div>
  );
}
