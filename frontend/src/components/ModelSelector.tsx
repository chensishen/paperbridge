import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LlmAccessMode, ProviderSettings } from "../api/client";
import {
  getLlmModelSnapshot,
  LlmAuthStatus,
  LlmModelSnapshot,
  setSelectedLlmModel,
  subscribeLlmModels,
} from "../api/llmAuth";
import { loadLlmModels } from "../hooks/useLlmAccess";
import { BreakpointMode } from "../store/appStore";
import "./ModelSelector.css";

export function useLlmModelSelection(): LlmModelSnapshot {
  return useSyncExternalStore(
    subscribeLlmModels,
    getLlmModelSnapshot,
    getLlmModelSnapshot
  );
}

export function resolveEffectiveModelName(
  providerSettings: ProviderSettings | null,
  modelSnap: LlmModelSnapshot
): string {
  return (
    modelSnap.selectedModel ??
    modelSnap.defaultModel ??
    providerSettings?.model ??
    providerSettings?.name ??
    "default"
  );
}

interface ModelPickerContentProps {
  providerSettings: ProviderSettings | null;
  onSelectDone?: () => void;
  onAnnounce?: (msg: string) => void;
  footerAction?: React.ReactNode;
  autoFocusSearch?: boolean;
}

export function ModelPickerContent({
  providerSettings,
  onSelectDone,
  onAnnounce,
  footerAction,
  autoFocusSearch = false,
}: ModelPickerContentProps): React.ReactElement {
  const modelSnap = useLlmModelSelection();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (modelSnap.status === "idle") {
      void loadLlmModels(false);
    }
  }, [modelSnap.status]);

  useEffect(() => {
    if (autoFocusSearch) {
      searchRef.current?.focus();
    }
  }, [autoFocusSearch]);

  const effectiveModel = resolveEffectiveModelName(providerSettings, modelSnap);
  const defaultName = modelSnap.defaultModel ?? providerSettings?.model ?? null;
  const isOverridden =
    modelSnap.selectedModel !== null &&
    (defaultName === null || modelSnap.selectedModel !== defaultName);

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return modelSnap.models;
    return modelSnap.models.filter((m) => m.toLowerCase().includes(q));
  }, [modelSnap.models, query]);

  return (
    <div className="pb-model-picker">
      <div className="pb-model-picker-header">
        <div className="pb-model-current-wrap" data-testid="pb-model-current-display">
          <span>当前模型：</span>
          <span className="pb-model-current-value">{effectiveModel}</span>
          <span>
            {modelSnap.selectedModel === null
              ? "（默认）"
              : isOverridden
                ? "（当前标签页已切换）"
                : "（已手动指定）"}
          </span>
        </div>
        <div className="pb-model-header-actions">
          {modelSnap.selectedModel !== null && (
            <button
              type="button"
              data-testid="pb-model-reset-btn"
              className="pb-model-action-btn"
              onClick={() => {
                setSelectedLlmModel(null);
                onAnnounce?.("已恢复默认模型");
              }}
            >
              恢复默认
            </button>
          )}
          <button
            type="button"
            data-testid="pb-model-refresh-btn"
            className="pb-model-action-btn"
            disabled={modelSnap.status === "loading"}
            onClick={() => void loadLlmModels(true)}
          >
            {modelSnap.status === "loading" ? "加载中…" : "刷新"}
          </button>
        </div>
      </div>

      <input
        ref={searchRef}
        type="search"
        data-testid="pb-model-search-input"
        aria-label="搜索模型"
        placeholder="搜索模型 ID（如 deepseek、auto）…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="pb-model-search-input"
      />

      {modelSnap.status === "error" && modelSnap.error && (
        <div role="alert" data-testid="pb-model-list-error" className="pb-model-error">
          <span>{modelSnap.error}</span>
          <button
            type="button"
            data-testid="pb-model-retry-btn"
            className="pb-model-action-btn"
            onClick={() => void loadLlmModels(true)}
          >
            重试
          </button>
        </div>
      )}

      {modelSnap.status === "loading" && modelSnap.models.length === 0 && (
        <div data-testid="pb-model-loading" className="pb-model-status">
          正在加载可用模型列表…
        </div>
      )}

      {modelSnap.status === "ready" && modelSnap.models.length === 0 && (
        <div className="pb-model-status">
          暂无可选模型列表，当前将沿用服务端默认模型。
        </div>
      )}

      {modelSnap.models.length > 0 && filteredModels.length === 0 && (
        <div className="pb-model-status">未找到匹配“{query.trim()}”的模型。</div>
      )}

      {filteredModels.length > 0 && (
        <div
          role="listbox"
          aria-label="可用模型列表"
          data-testid="pb-model-list"
          className="pb-model-list"
        >
          {filteredModels.map((modelId) => {
            const isSelected =
              modelSnap.selectedModel !== null
                ? modelSnap.selectedModel === modelId
                : modelId === defaultName;
            const isDefault = defaultName !== null && modelId === defaultName;
            return (
              <button
                key={modelId}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-testid="pb-model-option"
                data-model-id={modelId}
                className={`pb-model-option${isSelected ? " is-selected" : ""}`}
                onClick={() => {
                  setSelectedLlmModel(modelId);
                  onAnnounce?.(`已切换当前标签页模型为 ${modelId}`);
                  onSelectDone?.();
                }}
              >
                <span className="pb-model-option-name">{modelId}</span>
                <span className="pb-model-option-meta">
                  {isDefault && <span className="pb-model-tag">默认</span>}
                  {isSelected && <span aria-hidden="true">✓</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="pb-model-picker-footer">
        <span>仅在当前标签页内存中生效，不影响全局设置。</span>
        {footerAction}
      </div>
    </div>
  );
}

interface TopBarModelControlProps {
  providerSettings: ProviderSettings | null;
  llmAccess: LlmAccessMode;
  llmUnlocked: boolean;
  authStatus: LlmAuthStatus;
  breakpoint: BreakpointMode;
  hasCurrentPaper: boolean;
  onOpenUnlock: () => void;
  onRelockLlm: () => void;
}

export function TopBarModelControl({
  providerSettings,
  llmAccess,
  llmUnlocked,
  authStatus,
  breakpoint,
  hasCurrentPaper,
  onOpenUnlock,
  onRelockLlm,
}: TopBarModelControlProps): React.ReactElement | null {
  const modelSnap = useLlmModelSelection();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 56, right: 12 });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const badgeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!llmUnlocked) {
      setMenuOpen(false);
    }
  }, [llmUnlocked]);

  useEffect(() => {
    if (!menuOpen) return;
    const positionMenu = () => {
      const rect = badgeRef.current?.getBoundingClientRect();
      if (!rect) return;
      const maxRight = Math.max(12, window.innerWidth - 392);
      setMenuPosition({
        top: Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 180)),
        right: breakpoint === "narrow" ? 12 : Math.min(maxRight, Math.max(12, window.innerWidth - rect.right)),
      });
    };
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        badgeRef.current?.focus();
        setMenuOpen(false);
      }
    };
    positionMenu();
    window.addEventListener("resize", positionMenu);
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("resize", positionMenu);
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [breakpoint, menuOpen]);

  if (!providerSettings) return null;

  if (llmAccess === "disabled" || !providerSettings.configured) {
    if (breakpoint !== "wide" && hasCurrentPaper) return null;
    return (
      <span
        data-testid="pb-topbar-model-badge"
        className="pb-model-static-badge pb-model-static-badge--warn"
      >
        {!providerSettings.configured ? "未配置模型" : "模型已禁用"}
      </span>
    );
  }

  // Keep original mock demo badge unchanged on wide viewports for 1440px screenshot baselines
  if (llmAccess === "open" && !providerSettings.is_cloud) {
    if (breakpoint !== "wide") return null;
    return (
      <span
        data-testid="pb-topbar-model-badge"
        style={{
          fontSize: "0.74rem",
          padding: "3px 8px",
          borderRadius: "999px",
          border: "1px solid var(--pb-border-subtle)",
          background: "var(--pb-surface-subtle)",
          color: "var(--pb-text-muted)",
          fontWeight: 600,
          whiteSpace: "nowrap",
          maxWidth: "96px",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        演示模式
      </span>
    );
  }

  // Locked state preserves original unlock button compatibility
  if (llmAccess === "password" && !llmUnlocked) {
    return (
      <button
        type="button"
        data-testid="pb-topbar-lock-btn"
        title="模型受密码或限时令牌保护（点击解锁）"
        onClick={onOpenUnlock}
        className="pb-model-lock-btn pb-model-lock-btn--locked"
      >
        <span data-testid="pb-topbar-model-badge">
          {authStatus === "expired" ? "🔒 已过期" : "🔒 未解锁"}
        </span>
      </button>
    );
  }

  const effectiveModel = resolveEffectiveModelName(providerSettings, modelSnap);
  const showStandaloneLockInTopBar = llmAccess === "password" && !hasCurrentPaper;

  return (
    <div className="pb-model-control" ref={containerRef}>
      <button
        ref={badgeRef}
        type="button"
        data-testid="pb-topbar-model-badge"
        aria-expanded={menuOpen}
        aria-haspopup="dialog"
        title={`当前模型：${effectiveModel}（点击打开模型列表）`}
        onClick={() => setMenuOpen((prev) => !prev)}
        className="pb-model-badge-btn"
      >
        <span className="pb-model-badge-dot" aria-hidden="true">
          ●
        </span>
        <span className="pb-model-badge-name">{effectiveModel}</span>
        <span className="pb-model-badge-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      {showStandaloneLockInTopBar && (
        <button
          type="button"
          data-testid="pb-topbar-lock-btn"
          aria-label="锁定模型访问"
          title="锁定模型访问并立即清除当前令牌"
          onClick={() => {
            setMenuOpen(false);
            onRelockLlm();
          }}
          className="pb-model-lock-btn pb-model-lock-btn--unlocked"
        >
          🔒 锁定
        </button>
      )}

      {menuOpen && (
        <div
          role="dialog"
          aria-label="选择当前标签页模型"
          data-testid="pb-model-picker-popover"
          className={`pb-model-popover${breakpoint === "narrow" ? " pb-model-popover--narrow" : ""}`}
          style={{
            ...menuPosition,
            maxHeight: `min(440px, calc(100dvh - ${menuPosition.top + 12}px))`,
          }}
        >
          <ModelPickerContent
            providerSettings={providerSettings}
            autoFocusSearch
            onSelectDone={() => {
              setMenuOpen(false);
              badgeRef.current?.focus();
            }}
            footerAction={
              llmAccess === "password" && !showStandaloneLockInTopBar ? (
                <button
                  type="button"
                  data-testid="pb-topbar-lock-btn"
                  className="pb-model-menu-lock-btn"
                  onClick={() => {
                    setMenuOpen(false);
                    onRelockLlm();
                  }}
                >
                  🔒 锁定模型访问
                </button>
              ) : null
            }
          />
        </div>
      )}
    </div>
  );
}
