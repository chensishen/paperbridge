import React from "react";
import {
  LlmAccessMode,
  PaperSummary,
  ProviderSettings,
  resolveAnchorApi,
} from "../api/client";
import { LlmAuthStatus } from "../api/llmAuth";
import { BreakpointMode, useAppStore } from "../store/appStore";
import { SelectionUnit, snapDomSelectionToQuote } from "../utils/selectionSnap";
import { ReaderHandle } from "./Reader";

interface TopBarProps {
  currentPaper: PaperSummary | null;
  papersList: PaperSummary[];
  providerSettings: ProviderSettings | null;
  llmAccess: LlmAccessMode;
  llmUnlocked: boolean;
  authStatus: LlmAuthStatus;
  breakpoint: BreakpointMode;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  showPapersMenu: boolean;
  showSettingsModal: boolean;
  showTranslatedPdf: boolean;
  showTranslateMenu: boolean;
  collapsedBadgeText: string | null;
  assistantUnseen: "none" | "new" | "failed";
  pageInput: string;
  pageInputRef: React.RefObject<HTMLInputElement>;
  searchInputRef: React.RefObject<HTMLInputElement>;
  readerRef: React.RefObject<ReaderHandle>;
  onToggleLeftCollapsed: () => void;
  onToggleRightCollapsed: () => void;
  onSetRightCollapsed: (collapsed: boolean) => void;
  onSetShowPapersMenu: React.Dispatch<React.SetStateAction<boolean>>;
  onOpenPaper: (paperId: string) => Promise<void>;
  onOpenImport: () => void;
  onOpenSettings: () => void;
  onOpenUnlock: () => void;
  onRelockLlm: () => void;
  onPageInputChange: (val: string) => void;
  onPageJumpSubmit: (e: React.FormEvent) => void;
  onExecuteSearch: () => void;
  onReturnToOriginalPosition: () => void;
  onSetShowTranslatedPdf: React.Dispatch<React.SetStateAction<boolean>>;
  onSetShowTranslateMenu: React.Dispatch<React.SetStateAction<boolean>>;
}

