import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  DeletionRecord,
  listDeletionsApi,
  LlmAccessMode,
  PaperSummary,
  ProviderSettings,
  ReadingOrder,
  retryDeletionApi,
  revokeConsentApi,
} from "../api/client";
import { LlmAuthStatus } from "../api/llmAuth";
import {
  ModelPickerContent,
  resolveEffectiveModelName,
  useLlmModelSelection,
} from "./ModelSelector";

interface SettingsPanelProps {
  providerSettings: ProviderSettings | null;
  llmAccess: LlmAccessMode;
  llmUnlocked: boolean;
  authStatus: LlmAuthStatus;
  authNotice: string | null;
  expiresAt: number | null;
  papers: PaperSummary[];
  currentPaper: PaperSummary | null;
  readingOrder: ReadingOrder;
  reparsingPaper: boolean;
  singleKeyEnabled: boolean;
  onToggleSingleKey: (enabled: boolean) => void;
  onReparsePaper: (order: ReadingOrder) => Promise<void>;
  onRefreshProvider: () => Promise<void>;
  onUnlockWithPassword: (password: string) => Promise<void>;
  onRelockLlm: () => void;
  mtSessionConsent?: boolean;
  onRevokeMtConsent?: () => void;
  onRequestDeletePaper: (paper: PaperSummary) => void;
  onAnnounce: (msg: string) => void;
  onClose: () => void;
}

