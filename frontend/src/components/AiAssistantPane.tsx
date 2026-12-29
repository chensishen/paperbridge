import React from "react";
import {
  AnswerItem,
  ChapterItem,
  EvidenceItem,
  LlmAccessMode,
  ProviderSettings,
  ScopesResponse,
} from "../api/client";
import { LlmAuthStatus } from "../api/llmAuth";
import { BreakpointMode, LeftTab } from "../store/appStore";
import { AnswerPanel } from "./AnswerPanel";
import { JobStatus, TrackedJob } from "./JobStatus";
import { AnswerLanguage, ExplainLevel, ScopeSelector, ScopeType } from "./ScopeSelector";

interface AiAssistantPaneProps {
  breakpoint: BreakpointMode;
  rightCollapsed: boolean;
  paperFileMissing: boolean;
  providerSettings: ProviderSettings | null;
  llmAccess: LlmAccessMode;
  llmDisabled: boolean;
  llmUnlocked: boolean;
  llmLocked: boolean;
  authStatus: LlmAuthStatus;
  authNotice: string | null;
  trackedJobs: TrackedJob[];
  answers: AnswerItem[];
  scopes: ScopesResponse | null;
  selectedScope: ScopeType;
  explainLevel: ExplainLevel;
  answerLanguage: AnswerLanguage;
  askDraft: string;
  activeChapter: ChapterItem | null;
  selectedTocChapterId: string | null;
  askInputRef: React.RefObject<HTMLTextAreaElement>;
  onAskDraftChange: (val: string) => void;
  onSubmitAsk: (e?: React.FormEvent) => Promise<void>;
  onCancelJob: (jobId: string) => Promise<void>;
  onRetryJob: (tracked: TrackedJob) => Promise<void>;
  onEditAndRetryJob: (tracked: TrackedJob) => void;
  onDismissJob: (jobId: string) => void;
  onJumpToEvidence: (ev: EvidenceItem, triggerEl: HTMLElement) => void;
  onSaveAnswerAsNote: (ans: AnswerItem) => void;
  onChangeScope: (nextScope: ScopeType) => void;
  onChangeExplainLevel: (lvl: ExplainLevel) => void;
  onChangeAnswerLanguage: (lang: AnswerLanguage) => void;
  onOpenUnlock: () => void;
  onRelockLlm: () => void;
  onSetLeftTab: (tab: LeftTab) => void;
  onSetPinnedSelectionNull: () => void;
  onSetTocFramedChapterId: (id: string | null) => void;
}