export function TopBar({
  currentPaper,
  papersList,
  providerSettings,
  llmAccess,
  llmUnlocked,
  authStatus,
  breakpoint,
  leftCollapsed,
  rightCollapsed,
  showPapersMenu,
  showSettingsModal,
  showTranslatedPdf,
  showTranslateMenu,
  collapsedBadgeText,
  assistantUnseen,
  pageInput,
  pageInputRef,
  searchInputRef,
  readerRef,
  onToggleLeftCollapsed,
  onToggleRightCollapsed,
  onSetRightCollapsed,
  onSetShowPapersMenu,
  onOpenPaper,
  onOpenImport,
  onOpenSettings,
  onOpenUnlock,
  onRelockLlm,
  onPageInputChange,
  onPageJumpSubmit,
  onExecuteSearch,
  onReturnToOriginalPosition,
  onSetShowTranslatedPdf,
  onSetShowTranslateMenu,
}: TopBarProps): React.ReactElement {
  const {
    scale,
    scaleMode,
    doubleClickUnit,
    selection,
    returnPosition,
    searchQuery,
    inlineNavError,
    setInlineNavError,
    setDoubleClickUnit,
    setSelection,
    setSearchQuery,
    clearReturnPosition,
  } = useAppStore();

  const zoomSelectValue = scaleMode === "fit" ? "fit" : String(Math.round(scale * 100));

  const renderModelBadge = () => {
    if (!providerSettings || breakpoint !== "wide") return null;

    if (llmAccess === "disabled") {
      return (
        <span
          data-testid="pb-topbar-model-badge"
          style={{
            fontSize: "0.74rem",
            padding: "3px 8px",
            borderRadius: "999px",
            border: "1px solid var(--pb-border-subtle)",
            background: "var(--pb-warn-bg)",
            color: "var(--pb-warn)",
            fontWeight: 600,
            whiteSpace: "nowrap",
            maxWidth: "108px",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {!providerSettings.configured ? "未配置模型" : "模型已禁用"}
        </span>
      );
    }

    if (llmAccess === "password") {
      const badgeLabel = llmUnlocked
        ? `🔓 ${providerSettings.model ?? providerSettings.name}`
        : authStatus === "expired"
          ? "🔒 已过期"
          : "🔒 未解锁";
      return (
        <button
          type="button"
          data-testid="pb-topbar-lock-btn"
          title={
            llmUnlocked
              ? `${providerSettings.model ?? providerSettings.name} · 已解锁（点击重新锁定）`
              : "模型受密码保护（点击输入密码解锁）"
          }
          onClick={llmUnlocked ? onRelockLlm : onOpenUnlock}
          style={{
            minHeight: "28px",
            padding: "3px 8px",
            borderRadius: "999px",
            border: "1px solid var(--pb-border-subtle)",
            background: llmUnlocked ? "var(--pb-success-bg)" : "var(--pb-warn-bg)",
            color: llmUnlocked ? "var(--pb-success)" : "var(--pb-warn)",
            fontSize: "0.74rem",
            fontWeight: 600,
            whiteSpace: "nowrap",
            maxWidth: "96px",
            overflow: "hidden",
            textOverflow: "ellipsis",
            cursor: "pointer",
          }}
        >
          <span data-testid="pb-topbar-model-badge">{badgeLabel}</span>
        </button>
      );
    }

    return (
      <span
        data-testid="pb-topbar-model-badge"
        style={{
          fontSize: "0.74rem",
          padding: "3px 8px",
          borderRadius: "999px",
          border: "1px solid var(--pb-border-subtle)",
          background: providerSettings.configured
            ? providerSettings.is_cloud
              ? "var(--pb-success-bg)"
              : "var(--pb-surface-subtle)"
            : "var(--pb-warn-bg)",
          color: providerSettings.configured
            ? providerSettings.is_cloud
              ? "var(--pb-success)"
              : "var(--pb-text-muted)"
            : "var(--pb-warn)",
          fontWeight: 600,
          whiteSpace: "nowrap",
          maxWidth: "96px",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {!providerSettings.configured
          ? "未配置模型"
          : providerSettings.is_cloud
            ? `● ${providerSettings.model ?? providerSettings.name}`
            : "演示模式"}
      </span>
    );
  };

  return (
    <header
      style={{
        minHeight: "var(--pb-topbar-h)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: "5px 6px",
        padding: "5px 10px",
        borderBottom: "1px solid var(--pb-border-light)",
        background: "var(--pb-surface)",
        flexShrink: 0,
        zIndex: 80,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0, flexWrap: "wrap" }}>
        {currentPaper && (
          <button
            type="button"
            data-testid="pb-toggle-left-btn"
            aria-expanded={!leftCollapsed}
            aria-label={leftCollapsed ? "展开目录栏" : "折叠目录栏"}
            onClick={onToggleLeftCollapsed}
            style={{
              minHeight: "30px",
              minWidth: "30px",
              padding: "4px 8px",
              borderRadius: "6px",
              border: !leftCollapsed
                ? "1px solid var(--pb-accent)"
                : "1px solid var(--pb-border-light)",
              background: !leftCollapsed ? "var(--pb-ai-bg)" : "var(--pb-surface)",
              color: !leftCollapsed ? "var(--pb-accent)" : "var(--pb-text)",
              fontWeight: !leftCollapsed ? 600 : 500,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            ☰ 目录
          </button>
        )}

        <strong style={{ fontSize: "0.98rem" }}>PaperBridge</strong>

        {currentPaper && (
          <div style={{ position: "relative", minWidth: 0 }}>
            <button
              type="button"
              data-testid="pb-current-paper-title"
              aria-expanded={showPapersMenu}
              aria-label={`当前论文：${currentPaper.title}，点击切换论文列表`}
              onClick={() => onSetShowPapersMenu((v) => !v)}
              style={{
                maxWidth: breakpoint === "narrow" ? "120px" : "136px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                minHeight: "30px",
                padding: "4px 8px",
                borderRadius: "5px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface-subtle)",
                color: "var(--pb-text)",
                cursor: "pointer",
                fontWeight: 500,
              }}
            >
              {currentPaper.title} ▾
            </button>
            {showPapersMenu && (
              <div
                role="menu"
                aria-label="已导入论文列表"
                style={{
                  position: "absolute",
                  top: "34px",
                  left: 0,
                  zIndex: 200,
                  minWidth: "260px",
                  background: "var(--pb-surface)",
                  border: "1px solid var(--pb-border)",
                  borderRadius: "8px",
                  boxShadow: "0 6px 18px rgba(0,0,0,0.16)",
                  padding: "6px",
                }}
              >
                {papersList.map((p) => (
                  <div
                    key={p.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "6px",
                      padding: "4px",
                    }}
                  >
                    <button
                      type="button"
                      onClick={async () => {
                        onSetShowPapersMenu(false);
                        await onOpenPaper(p.id);
                      }}
                      style={{
                        flex: 1,
                        textAlign: "left",
                        border: "none",
                        background: p.is_current ? "var(--pb-ai-bg)" : "transparent",
                        color: "var(--pb-text)",
                        padding: "4px 6px",
                        borderRadius: "4px",
                        cursor: "pointer",
                      }}
                    >
                      {p.title}（{p.page_count}p）
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {currentPaper && (
          <button
            type="button"
            data-testid="pb-topbar-import-btn"
            onClick={onOpenImport}
            style={{
              minHeight: "32px",
              padding: "4px 12px",
              borderRadius: "7px",
              border: "1px solid var(--pb-accent)",
              background: "var(--pb-ai-bg)",
              color: "var(--pb-accent)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            导入
          </button>
        )}
      </div>

      {currentPaper && (
        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
          <form onSubmit={onPageJumpSubmit} className="pb-control-group" style={{ padding: "2px 8px 2px 3px", gap: "5px" }}>
            <label htmlFor="pb-page-input" className="pb-sr-only">
              页码跳转
            </label>
            <input
              id="pb-page-input"
              ref={pageInputRef}
              data-testid="pb-page-input"
              type="text"
              inputMode="numeric"
              aria-label="当前页码"
              value={pageInput}
              onChange={(e) => {
                onPageInputChange(e.target.value);
                if (inlineNavError) setInlineNavError(null);
              }}
              style={{
                width: "44px",
                minHeight: "28px",
                padding: "2px 4px",
                textAlign: "center",
                borderRadius: "6px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                fontWeight: 600,
              }}
            />
            <span data-testid="pb-page-total" style={{ fontSize: "0.8rem", color: "var(--pb-text-muted)", fontWeight: 500 }}>
              / {currentPaper.page_count} 页
            </span>
          </form>

          <div className="pb-control-group">
            <button
              type="button"
              aria-label="缩小页面"
              data-testid="pb-zoom-out"
              onClick={() => {
                if (!readerRef.current) return;
                const cur = readerRef.current.getEffectiveScale();
                readerRef.current.applyZoom(Math.max(0.5, Number((cur - 0.25).toFixed(2))));
              }}
              style={{
                minHeight: "28px",
                minWidth: "28px",
                borderRadius: "6px",
                border: "none",
                background: "transparent",
                color: "var(--pb-text)",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              −
            </button>
            <label htmlFor="pb-zoom-select" className="pb-sr-only">
              缩放比例
            </label>
            <select
              id="pb-zoom-select"
              data-testid="pb-zoom-select"
              aria-label="缩放比例"
              value={zoomSelectValue}
              onChange={(e) => {
                const val = e.target.value;
                if (val === "fit") readerRef.current?.applyZoom("fit");
                else readerRef.current?.applyZoom(Number(val) / 100);
              }}
              style={{
                minHeight: "28px",
                padding: "2px 6px",
                borderRadius: "6px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                fontSize: "0.8rem",
              }}
            >
              <option value="50">50%</option>
              <option value="75">75%</option>
              <option value="100">100%</option>
              <option value="125">125%</option>
              <option value="150">150%</option>
              <option value="200">200%</option>
              <option value="300">300%</option>
              <option value="fit">适应宽度</option>
              {!["50", "75", "100", "125", "150", "200", "300", "fit"].includes(zoomSelectValue) && (
                <option value={zoomSelectValue}>{zoomSelectValue}%</option>
              )}
            </select>
            <button
              type="button"
              aria-label="放大页面"
              data-testid="pb-zoom-in"
              onClick={() => {
                if (!readerRef.current) return;
                const cur = readerRef.current.getEffectiveScale();
                readerRef.current.applyZoom(Math.min(3.0, Number((cur + 0.25).toFixed(2))));
              }}
              style={{
                minHeight: "28px",
                minWidth: "28px",
                borderRadius: "6px",
                border: "none",
                background: "transparent",
                color: "var(--pb-text)",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              +
            </button>
          </div>

          <div
            role="group"
            aria-label="双击选区粒度"
            data-testid="pb-topbar-selection-unit"
            className="pb-control-group"
            style={{ padding: "2px 4px", gap: "2px" }}
          >
            <span
              style={{
                fontSize: "0.74rem",
                color: "var(--pb-text-muted)",
                padding: "0 4px",
                whiteSpace: "nowrap",
              }}
            >
              选区
            </span>
            {(
              [
                { key: "word", label: "词" },
                { key: "sentence", label: "句" },
                { key: "paragraph", label: "段" },
              ] as { key: SelectionUnit; label: string }[]
            ).map((u) => {
              const active = (selection?.unit ?? doubleClickUnit) === u.key;
              return (
                <button
                  key={u.key}
                  type="button"
                  data-testid={`pb-unit-${u.key}`}
                  aria-pressed={active}
                  title={`双击默认选中${u.label}；选中后点击可切换为${u.label}`}
                  onClick={() => {
                    setDoubleClickUnit(u.key);
                    if (!currentPaper || !selection?.unitCandidates) return;
                    const nextText = selection.unitCandidates[u.key];
                    if (!nextText) return;
                    const pageNum = selection.page;
                    const rect = selection.rect;
                    const candidates = selection.unitCandidates;
                    const tl = document.querySelector<HTMLElement>(
                      `[data-testid="pb-pdf-page-${pageNum}"] .textLayer`
                    );
                    if (tl) {
                      snapDomSelectionToQuote(
                        tl,
                        nextText,
                        rect
                          ? {
                              clientPoint: {
                                x: rect.left,
                                y: (rect.top + rect.bottom) / 2,
                              },
                            }
                          : undefined
                      );
                    }
                    setSelection({
                      ...selection,
                      text: nextText,
                      unit: u.key,
                      resolving: true,
                      error: null,
                    });
                    void resolveAnchorApi(currentPaper.id, {
                      page: pageNum,
                      text: nextText,
                      prefix: "",
                      suffix: "",
                    })
                      .then((anchor) => {
                        setSelection({
                          text: nextText,
                          page: anchor.page,
                          rect,
                          resolving: false,
                          anchor,
                          error: null,
                          unit: u.key,
                          unitCandidates: candidates,
                        });
                      })
                      .catch(() => {
                        setSelection({
                          text: nextText,
                          page: pageNum,
                          rect,
                          resolving: false,
                          anchor: null,
                          error: "无法定位所选文本，请重新选择",
                          unit: u.key,
                          unitCandidates: candidates,
                        });
                      });
                  }}
                  style={{
                    minHeight: "26px",
                    minWidth: "28px",
                    padding: "1px 7px",
                    borderRadius: "6px",
                    border: active ? "1px solid var(--pb-accent)" : "1px solid transparent",
                    background: active ? "var(--pb-surface)" : "transparent",
                    color: active ? "var(--pb-accent)" : "var(--pb-text)",
                    fontWeight: active ? 600 : 400,
                    fontSize: "0.78rem",
                    boxShadow: active ? "var(--pb-shadow-sm)" : "none",
                    cursor: "pointer",
                  }}
                >
                  {u.label}
                </button>
              );
            })}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              onExecuteSearch();
            }}
            className="pb-control-group"
            style={{ gap: "4px", padding: "2px 3px" }}
          >
            <label htmlFor="pb-search-input" className="pb-sr-only">
              搜索论文全文
            </label>
            <input
              id="pb-search-input"
              ref={searchInputRef}
              data-testid="pb-search-input"
              type="search"
              aria-label="搜索论文全文"
              placeholder="搜索全文 (/)"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{
                width: breakpoint === "narrow" ? "96px" : "100px",
                minHeight: "28px",
                padding: "2px 8px",
                borderRadius: "6px",
                border: "1px solid var(--pb-border-light)",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                fontSize: "0.82rem",
              }}
            />
            <button
              type="button"
              data-testid="pb-search-submit"
              onClick={onExecuteSearch}
              style={{
                minHeight: "28px",
                padding: "2px 10px",
                borderRadius: "6px",
                border: "none",
                background: "var(--pb-surface)",
                color: "var(--pb-text)",
                fontWeight: 500,
                fontSize: "0.82rem",
                cursor: "pointer",
                boxShadow: "var(--pb-shadow-sm)",
              }}
            >
              搜索
            </button>
          </form>

          {returnPosition && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: "2px" }}>
              <button
                type="button"
                data-testid="pb-return-pos-btn"
                onClick={onReturnToOriginalPosition}
                style={{
                  minHeight: "30px",
                  padding: "4px 10px",
                  borderRadius: "5px",
                  border: "1px solid var(--pb-accent)",
                  background: "var(--pb-ai-bg)",
                  color: "var(--pb-accent)",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                ↩ 返回原位置
              </button>
              <button
                type="button"
                aria-label="关闭返回原位置提示"
                onClick={clearReturnPosition}
                style={{
                  minHeight: "30px",
                  minWidth: "28px",
                  borderRadius: "5px",
                  border: "1px solid transparent",
                  background: "transparent",
                  color: "var(--pb-text-muted)",
                  cursor: "pointer",
                }}
              >
                ×
              </button>
            </div>
          )}
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
        {renderModelBadge()}
        <button
          type="button"
          data-testid="pb-settings-btn"
          aria-expanded={showSettingsModal}
          onClick={onOpenSettings}
          style={{
            minHeight: "30px",
            padding: "4px 10px",
            borderRadius: "6px",
            border: showSettingsModal
              ? "1px solid var(--pb-accent)"
              : "1px solid var(--pb-border-light)",
            background: showSettingsModal ? "var(--pb-ai-bg)" : "var(--pb-surface)",
            color: showSettingsModal ? "var(--pb-accent)" : "var(--pb-text)",
            fontWeight: showSettingsModal ? 600 : 500,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          设置
        </button>

        {currentPaper && (
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              borderRadius: "6px",
              border: showTranslatedPdf
                ? "1px solid var(--pb-accent)"
                : "1px solid var(--pb-border-light)",
              background: showTranslatedPdf ? "var(--pb-ai-bg)" : "var(--pb-surface)",
              overflow: "hidden",
            }}
          >
            <button
              type="button"
              data-testid="pb-toggle-translated-pdf-btn"
              aria-expanded={showTranslatedPdf}
              aria-label={showTranslatedPdf ? "关闭对照译文 PDF" : "打开对照译文 PDF"}
              onClick={() => {
                onSetShowTranslatedPdf((prev) => {
                  const next = !prev;
                  if (next && breakpoint !== "narrow") {
                    onSetRightCollapsed(true);
                  }
                  if (!next) {
                    onSetShowTranslateMenu(false);
                  }
                  return next;
                });
              }}
              style={{
                minHeight: "28px",
                padding: "3px 8px",
                border: "none",
                background: "transparent",
                color: showTranslatedPdf ? "var(--pb-accent)" : "var(--pb-text)",
                fontWeight: showTranslatedPdf ? 600 : 500,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              译文 PDF
            </button>
            <button
              type="button"
              data-testid="pb-translated-pdf-menu-btn"
              aria-expanded={showTranslatedPdf && showTranslateMenu}
              aria-label="译文 PDF 操作下拉菜单"
              title="翻译章节、翻译全文、下载 PDF、术语表"
              onClick={() => {
                if (!showTranslatedPdf) {
                  onSetShowTranslatedPdf(true);
                  if (breakpoint !== "narrow") {
                    onSetRightCollapsed(true);
                  }
                  onSetShowTranslateMenu(true);
                } else {
                  onSetShowTranslateMenu((v) => !v);
                }
              }}
              style={{
                minHeight: "28px",
                minWidth: "24px",
                padding: "3px 6px",
                border: "none",
                borderLeft: showTranslatedPdf
                  ? "1px solid var(--pb-accent)"
                  : "1px solid var(--pb-border-light)",
                background:
                  showTranslatedPdf && showTranslateMenu ? "var(--pb-accent)" : "transparent",
                color:
                  showTranslatedPdf && showTranslateMenu
                    ? "var(--pb-accent-contrast)"
                    : showTranslatedPdf
                      ? "var(--pb-accent)"
                      : "var(--pb-text-muted)",
                cursor: "pointer",
                fontSize: "0.74rem",
              }}
            >
              ▾
            </button>
          </div>
        )}

        {currentPaper && (
          <button
            type="button"
            data-testid="pb-toggle-right-btn"
            aria-expanded={!rightCollapsed}
            aria-label={
              rightCollapsed
                ? collapsedBadgeText
                  ? `展开 AI 助手（${collapsedBadgeText}）`
                  : "展开 AI 助手"
                : "折叠 AI 助手"
            }
            onClick={onToggleRightCollapsed}
            style={{
              minHeight: "30px",
              padding: "4px 10px",
              borderRadius: "6px",
              border: !rightCollapsed
                ? "1px solid var(--pb-accent)"
                : "1px solid var(--pb-border-light)",
              background: !rightCollapsed ? "var(--pb-ai-bg)" : "var(--pb-surface)",
              color: !rightCollapsed ? "var(--pb-accent)" : "var(--pb-text)",
              fontWeight: !rightCollapsed ? 600 : 500,
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              whiteSpace: "nowrap",
            }}
          >
            <span>AI 助手</span>
            {rightCollapsed && collapsedBadgeText && (
              <span
                data-testid="pb-assistant-badge"
                style={{
                  fontSize: "0.72rem",
                  padding: "1px 6px",
                  borderRadius: "10px",
                  background:
                    assistantUnseen === "failed" ? "var(--pb-danger)" : "var(--pb-accent)",
                  color: "#ffffff",
                  fontWeight: 600,
                }}
              >
                {collapsedBadgeText}
              </span>
            )}
          </button>
        )}
      </div>
    </header>
  );
}