export function SettingsPanel({
  providerSettings,
  llmAccess,
  llmUnlocked,
  authStatus,
  authNotice,
  expiresAt,
  papers,
  currentPaper,
  readingOrder,
  reparsingPaper,
  singleKeyEnabled,
  onToggleSingleKey,
  onReparsePaper,
  onRefreshProvider,
  onUnlockWithPassword,
  onRelockLlm,
  mtSessionConsent = false,
  onRevokeMtConsent,
  onRequestDeletePaper,
  onAnnounce,
  onClose,
}: SettingsPanelProps): React.ReactElement {
  const [deletions, setDeletions] = useState<DeletionRecord[]>([]);
  const [loadingDeletions, setLoadingDeletions] = useState(false);
  const [draftOrder, setDraftOrder] = useState<ReadingOrder>(readingOrder);
  const [theme, setTheme] = useState<string>(() => document.documentElement.getAttribute("data-theme") || "auto");
  const [unlockPassword, setUnlockPassword] = useState("");
  const [unlockSubmitting, setUnlockSubmitting] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const pollCountRef = useRef(0);
  const modelSnap = useLlmModelSelection();
  const canSelectModel =
    llmUnlocked &&
    Boolean(providerSettings?.configured) &&
    (llmAccess === "password" || Boolean(providerSettings?.is_cloud));
  const activeModelDisplay = providerSettings
    ? canSelectModel
      ? resolveEffectiveModelName(providerSettings, modelSnap)
      : providerSettings.model
    : null;

  useEffect(() => {
    return () => {
      setUnlockPassword("");
    };
  }, []);

  useEffect(() => {
    setDraftOrder(readingOrder);
  }, [readingOrder]);

  const loadDeletions = useCallback(async () => {
    setLoadingDeletions(true);
    try {
      const items = await listDeletionsApi();
      setDeletions(items);
    } catch {
      // ignore offline
    } finally {
      setLoadingDeletions(false);
    }
  }, []);

  useEffect(() => {
    void loadDeletions();
  }, [loadDeletions]);

  // Auto-poll pending remote deletions every 30s up to 20 times (§9.9, T-69)
  const hasPending = deletions.some((d) => d.remote_status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    pollCountRef.current = 0;
    const timer = window.setInterval(async () => {
      if (pollCountRef.current >= 20) {
        window.clearInterval(timer);
        return;
      }
      pollCountRef.current += 1;
      await loadDeletions();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [hasPending, loadDeletions]);

  const handleThemeChange = (next: string) => {
    setTheme(next);
    if (next === "light" || next === "dark") {
      document.documentElement.setAttribute("data-theme", next);
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
  };

  const renderRemoteStatus = (rec: DeletionRecord) => {
    if (rec.remote_status === "confirmed") {
      return (
        <span
          style={{
            padding: "2px 6px",
            borderRadius: "4px",
            background: "var(--pb-success-bg)",
            color: "var(--pb-success)",
            border: "1px solid var(--pb-success)",
            fontSize: "0.75rem",
            fontWeight: 600,
          }}
        >
          ✓ 云端已确认删除
        </span>
      );
    }
    if (rec.remote_status === "pending") {
      return (
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
          <span
            style={{
              padding: "2px 6px",
              borderRadius: "4px",
              background: "var(--pb-warn-bg)",
              color: "var(--pb-warn)",
              border: "1px solid var(--pb-warn)",
              fontSize: "0.75rem",
              fontWeight: 600,
            }}
          >
            ⏳ 云端删除待确认
          </span>
          <button
            type="button"
            data-testid={`pb-deletion-refresh-${rec.id}`}
            onClick={() => void loadDeletions()}
            style={{
              minHeight: "26px",
              padding: "2px 8px",
              borderRadius: "4px",
              border: "1px solid var(--pb-border)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              fontSize: "0.75rem",
              cursor: "pointer",
            }}
          >
            刷新状态
          </button>
        </span>
      );
    }
    if (rec.remote_status === "failed") {
      return (
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
          <span
            style={{
              padding: "2px 6px",
              borderRadius: "4px",
              background: "var(--pb-danger-bg)",
              color: "var(--pb-danger)",
              border: "1px solid var(--pb-danger)",
              fontSize: "0.75rem",
              fontWeight: 600,
            }}
          >
            ✕ 云端删除失败{rec.error_message ? `：${rec.error_message}` : ""}
          </span>
          <button
            type="button"
            data-testid={`pb-deletion-retry-${rec.id}`}
            onClick={async () => {
              try {
                const updated = await retryDeletionApi(rec.id);
                setDeletions((prev) => prev.map((x) => (x.id === rec.id ? updated : x)));
                onAnnounce("已重新发起云端删除请求");
              } catch {
                onAnnounce("重试云端删除失败");
              }
            }}
            style={{
              minHeight: "26px",
              padding: "2px 8px",
              borderRadius: "4px",
              border: "1px solid var(--pb-danger)",
              background: "var(--pb-surface)",
              color: "var(--pb-danger)",
              fontSize: "0.75rem",
              cursor: "pointer",
            }}
          >
            重试
          </button>
        </span>
      );
    }
    const reasonText =
      rec.error_message && rec.error_message.includes("无法保证从远端删除")
        ? rec.error_message
        : rec.error_message && rec.error_message.includes("未提供删除接口")
          ? "提供方未提供删除接口"
          : "无需云端删除";
    return (
      <span
        style={{
          padding: "2px 6px",
          borderRadius: "4px",
          background: "var(--pb-surface-subtle)",
          color: "var(--pb-text-muted)",
          border: "1px solid var(--pb-border-light)",
          fontSize: "0.75rem",
        }}
      >
        — {reasonText}
      </span>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="应用设置与数据管理"
      data-testid="pb-settings-dialog"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1400,
        background: "rgba(15, 23, 42, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "600px",
          maxHeight: "86vh",
          overflowY: "auto",
          background: "var(--pb-surface)",
          border: "1px solid var(--pb-border)",
          borderRadius: "10px",
          padding: "20px",
          boxShadow: "0 12px 30px rgba(0, 0, 0, 0.24)",
        }}
      >
        <h2 style={{ marginTop: 0, fontSize: "1.15rem" }}>设置</h2>

        {/* Provider & Consent (§7.3, §7.4, T-43) */}
        <section aria-label="模型与授权设置" style={{ marginBottom: "18px" }}>
          <h3 style={{ fontSize: "0.95rem", margin: "0 0 8px" }}>模型提供方与授权</h3>
          <div
            style={{
              padding: "10px 12px",
              borderRadius: "6px",
              background: "var(--pb-surface-subtle)",
              fontSize: "0.85rem",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
            }}
          >
            <div style={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
              当前提供方：<strong>{providerSettings?.name ?? "mock"}</strong>
              {providerSettings?.api_format ? `（协议：${providerSettings.api_format}）` : ""}
              {activeModelDisplay ? ` · 模型：${activeModelDisplay}` : ""}
            </div>
            <div>
              配置状态：{providerSettings?.configured ? "✓ 已就绪" : "⚠ 未完成配置（请检查后端环境变量）"}
            </div>
            {canSelectModel && (
              <div data-testid="pb-settings-model-section" className="pb-model-inline-box">
                <ModelPickerContent providerSettings={providerSettings} onAnnounce={onAnnounce} />
              </div>
            )}
            <div
              data-testid="pb-settings-llm-access"
              style={{
                paddingTop: "4px",
                borderTop: "1px solid var(--pb-border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
              }}
            >
              {llmAccess === "open" && (
                <div>访问权限：开放访问（无密码演示模式）</div>
              )}
              {llmAccess === "disabled" && (
                <div style={{ color: "var(--pb-warn)", fontWeight: 600 }}>
                  {providerSettings?.password_store_corrupted
                    ? "访问权限：已禁用（访问密码存储文件 llm_password.json 已损坏，请管理员停机删除该文件并重启服务恢复）"
                    : "访问权限：已禁用（服务端未配置 PB_LLM_PASSWORD 或模型未就绪）"}
                </div>
              )}
              {llmAccess === "password" && (
                <>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <span>
                      访问权限：密码保护 ·{" "}
                      <strong
                        style={{
                          color: llmUnlocked
                            ? "var(--pb-success)"
                            : authStatus === "expired"
                              ? "var(--pb-danger)"
                              : "var(--pb-warn)",
                        }}
                      >
                        {llmUnlocked
                          ? `已解锁（令牌仅存于内存${
                              expiresAt
                                ? `，剩余约 ${Math.max(1, Math.ceil((expiresAt - Date.now()) / 60000))} 分钟`
                                : ""
                            }）`
                          : authStatus === "expired"
                            ? "令牌已过期，请重新解锁"
                            : "未解锁"}
                      </strong>
                    </span>
                    {llmUnlocked && (
                      <button
                        type="button"
                        data-testid="pb-settings-relock-btn"
                        onClick={() => {
                          setUnlockPassword("");
                          setUnlockError(null);
                          onRelockLlm();
                        }}
                        style={{
                          minHeight: "28px",
                          padding: "3px 10px",
                          borderRadius: "5px",
                          border: "1px solid var(--pb-border)",
                          background: "var(--pb-surface)",
                          color: "var(--pb-text)",
                          cursor: "pointer",
                          fontSize: "0.8rem",
                        }}
                      >
                        重新锁定
                      </button>
                    )}
                  </div>
                  {!llmUnlocked && (
                    <>
                      {authNotice && (
                        <div style={{ fontSize: "0.78rem", color: "var(--pb-warn)" }}>
                          {authNotice}
                        </div>
                      )}
                      <div style={{ fontSize: "0.76rem", color: "var(--pb-text-muted)" }}>
                        支持输入共享访问密码，或管理员在后台签发的 pbllm_ 限时令牌。
                      </div>
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (unlockSubmitting) return;
                          const pwd = unlockPassword;
                          if (!pwd.trim()) {
                            setUnlockError("请输入访问密码或 pbllm_ 限时令牌。");
                            return;
                          }
                          setUnlockSubmitting(true);
                          setUnlockError(null);
                          try {
                            await onUnlockWithPassword(pwd);
                            setUnlockPassword("");
                          } catch (err) {
                            setUnlockPassword("");
                            setUnlockError(err instanceof Error ? err.message : "解锁失败，请重试。");
                          } finally {
                            setUnlockSubmitting(false);
                          }
                        }}
                        style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}
                      >
                        <input
                          type="password"
                          data-testid="pb-settings-unlock-password"
                          aria-label="访问密码或限时令牌"
                          autoComplete="off"
                          placeholder="输入访问密码或 pbllm_ 限时令牌（不保存）"
                          value={unlockPassword}
                          disabled={unlockSubmitting}
                          onChange={(e) => setUnlockPassword(e.target.value)}
                          style={{
                            flex: 1,
                            minWidth: "160px",
                            minHeight: "30px",
                            padding: "3px 8px",
                            borderRadius: "5px",
                            border: "1px solid var(--pb-border)",
                            background: "var(--pb-surface)",
                            color: "var(--pb-text)",
                            fontSize: "0.82rem",
                          }}
                        />
                        <button
                          type="submit"
                          data-testid="pb-settings-unlock-btn"
                          disabled={unlockSubmitting}
                          style={{
                            minHeight: "30px",
                            padding: "3px 12px",
                            borderRadius: "5px",
                            border: "none",
                            background: "var(--pb-accent)",
                            color: "var(--pb-accent-contrast)",
                            fontWeight: 600,
                            fontSize: "0.8rem",
                            cursor: unlockSubmitting ? "wait" : "pointer",
                          }}
                        >
                          {unlockSubmitting ? "验证中…" : "解锁"}
                        </button>
                      </form>
                      {unlockError && (
                        <div
                          role="alert"
                          data-testid="pb-settings-unlock-error"
                          style={{ fontSize: "0.78rem", color: "var(--pb-danger)" }}
                        >
                          {unlockError}
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
              {providerSettings?.admin_enabled ? (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    flexWrap: "wrap",
                    paddingTop: "6px",
                    borderTop: "1px dashed var(--pb-border-subtle)",
                  }}
                >
                  <span style={{ fontSize: "0.78rem", color: "var(--pb-text-muted)" }}>
                    管理后台（令牌与访问控制）
                  </span>
                  <a
                    href="#/admin"
                    data-testid="pb-settings-admin-link"
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                      e.preventDefault();
                      onClose();
                      if (window.location.hash !== "#/admin") {
                        window.location.hash = "#/admin";
                      }
                    }}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      minHeight: "28px",
                      padding: "3px 10px",
                      borderRadius: "5px",
                      border: "1px solid var(--pb-border)",
                      background: "var(--pb-surface)",
                      color: "var(--pb-accent)",
                      fontWeight: 600,
                      fontSize: "0.78rem",
                      textDecoration: "none",
                      whiteSpace: "nowrap",
                    }}
                  >
                    进入管理后台
                  </a>
                </div>
              ) : (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    flexWrap: "wrap",
                    paddingTop: "6px",
                    borderTop: "1px dashed var(--pb-border-subtle)",
                  }}
                >
                  <span style={{ fontSize: "0.78rem", color: "var(--pb-text-muted)" }}>
                    共享访问密码
                  </span>
                  <a
                    href="#/password"
                    data-testid="pb-settings-password-link"
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                      e.preventDefault();
                      onClose();
                      if (window.location.hash !== "#/password") {
                        window.location.hash = "#/password";
                      }
                    }}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      minHeight: "28px",
                      padding: "3px 10px",
                      borderRadius: "5px",
                      border: "1px solid var(--pb-border)",
                      background: "var(--pb-surface)",
                      color: providerSettings?.password_management ? "var(--pb-accent)" : "var(--pb-text)",
                      fontWeight: 600,
                      fontSize: "0.78rem",
                      textDecoration: "none",
                      whiteSpace: "nowrap",
                    }}
                  >
                    密码管理
                  </a>
                </div>
              )}
            </div>
            {providerSettings?.is_cloud && (
              <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                <span>
                  云端授权状态：
                  {providerSettings.consent === "always"
                    ? "始终允许"
                    : providerSettings.consent === "session"
                      ? "本次会话已允许"
                      : "未授权"}
                </span>
                {providerSettings.consent && (
                  <button
                    type="button"
                    data-testid="pb-revoke-consent-btn"
                    onClick={async () => {
                      await revokeConsentApi(providerSettings.name);
                      await onRefreshProvider();
                      onAnnounce("已撤销云端模型授权");
                    }}
                    style={{
                      minHeight: "28px",
                      padding: "3px 10px",
                      borderRadius: "5px",
                      border: "1px solid var(--pb-danger)",
                      background: "var(--pb-surface)",
                      color: "var(--pb-danger)",
                      cursor: "pointer",
                      fontSize: "0.8rem",
                    }}
                  >
                    撤销授权
                  </button>
                )}
              </div>
            )}
            {mtSessionConsent && (
              <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                <span>默认机器翻译外发（Google Translate / MyMemory）：本次会话已允许</span>
                {onRevokeMtConsent && (
                  <button
                    type="button"
                    data-testid="pb-revoke-mt-consent-btn"
                    onClick={onRevokeMtConsent}
                    style={{
                      minHeight: "28px",
                      padding: "3px 10px",
                      borderRadius: "5px",
                      border: "1px solid var(--pb-danger)",
                      background: "var(--pb-surface)",
                      color: "var(--pb-danger)",
                      cursor: "pointer",
                      fontSize: "0.8rem",
                    }}
                  >
                    撤销外发授权
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

        {/* PDF Parsing & Reading Order */}
        {currentPaper && (
          <section aria-label="PDF 文本解析顺序" style={{ marginBottom: "18px" }}>
            <h3 style={{ fontSize: "0.95rem", margin: "0 0 8px" }}>PDF 文本解析与区域分割顺序</h3>
            <div
              style={{
                padding: "10px 12px",
                borderRadius: "6px",
                background: "var(--pb-surface-subtle)",
                fontSize: "0.85rem",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <label htmlFor="pb-settings-reading-order">当前论文解析顺序</label>
                <select
                  id="pb-settings-reading-order"
                  data-testid="pb-settings-reading-order-select"
                  value={draftOrder}
                  disabled={reparsingPaper || currentPaper.file_missing}
                  onChange={(e) => setDraftOrder(e.target.value as ReadingOrder)}
                  style={{
                    minHeight: "30px",
                    padding: "3px 8px",
                    borderRadius: "5px",
                    border: "1px solid var(--pb-border)",
                    background: "var(--pb-surface)",
                    color: "var(--pb-text)",
                  }}
                >
                  <option value="auto">智能分栏（自动识别单/双栏）</option>
                  <option value="top_to_bottom">从上到下（同行从左到右）</option>
                  <option value="left_to_right">从左到右（左栏优先）</option>
                </select>
                <button
                  type="button"
                  data-testid="pb-settings-reparse-btn"
                  disabled={reparsingPaper || currentPaper.file_missing}
                  onClick={() => void onReparsePaper(draftOrder)}
                  style={{
                    minHeight: "30px",
                    padding: "4px 12px",
                    borderRadius: "5px",
                    border: "none",
                    background:
                      reparsingPaper || currentPaper.file_missing
                        ? "var(--pb-border-light)"
                        : "var(--pb-accent)",
                    color:
                      reparsingPaper || currentPaper.file_missing
                        ? "var(--pb-text-muted)"
                        : "var(--pb-accent-contrast)",
                    fontWeight: 600,
                    fontSize: "0.82rem",
                    cursor: reparsingPaper || currentPaper.file_missing ? "not-allowed" : "pointer",
                  }}
                >
                  {reparsingPaper ? "重新解析中…" : "按此顺序重新解析"}
                </button>
              </div>
              <div style={{ fontSize: "0.76rem", color: "var(--pb-text-muted)", lineHeight: 1.45 }}>
                重新解析将按所选顺序更新目录、段落区域与双击选段边界，已有标记会自动重新锚定。
              </div>
            </div>
          </section>
        )}

        {/* Keyboard & Theme (§9.5, T-74) */}
        <section aria-label="快捷键与外观" style={{ marginBottom: "18px" }}>
          <h3 style={{ fontSize: "0.95rem", margin: "0 0 8px" }}>快捷键与主题</h3>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              cursor: "pointer",
              marginBottom: "10px",
              fontSize: "0.88rem",
            }}
          >
            <input
              type="checkbox"
              data-testid="pb-single-key-toggle"
              checked={singleKeyEnabled}
              onChange={(e) => onToggleSingleKey(e.target.checked)}
            />
            <span>启用单键快捷键（/ 聚焦搜索框，J/K 切换阅读段落）</span>
          </label>

          <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.88rem" }}>
            <label htmlFor="pb-theme-select">界面主题</label>
            <select
              id="pb-theme-select"
              data-testid="pb-theme-select"
              value={theme}
              onChange={(e) => handleThemeChange(e.target.value)}
              style={{
                minHeight: "30px",
                padding: "3px 8px",
                borderRadius: "5px",
                border: "1px solid var(--pb-border)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
              }}
            >
              <option value="auto">跟随系统</option>
              <option value="light">浅色主题</option>
              <option value="dark">深色主题</option>
            </select>
          </div>
        </section>

        {/* Data & Deletion (§9.9, T-69) */}
        <section aria-label="数据与删除" data-testid="pb-data-deletion-section" style={{ marginBottom: "18px" }}>
          <h3 style={{ fontSize: "0.95rem", margin: "0 0 8px" }}>数据与删除</h3>

          {papers.length > 0 && (
            <div style={{ marginBottom: "12px" }}>
              <div style={{ fontSize: "0.82rem", color: "var(--pb-text-muted)", marginBottom: "6px" }}>
                已导入论文（删除将永久清除本地 PDF、章节、笔记、回答与译文）
              </div>
              <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "6px" }}>
                {papers.map((p) => (
                  <li
                    key={p.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      padding: "6px 10px",
                      borderRadius: "6px",
                      border: "1px solid var(--pb-border-light)",
                    }}
                  >
                    <span style={{ fontSize: "0.85rem" }}>
                      {p.title}（{p.page_count} 页）
                    </span>
                    <button
                      type="button"
                      data-testid={`pb-delete-paper-btn-${p.id}`}
                      onClick={() => onRequestDeletePaper(p)}
                      style={{
                        minHeight: "28px",
                        padding: "3px 10px",
                        borderRadius: "5px",
                        border: "1px solid var(--pb-danger)",
                        background: "var(--pb-surface)",
                        color: "var(--pb-danger)",
                        cursor: "pointer",
                        fontSize: "0.8rem",
                      }}
                    >
                      删除论文
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "6px" }}>
            <span style={{ fontSize: "0.84rem", fontWeight: 600 }}>删除记录</span>
            <button
              type="button"
              data-testid="pb-refresh-deletions-btn"
              disabled={loadingDeletions}
              onClick={() => void loadDeletions()}
              style={{
                minHeight: "28px",
                padding: "2px 10px",
                borderRadius: "5px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                fontSize: "0.78rem",
                cursor: "pointer",
              }}
            >
              {loadingDeletions ? "刷新中…" : "手动刷新"}
            </button>
          </div>

          {deletions.length === 0 ? (
            <p style={{ fontSize: "0.82rem", color: "var(--pb-text-muted)", margin: "4px 0" }}>
              暂无删除记录。
            </p>
          ) : (
            <ul
              data-testid="pb-deletion-history-list"
              style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: "8px" }}
            >
              {deletions.map((rec) => (
                <li
                  key={rec.id}
                  data-testid={`pb-deletion-row-${rec.id}`}
                  style={{
                    padding: "8px 10px",
                    borderRadius: "6px",
                    border: "1px solid var(--pb-border-light)",
                    background: "var(--pb-surface)",
                    fontSize: "0.82rem",
                    display: "flex",
                    flexDirection: "column",
                    gap: "5px",
                  }}
                >
                  <div style={{ fontWeight: 600 }}>{rec.target_label}</div>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                    <span
                      style={{
                        padding: "2px 6px",
                        borderRadius: "4px",
                        background: "var(--pb-success-bg)",
                        color: "var(--pb-success)",
                        border: "1px solid var(--pb-success)",
                        fontSize: "0.75rem",
                        fontWeight: 600,
                      }}
                    >
                      ✓ 本地已清除
                    </span>
                    {renderRemoteStatus(rec)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            data-testid="pb-settings-close-btn"
            onClick={onClose}
            style={{
              minHeight: "34px",
              padding: "6px 16px",
              borderRadius: "6px",
              border: "1px solid var(--pb-border)",
              background: "var(--pb-surface)",
              color: "var(--pb-text)",
              cursor: "pointer",
            }}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
