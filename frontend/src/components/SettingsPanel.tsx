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
import "./SettingsPanel.css";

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
      return <span className="pb-settings-pill pb-settings-pill--ok">✓ 云端已确认删除</span>;
    }
    if (rec.remote_status === "pending") {
      return (
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
          <span className="pb-settings-pill pb-settings-pill--warn">⏳ 云端删除待确认</span>
          <button
            type="button"
            data-testid={`pb-deletion-refresh-${rec.id}`}
            onClick={() => void loadDeletions()}
            className="pb-settings-btn pb-settings-btn--secondary pb-settings-btn--sm"
          >
            刷新状态
          </button>
        </span>
      );
    }
    if (rec.remote_status === "failed") {
      return (
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
          <span className="pb-settings-pill pb-settings-pill--danger">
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
            className="pb-settings-btn pb-settings-btn--danger pb-settings-btn--sm"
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
    return <span className="pb-settings-pill pb-settings-pill--neutral">— {reasonText}</span>;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="应用设置与数据管理"
      data-testid="pb-settings-dialog"
      className="pb-settings-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="pb-settings-modal">
        <header className="pb-settings-header">
          <div>
            <h2 className="pb-settings-title">设置</h2>
            <p className="pb-settings-subtitle">管理模型访问、解析规则、外观与本地数据</p>
          </div>
          <button
            type="button"
            aria-label="关闭设置"
            onClick={onClose}
            className="pb-settings-icon-close"
          >
            ×
          </button>
        </header>

        <div className="pb-settings-body">
          {/* Provider & Consent (§7.3, §7.4, T-43) */}
          <section aria-label="模型与授权设置" className="pb-settings-section">
            <div className="pb-settings-section-head">
              <h3 className="pb-settings-section-title">模型提供方与授权</h3>
            </div>

            <div className="pb-settings-group">
              <div className="pb-settings-row">
                <div className="pb-settings-row-main">
                  <div className="pb-settings-meta-line">
                    <span className="pb-settings-row-label">{providerSettings?.name ?? "mock"}</span>
                    {providerSettings?.api_format && (
                      <span className="pb-settings-pill pb-settings-pill--neutral">
                        {providerSettings.api_format}
                      </span>
                    )}
                    {activeModelDisplay && (
                      <span className="pb-settings-code-pill">{activeModelDisplay}</span>
                    )}
                  </div>
                  <div className="pb-settings-row-desc">
                    当前使用的模型提供方与默认对话模型
                  </div>
                </div>
                <span
                  className={`pb-settings-pill ${
                    providerSettings?.configured ? "pb-settings-pill--ok" : "pb-settings-pill--warn"
                  }`}
                >
                  {providerSettings?.configured ? "✓ 已就绪" : "⚠ 未配置"}
                </span>
              </div>

              {canSelectModel && (
                <div data-testid="pb-settings-model-section" className="pb-model-inline-box pb-settings-model-wrap">
                  <ModelPickerContent providerSettings={providerSettings} onAnnounce={onAnnounce} />
                </div>
              )}

              <div
                data-testid="pb-settings-llm-access"
                className="pb-settings-row pb-settings-row--stack"
              >
                {llmAccess === "open" && (
                  <div className="pb-settings-meta-line" style={{ justifyContent: "space-between" }}>
                    <span className="pb-settings-row-label">访问权限</span>
                    <span className="pb-settings-pill pb-settings-pill--ok">开放访问（无密码演示模式）</span>
                  </div>
                )}

                {llmAccess === "disabled" && (
                  <div className="pb-settings-alert-text" style={{ fontWeight: 600 }}>
                    {providerSettings?.password_store_corrupted
                      ? "访问权限：已禁用（访问密码存储文件 llm_password.json 已损坏，请管理员停机删除该文件并重启服务恢复）"
                      : "访问权限：已禁用（服务端未配置 PB_LLM_PASSWORD 或模型未就绪）"}
                  </div>
                )}

                {llmAccess === "password" && (
                  <>
                    <div className="pb-settings-meta-line" style={{ justifyContent: "space-between" }}>
                      <div className="pb-settings-row-main">
                        <span className="pb-settings-row-label">访问权限 · 密码保护</span>
                        {!llmUnlocked && (
                          <span className="pb-settings-row-desc">
                            支持输入共享访问密码，或管理员在后台签发的 pbllm_ 限时令牌。
                          </span>
                        )}
                      </div>
                      <div className="pb-settings-meta-line">
                        <span
                          className={`pb-settings-pill ${
                            llmUnlocked
                              ? "pb-settings-pill--ok"
                              : authStatus === "expired"
                                ? "pb-settings-pill--danger"
                                : "pb-settings-pill--warn"
                          }`}
                        >
                          {llmUnlocked
                            ? `已解锁${
                                expiresAt
                                  ? ` · 剩约 ${Math.max(1, Math.ceil((expiresAt - Date.now()) / 60000))} 分钟`
                                  : ""
                              }`
                            : authStatus === "expired"
                              ? "令牌已过期"
                              : "未解锁"}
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
                            className="pb-settings-btn pb-settings-btn--secondary pb-settings-btn--sm"
                          >
                            重新锁定
                          </button>
                        )}
                      </div>
                    </div>

                    {llmUnlocked && (
                      <div className="pb-settings-row-desc">
                        令牌仅保存在当前内存会话中，刷新页面或重新锁定后需重新验证。
                      </div>
                    )}

                    {!llmUnlocked && (
                      <>
                        {authNotice && <div className="pb-settings-alert-text">{authNotice}</div>}
                        <form
                          className="pb-settings-unlock-form"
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
                            className="pb-settings-input"
                          />
                          <button
                            type="submit"
                            data-testid="pb-settings-unlock-btn"
                            disabled={unlockSubmitting}
                            className="pb-settings-btn pb-settings-btn--primary"
                          >
                            {unlockSubmitting ? "验证中…" : "解锁"}
                          </button>
                        </form>
                        {unlockError && (
                          <div
                            role="alert"
                            data-testid="pb-settings-unlock-error"
                            className="pb-settings-error-text"
                          >
                            {unlockError}
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>

              {providerSettings?.admin_enabled ? (
                <div className="pb-settings-row">
                  <div className="pb-settings-row-main">
                    <span className="pb-settings-row-label">管理后台</span>
                    <span className="pb-settings-row-desc">签发与吊销限时令牌、管理访问控制策略</span>
                  </div>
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
                    className="pb-settings-btn pb-settings-btn--accent-soft"
                  >
                    进入管理后台
                  </a>
                </div>
              ) : (
                <div className="pb-settings-row">
                  <div className="pb-settings-row-main">
                    <span className="pb-settings-row-label">共享访问密码</span>
                    <span className="pb-settings-row-desc">修改或重置当前实例的共享访问密码</span>
                  </div>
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
                    className={`pb-settings-btn ${
                      providerSettings?.password_management
                        ? "pb-settings-btn--accent-soft"
                        : "pb-settings-btn--secondary"
                    }`}
                  >
                    密码管理
                  </a>
                </div>
              )}

              {providerSettings?.is_cloud && (
                <div className="pb-settings-row">
                  <div className="pb-settings-row-main">
                    <div className="pb-settings-meta-line">
                      <span className="pb-settings-row-label">云端授权状态</span>
                      <span
                        className={`pb-settings-pill ${
                          providerSettings.consent
                            ? "pb-settings-pill--ok"
                            : "pb-settings-pill--neutral"
                        }`}
                      >
                        {providerSettings.consent === "always"
                          ? "始终允许"
                          : providerSettings.consent === "session"
                            ? "本次会话已允许"
                            : "未授权"}
                      </span>
                    </div>
                  </div>
                  {providerSettings.consent && (
                    <button
                      type="button"
                      data-testid="pb-revoke-consent-btn"
                      onClick={async () => {
                        await revokeConsentApi(providerSettings.name);
                        await onRefreshProvider();
                        onAnnounce("已撤销云端模型授权");
                      }}
                      className="pb-settings-btn pb-settings-btn--danger pb-settings-btn--sm"
                    >
                      撤销授权
                    </button>
                  )}
                </div>
              )}

              {mtSessionConsent && (
                <div className="pb-settings-row">
                  <div className="pb-settings-row-main">
                    <div className="pb-settings-meta-line">
                      <span className="pb-settings-row-label">默认机器翻译外发</span>
                      <span className="pb-settings-pill pb-settings-pill--ok">本次会话已允许</span>
                    </div>
                    <span className="pb-settings-row-desc">Google Translate / MyMemory</span>
                  </div>
                  {onRevokeMtConsent && (
                    <button
                      type="button"
                      data-testid="pb-revoke-mt-consent-btn"
                      onClick={onRevokeMtConsent}
                      className="pb-settings-btn pb-settings-btn--danger pb-settings-btn--sm"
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
            <section aria-label="PDF 文本解析顺序" className="pb-settings-section">
              <div className="pb-settings-section-head">
                <h3 className="pb-settings-section-title">PDF 文本解析与区域分割顺序</h3>
              </div>
              <div className="pb-settings-group">
                <div className="pb-settings-row pb-settings-row--stack">
                  <div className="pb-settings-reparse-controls" style={{ justifyContent: "space-between" }}>
                    <label htmlFor="pb-settings-reading-order" className="pb-settings-row-label">
                      当前论文解析顺序
                    </label>
                    <div className="pb-settings-reparse-controls">
                      <select
                        id="pb-settings-reading-order"
                        data-testid="pb-settings-reading-order-select"
                        value={draftOrder}
                        disabled={reparsingPaper || currentPaper.file_missing}
                        onChange={(e) => setDraftOrder(e.target.value as ReadingOrder)}
                        className="pb-settings-select"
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
                        className="pb-settings-btn pb-settings-btn--primary"
                      >
                        {reparsingPaper ? "重新解析中…" : "按此顺序重新解析"}
                      </button>
                    </div>
                  </div>
                  <div className="pb-settings-row-desc">
                    重新解析将按所选顺序更新目录、段落区域与双击选段边界，已有标记会自动重新锚定。
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Keyboard & Theme (§9.5, T-74) */}
          <section aria-label="快捷键与外观" className="pb-settings-section">
            <div className="pb-settings-section-head">
              <h3 className="pb-settings-section-title">快捷键与外观</h3>
            </div>
            <div className="pb-settings-group">
              <div className="pb-settings-row">
                <div className="pb-settings-row-main">
                  <span className="pb-settings-row-label">单键快捷键</span>
                  <span className="pb-settings-row-desc">/ 聚焦搜索框，J / K 切换阅读段落</span>
                </div>
                <label className="pb-settings-switch" aria-label="启用单键快捷键">
                  <input
                    type="checkbox"
                    data-testid="pb-single-key-toggle"
                    checked={singleKeyEnabled}
                    onChange={(e) => onToggleSingleKey(e.target.checked)}
                  />
                  <span className="pb-settings-switch-track" aria-hidden="true" />
                </label>
              </div>

              <div className="pb-settings-row">
                <div className="pb-settings-row-main">
                  <label htmlFor="pb-theme-select" className="pb-settings-row-label">
                    界面主题
                  </label>
                  <span className="pb-settings-row-desc">切换浅色、深色或跟随系统外观</span>
                </div>
                <select
                  id="pb-theme-select"
                  data-testid="pb-theme-select"
                  value={theme}
                  onChange={(e) => handleThemeChange(e.target.value)}
                  className="pb-settings-select"
                >
                  <option value="auto">跟随系统</option>
                  <option value="light">浅色主题</option>
                  <option value="dark">深色主题</option>
                </select>
              </div>
            </div>
          </section>

          {/* Data & Deletion (§9.9, T-69) */}
          <section aria-label="数据与删除" data-testid="pb-data-deletion-section" className="pb-settings-section">
            <div className="pb-settings-section-head">
              <h3 className="pb-settings-section-title">数据与删除</h3>
            </div>

            {papers.length > 0 && (
              <>
                <div className="pb-settings-row-desc" style={{ padding: "0 4px" }}>
                  已导入论文（删除将永久清除本地 PDF、章节、笔记、回答与译文）
                </div>
                <ul className="pb-settings-group pb-settings-list-reset">
                  {papers.map((p) => (
                    <li key={p.id} className="pb-settings-row">
                      <div className="pb-settings-row-main">
                        <div className="pb-settings-meta-line">
                          <span className="pb-settings-row-label">{p.title}</span>
                          <span className="pb-settings-pill pb-settings-pill--neutral">
                            {p.page_count} 页
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`pb-delete-paper-btn-${p.id}`}
                        onClick={() => onRequestDeletePaper(p)}
                        className="pb-settings-btn pb-settings-btn--danger pb-settings-btn--sm"
                      >
                        删除论文
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}

            <div className="pb-settings-subhead">
              <span className="pb-settings-subhead-label">删除记录</span>
              <button
                type="button"
                data-testid="pb-refresh-deletions-btn"
                disabled={loadingDeletions}
                onClick={() => void loadDeletions()}
                className="pb-settings-btn pb-settings-btn--secondary pb-settings-btn--sm"
              >
                {loadingDeletions ? "刷新中…" : "手动刷新"}
              </button>
            </div>

            {deletions.length === 0 ? (
              <div className="pb-settings-empty">暂无删除记录</div>
            ) : (
              <ul
                data-testid="pb-deletion-history-list"
                className="pb-settings-group pb-settings-list-reset"
              >
                {deletions.map((rec) => (
                  <li
                    key={rec.id}
                    data-testid={`pb-deletion-row-${rec.id}`}
                    className="pb-settings-row pb-settings-row--stack"
                    style={{ gap: "6px" }}
                  >
                    <div className="pb-settings-row-label">{rec.target_label}</div>
                    <div className="pb-settings-meta-line">
                      <span className="pb-settings-pill pb-settings-pill--ok">✓ 本地已清除</span>
                      {renderRemoteStatus(rec)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <footer className="pb-settings-footer">
          <button
            type="button"
            data-testid="pb-settings-close-btn"
            onClick={onClose}
            className="pb-settings-btn pb-settings-btn--secondary"
            style={{ minHeight: "36px", padding: "6px 20px" }}
          >
            关闭
          </button>
        </footer>
      </div>
    </div>
  );
}