export function AiAssistantPane({
  breakpoint,
  rightCollapsed,
  paperFileMissing,
  providerSettings,
  llmAccess,
  llmDisabled,
  llmUnlocked,
  llmLocked,
  authStatus,
  authNotice,
  trackedJobs,
  answers,
  scopes,
  selectedScope,
  explainLevel,
  answerLanguage,
  askDraft,
  activeChapter,
  selectedTocChapterId,
  askInputRef,
  onAskDraftChange,
  onSubmitAsk,
  onCancelJob,
  onRetryJob,
  onEditAndRetryJob,
  onDismissJob,
  onJumpToEvidence,
  onSaveAnswerAsNote,
  onChangeScope,
  onChangeExplainLevel,
  onChangeAnswerLanguage,
  onOpenUnlock,
  onRelockLlm,
  onSetLeftTab,
  onSetPinnedSelectionNull,
  onSetTocFramedChapterId,
}: AiAssistantPaneProps): React.ReactElement {
  const allScopesUnavailable = Boolean(
    scopes && !scopes.selection.available && !scopes.chapter.available && !scopes.paper.available
  );
  const providerNotReady = llmDisabled || Boolean(scopes && !scopes.provider.ready);
  const needsConsentLabel = Boolean(providerSettings?.is_cloud && !providerSettings.consent);

  const askPlaceholder = providerNotReady
    ? providerSettings?.password_store_corrupted
      ? "密码存储文件已损坏，模型已禁用"
      : llmAccess === "disabled" && providerSettings?.configured !== false
        ? "当前已禁用模型访问，见设置"
        : "尚未配置模型，见设置"
    : llmLocked
      ? "输入问题（提交时将提示输入访问密码解锁）…"
      : "输入英文或中文问题，仅依据所选范围回答…";

  return (
    <aside
      aria-label="AI 阅读助手"
      data-testid="pb-right-assistant"
      style={
        breakpoint === "wide"
          ? {
              display: rightCollapsed ? "none" : "flex",
              width: "360px",
              flexShrink: 0,
              height: "100%",
              flexDirection: "column",
              background: "var(--pb-surface)",
              borderRadius: "var(--pb-pane-radius)",
              boxShadow: "var(--pb-shadow-pane)",
              overflow: "hidden",
            }
          : {
              display: rightCollapsed ? "none" : "flex",
              position: "absolute",
              top: 0,
              bottom: 0,
              right: 0,
              width: breakpoint === "medium" ? "360px" : "min(360px, 94vw)",
              zIndex: 60,
              flexDirection: "column",
              background: "var(--pb-surface)",
              borderRadius: "var(--pb-pane-radius)",
              boxShadow: "var(--pb-shadow-md)",
              overflow: "hidden",
            }
      }
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          minHeight: "42px",
          padding: "4px 14px 0",
          flexShrink: 0,
          gap: "8px",
        }}
      >
        <span style={{ fontSize: "0.86rem", fontWeight: 600, color: "var(--pb-text)" }}>
          AI 助手
        </span>

        {llmAccess === "password" && !llmDisabled && (
          <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <span
              data-testid="pb-assistant-lock-status"
              style={{
                fontSize: "0.74rem",
                color: llmUnlocked ? "var(--pb-success)" : "var(--pb-warn)",
                fontWeight: 600,
              }}
            >
              {llmUnlocked ? "已解锁" : authStatus === "expired" ? "已过期" : "已锁定"}
            </span>
            <button
              type="button"
              data-testid={llmUnlocked ? "pb-assistant-relock-btn" : "pb-assistant-unlock-btn"}
              onClick={llmUnlocked ? onRelockLlm : onOpenUnlock}
              style={{
                minHeight: "26px",
                padding: "2px 10px",
                borderRadius: "999px",
                border: "none",
                background: "var(--pb-surface-subtle)",
                color: "var(--pb-text)",
                fontSize: "0.74rem",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              {llmUnlocked ? "重新锁定" : "解锁"}
            </button>
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "10px 12px", minHeight: 0 }}>
        {llmAccess === "disabled" && (
          <div
            role="status"
            data-testid="pb-llm-disabled-banner"
            style={{
              marginBottom: "10px",
              padding: "10px 12px",
              borderRadius: "12px",
              background: "var(--pb-warn-bg)",
              color: "var(--pb-warn)",
              border: "1px solid color-mix(in srgb, var(--pb-warn) 28%, transparent)",
              fontSize: "0.8rem",
              lineHeight: 1.5,
            }}
          >
            {providerSettings?.password_store_corrupted
              ? "访问密码存储文件（llm_password.json）已损坏或不可读，当前服务端已禁用模型功能且不会回退至初始密码；请管理员停机删除数据目录下的 llm_password.json 并重启服务恢复。本地阅读、搜索、笔记、导出与默认机器翻译仍可正常使用。"
              : "当前服务端已禁用模型功能（未配置访问密码 PB_LLM_PASSWORD 或模型未就绪）。本地阅读、搜索、笔记、导出与默认机器翻译仍可正常使用。"}
          </div>
        )}

        {llmLocked && (
          <div
            role="status"
            data-testid="pb-llm-locked-banner"
            style={{
              marginBottom: "10px",
              padding: "10px 12px",
              borderRadius: "12px",
              background: authStatus === "expired" ? "var(--pb-danger-bg)" : "var(--pb-warn-bg)",
              color: authStatus === "expired" ? "var(--pb-danger)" : "var(--pb-warn)",
              border: `1px solid color-mix(in srgb, ${authStatus === "expired" ? "var(--pb-danger)" : "var(--pb-warn)"} ${authStatus === "expired" ? "28%" : "20%"}, transparent)`,
              fontSize: "0.8rem",
              lineHeight: 1.5,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              flexWrap: "wrap",
            }}
          >
            <span style={{ flex: 1, minWidth: "160px" }}>
              {authNotice || (
                <>
                  解锁后可用 AI 问答、解释与翻译，
                  <br />
                  本地阅读与笔记不受影响。
                </>
              )}
            </span>
            <button
              type="button"
              data-testid="pb-assistant-open-unlock-btn"
              onClick={onOpenUnlock}
              style={{
                minHeight: "28px",
                padding: "4px 12px",
                borderRadius: "999px",
                border: "none",
                background: "var(--pb-accent)",
                color: "var(--pb-accent-contrast)",
                fontWeight: 600,
                fontSize: "0.76rem",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              输入密码解锁
            </button>
          </div>
        )}

        <JobStatus
          trackedJobs={trackedJobs}
          onCancel={(jid) => void onCancelJob(jid)}
          onRetry={(tracked) => void onRetryJob(tracked)}
          onEditAndRetry={onEditAndRetryJob}
          onDismiss={onDismissJob}
        />

        <AnswerPanel
          answers={answers}
          paperFileMissing={paperFileMissing}
          onJumpToEvidence={onJumpToEvidence}
          onSaveAnswerAsNote={onSaveAnswerAsNote}
          onPickStarterQuestion={(q) => {
            onAskDraftChange(q);
            askInputRef.current?.focus();
          }}
        />
      </div>

      {/* Bottom Ask Input Form (ScopeSelector placed directly before 入门/学术 controls) */}
      <form
        onSubmit={(e) => {
          if (llmLocked && !askDraft.trim() && !providerNotReady && !allScopesUnavailable) {
            e.preventDefault();
            onOpenUnlock();
            return;
          }
          void onSubmitAsk(e);
        }}
        style={{
          padding: "8px 12px 12px",
          background: "var(--pb-surface)",
          flexShrink: 0,
        }}
      >
        <label htmlFor="pb-ask-input" style={{ display: "block", fontSize: "0.8rem", marginBottom: "4px" }}>
          围绕原文提问（Alt+Q）
        </label>
        <textarea
          id="pb-ask-input"
          ref={askInputRef}
          data-testid="pb-ask-input"
          rows={2}
          disabled={providerNotReady}
          placeholder={askPlaceholder}
          value={askDraft}
          onChange={(e) => onAskDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void onSubmitAsk();
            }
          }}
          style={{
            width: "100%",
            padding: "9px 14px",
            borderRadius: "16px",
            border: "none",
            background: "var(--pb-surface-subtle)",
            color: "var(--pb-text)",
            resize: "vertical",
          }}
        />
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "7px",
            marginTop: "6px",
          }}
        >
          <div
            data-testid="pb-ask-controls-row"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              flexWrap: "nowrap",
              overflowX: "auto",
              scrollbarWidth: "none",
            }}
          >
            <ScopeSelector
              selectedScope={selectedScope}
              scopes={scopes}
              onChangeScope={(nextScope) => {
                onChangeScope(nextScope);
                if (nextScope === "chapter") {
                  onSetPinnedSelectionNull();
                  if (breakpoint !== "narrow") {
                    onSetLeftTab("toc");
                  }
                  const targetChId = selectedTocChapterId ?? activeChapter?.id ?? null;
                  onSetTocFramedChapterId(targetChId);
                } else {
                  onSetTocFramedChapterId(null);
                  if (nextScope !== "selection") {
                    onSetPinnedSelectionNull();
                  }
                }
              }}
            />
            <div
              role="group"
              aria-label="解释级别"
              style={{
                display: "inline-flex",
                alignItems: "center",
                flexShrink: 0,
                padding: "2px",
                borderRadius: "999px",
                background: "var(--pb-surface-subtle)",
                border: "none",
                gap: "1px",
              }}
            >
              {(["intro", "academic"] as ExplainLevel[]).map((lvl) => {
                const active = explainLevel === lvl;
                return (
                  <button
                    key={lvl}
                    type="button"
                    data-testid={`pb-level-${lvl}`}
                    aria-pressed={active}
                    onClick={() => onChangeExplainLevel(lvl)}
                    style={{
                      minHeight: "26px",
                      padding: "2px 7px",
                      borderRadius: "999px",
                      border: "none",
                      background: active ? "var(--pb-surface)" : "transparent",
                      color: active ? "var(--pb-accent)" : "var(--pb-text)",
                      boxShadow: active ? "var(--pb-shadow-sm)" : "none",
                      fontWeight: active ? 600 : 400,
                      fontSize: "0.72rem",
                      whiteSpace: "nowrap",
                      cursor: "pointer",
                    }}
                  >
                    {lvl === "intro" ? "入门" : "学术"}
                  </button>
                );
              })}
            </div>

            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                flexShrink: 0,
                padding: "2px",
                borderRadius: "999px",
                background: "var(--pb-surface-subtle)",
              }}
            >
              <select
                id="pb-answer-lang"
                aria-label="回答语言"
                data-testid="pb-answer-lang-select"
                value={answerLanguage}
                onChange={(e) => onChangeAnswerLanguage(e.target.value as AnswerLanguage)}
                style={{
                  appearance: "none",
                  WebkitAppearance: "none",
                  minHeight: "26px",
                  padding: "2px 21px 2px 9px",
                  borderRadius: "999px",
                  border: "none",
                  backgroundColor: "var(--pb-surface)",
                  backgroundImage:
                    "linear-gradient(45deg, transparent 50%, var(--pb-accent) 50%), linear-gradient(135deg, var(--pb-accent) 50%, transparent 50%)",
                  backgroundPosition: "calc(100% - 11px) 50%, calc(100% - 7px) 50%",
                  backgroundSize: "4px 4px, 4px 4px",
                  backgroundRepeat: "no-repeat",
                  color: "var(--pb-accent)",
                  boxShadow: "var(--pb-shadow-sm)",
                  fontWeight: 600,
                  fontSize: "0.72rem",
                  cursor: "pointer",
                }}
              >
                <option value="zh">中文</option>
                <option value="en">EN</option>
              </select>
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="submit"
              data-testid="pb-ask-submit-btn"
              disabled={providerNotReady || allScopesUnavailable || (!llmLocked && !askDraft.trim())}
              style={{
                minHeight: "32px",
                padding: "4px 16px",
                borderRadius: "999px",
                border: "none",
                background:
                  providerNotReady || allScopesUnavailable || (!llmLocked && !askDraft.trim())
                    ? "var(--pb-surface-subtle)"
                    : "var(--pb-accent)",
                color:
                  providerNotReady || allScopesUnavailable || (!llmLocked && !askDraft.trim())
                    ? "var(--pb-text-muted)"
                    : "var(--pb-accent-contrast)",
                fontWeight: 600,
                fontSize: "0.8rem",
                cursor:
                  providerNotReady || allScopesUnavailable || (!llmLocked && !askDraft.trim())
                    ? "not-allowed"
                    : "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {llmLocked ? "解锁并提交" : needsConsentLabel ? "提交（需要授权）" : "提交提问"}
            </button>
          </div>
        </div>
      </form>
    </aside>
  );
}
