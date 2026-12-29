import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AnchorObject,
  createNoteApi,
  deleteNoteApi,
  grantConsentApi,
  listNotesApi,
  patchNoteApi,
} from "./api/client";
import { ProviderSettingsWithAdmin } from "./api/admin";
import { lockLlmAccess } from "./api/llmAuth";
import { AdminPage } from "./components/AdminPage";
import { AiAssistantPane } from "./components/AiAssistantPane";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ConsentDialog } from "./components/ConsentDialog";
import { ExportPreview } from "./components/ExportPreview";
import { ImportDialog } from "./components/ImportDialog";
import { MarkPopover } from "./components/MarkPopover";
import { MtConsentDialog } from "./components/MtConsentDialog";
import { clearNoteDraft, NotesController, NotesPanel } from "./components/NotesPanel";
import { PasswordManagePage } from "./components/PasswordManagePage";
import { Reader, ReaderHandle } from "./components/Reader";
import { SelectionToolbar } from "./components/SelectionToolbar";
import { SettingsPanel } from "./components/SettingsPanel";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { TranslatedPdfPane, TranslatedPdfPaneHandle } from "./components/TranslatedPdfPane";
import { UnlockDialog } from "./components/UnlockDialog";
import { useAiAssistant } from "./hooks/useAiAssistant";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useLlmAccess } from "./hooks/useLlmAccess";
import { usePaperWorkspace } from "./hooks/usePaperWorkspace";
import { useReaderNavigation } from "./hooks/useReaderNavigation";
import { computeBreakpoint, LeftTab, useAppStore } from "./store/appStore";

function normalizeRouteHash(hash: string): string {
  return hash.replace(/\/+$/, "");
}

function isPasswordManagementHash(hash: string): boolean {
  return normalizeRouteHash(hash) === "#/password";
}

function isAdminHash(hash: string): boolean {
  return normalizeRouteHash(hash) === "#/admin";
}

export function App(): React.ReactElement {
  const readerRef = useRef<ReaderHandle | null>(null);
  const translatedPdfRef = useRef<TranslatedPdfPaneHandle | null>(null);
  const pageInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const askInputRef = useRef<HTMLTextAreaElement | null>(null);
  const notesControllerRef = useRef<NotesController | null>(null);

  const [showTranslatedPdf, setShowTranslatedPdf] = useState(false);
  const [showTranslateMenu, setShowTranslateMenu] = useState(false);
  const [readerEffectiveScale, setReaderEffectiveScale] = useState(1.0);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showExportPreview, setShowExportPreview] = useState(false);
  const [showPapersMenu, setShowPapersMenu] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(() =>
    typeof window !== "undefined" ? isAdminHash(window.location.hash) : false
  );
  const [isPasswordRoute, setIsPasswordRoute] = useState<boolean>(() =>
    typeof window !== "undefined" ? isPasswordManagementHash(window.location.hash) : false
  );
  const [hasVisitedReader, setHasVisitedReader] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? !isPasswordManagementHash(window.location.hash) && !isAdminHash(window.location.hash)
      : true
  );
  const [activeAnchorForAsk, setActiveAnchorForAsk] = useState<AnchorObject | null>(null);
  const [pendingGuardedAction, setPendingGuardedAction] = useState<(() => void) | null>(null);
  const [activeMarkPopover, setActiveMarkPopover] = useState<{
    noteId: string;
    rect: { top: number; left: number; bottom: number };
  } | null>(null);

  const {
    breakpoint,
    leftCollapsed,
    rightCollapsed,
    singleKeyEnabled,
    backendOffline,
    liveAnnouncement,
    inlineNavError,
    currentPage,
    selection,
    setBreakpoint,
    toggleLeftCollapsed,
    toggleRightCollapsed,
    setLeftCollapsed,
    setRightCollapsed,
    setLeftTab,
    setSingleKeyEnabled,
    setBackendOffline,
    announce,
    setInlineNavError,
    setActiveHighlight,
    setSelection,
    setPinnedSelection,
  } = useAppStore();

  const runWithDraftGuard = useCallback((action: () => void) => {
    if (notesControllerRef.current?.hasUnsavedDraft()) {
      setPendingGuardedAction(() => action);
    } else {
      action();
    }
  }, []);

  useEffect(() => {
    const syncRoute = () => {
      const nextIsAdmin = isAdminHash(window.location.hash);
      const nextIsPassword = !nextIsAdmin && isPasswordManagementHash(window.location.hash);
      setIsAdminRoute(nextIsAdmin);
      setIsPasswordRoute(nextIsPassword);
      if (nextIsAdmin || nextIsPassword) {
        setShowSettingsModal(false);
        setShowPapersMenu(false);
        setShowTranslateMenu(false);
        setActiveMarkPopover(null);
      } else {
        setHasVisitedReader(true);
      }
    };
    syncRoute();
    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("popstate", syncRoute);
    return () => {
      window.removeEventListener("hashchange", syncRoute);
      window.removeEventListener("popstate", syncRoute);
    };
  }, []);

  useEffect(() => {
    let prev = computeBreakpoint(window.innerWidth);
    setBreakpoint(prev);
    const onResize = () => {
      const next = computeBreakpoint(window.innerWidth);
      if (next !== prev) {
        setBreakpoint(next, prev);
        prev = next;
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [setBreakpoint]);

  const onPaperSwitchedRef = useRef<() => void>(() => undefined);
  const onNoPaperRef = useRef<() => void>(() => undefined);
  const handleReparseResetSelection = useCallback(() => {
    setSelection(null);
    setPinnedSelection(null);
    setActiveHighlight(null);
  }, [setSelection, setPinnedSelection, setActiveHighlight]);
  const handleCloseImportModal = useCallback(() => setShowImportModal(false), []);

  const workspace = usePaperWorkspace({
    runWithDraftGuard,
    onPaperSwitched: useCallback(() => onPaperSwitchedRef.current(), []),
    onNoPaper: useCallback(() => onNoPaperRef.current(), []),
    onReparseResetSelection: handleReparseResetSelection,
    onCloseImportModal: handleCloseImportModal,
  });

  const llmAccessState = useLlmAccess({
    providerSettings: workspace.providerSettings,
    onRefreshProvider: workspace.refreshProviderSettings,
    onAnnounce: announce,
  });

  const nav = useReaderNavigation({
    readerRef,
    pageInputRef,
    currentPaper: workspace.currentPaper,
    chapters: workspace.chapters,
    paragraphs: workspace.paragraphs,
    activeAnchorForAsk,
    runWithDraftGuard,
  });

  const ai = useAiAssistant({
    currentPaper: workspace.currentPaper,
    paragraphs: workspace.paragraphs,
    providerSettings: workspace.providerSettings,
    qaChapter: nav.qaChapter,
    effectiveAnchor: nav.effectiveAnchor,
    setActiveAnchorForAsk,
    askInputRef,
    notesControllerRef,
    llmAccessState,
    onRefreshProvider: workspace.refreshProviderSettings,
    onAnswersUpdated: workspace.setAnswers,
    onNotesUpdated: workspace.setNotes,
  });

  onPaperSwitchedRef.current = () => {
    ai.resetAssistantForPaper();
    nav.resetTocSelection();
  };
  onNoPaperRef.current = () => {
    ai.resetAssistantForPaper();
    nav.resetTocSelection();
    setShowTranslatedPdf(false);
    setShowTranslateMenu(false);
  };

  useGlobalShortcuts({
    enabled: !isAdminRoute && !isPasswordRoute,
    readerRef,
    pageInputRef,
    searchInputRef,
    askInputRef,
    runWithDraftGuard,
    onReturnToOriginalPosition: nav.handleReturnToOriginalPosition,
  });

  const handleSyncTranslatedScroll = useCallback((top: number) => {
    translatedPdfRef.current?.syncScrollTop(top);
  }, []);
  const handleSyncReaderScroll = useCallback((top: number) => {
    readerRef.current?.syncScrollTop(top);
  }, []);
  const getReaderScrollTop = useCallback(() => readerRef.current?.getScrollTop() ?? 0, []);

  const runningCount = ai.trackedJobs.filter(
    (t) => t.job.status === "queued" || t.job.status === "running"
  ).length;
  const collapsedBadgeText =
    runningCount > 0
      ? `${runningCount} 进行中`
      : ai.assistantUnseen === "failed"
        ? "失败"
        : ai.assistantUnseen === "new"
          ? "新回答"
          : null;

  const providerSettingsWithAdmin = workspace.providerSettings as ProviderSettingsWithAdmin | null;
  const adminEnabled = Boolean(providerSettingsWithAdmin?.admin_enabled);
  const isSpecialRoute = isAdminRoute || isPasswordRoute;

  return (
    <>
      <div aria-live="polite" data-testid="pb-live-region" className="pb-sr-only">
        {liveAnnouncement}
      </div>

      {(isAdminRoute || (isPasswordRoute && adminEnabled)) && (
        <AdminPage
          mode={isAdminRoute ? "admin" : "password-redirect"}
          providerSettings={providerSettingsWithAdmin}
          onRefreshProvider={workspace.reloadProviderSettings}
          onTokensRevokedAll={() => {
            announce("已撤销除当前管理员会话外的全部令牌");
          }}
          onSharedPasswordReset={() => {
            announce("共享模型访问密码已重置，所有已有模型访问令牌已失效");
            void workspace.refreshProviderSettings();
          }}
          onNavigateToAdmin={() => {
            if (window.location.hash !== "#/admin") {
              window.location.hash = "#/admin";
            }
          }}
          onBackToReader={() => {
            if (window.location.hash !== "#/") {
              window.location.hash = "#/";
            }
          }}
        />
      )}

      {isPasswordRoute && !adminEnabled && (
        <PasswordManagePage
          providerSettings={workspace.providerSettings}
          llmAccess={llmAccessState.llmAccess}
          onRefreshProvider={workspace.reloadProviderSettings}
          onPasswordChanged={() => {
            lockLlmAccess("共享模型访问密码已修改，请使用新密码重新解锁。");
            announce("共享模型访问密码已修改，所有已有模型访问令牌已失效");
            void workspace.refreshProviderSettings();
          }}
          onBackToReader={() => {
            if (window.location.hash !== "#/") {
              window.location.hash = "#/";
            }
          }}
        />
      )}

      {hasVisitedReader && (
        <div
          data-testid="pb-reader-shell"
          style={{
            display: isSpecialRoute ? "none" : "flex",
            flexDirection: "column",
            height: "100vh",
            width: "100vw",
            overflow: "hidden",
          }}
        >
          <a href="#pb-reader-scroll" className="pb-skip-link">
            跳到阅读区
          </a>

      {backendOffline && (
        <div
          role="status"
          data-testid="pb-offline-banner"
          style={{
            background: "var(--pb-warn-bg)",
            color: "var(--pb-warn)",
            borderBottom: "1px solid var(--pb-warn)",
            padding: "6px 14px",
            fontSize: "0.84rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexShrink: 0,
          }}
        >
          <span>与本地服务失去连接，正在重试</span>
          <button
            type="button"
            onClick={() => void workspace.retryHealthNow()}
            style={{
              minHeight: "26px",
              padding: "2px 10px",
              borderRadius: "4px",
              border: "1px solid var(--pb-warn)",
              background: "var(--pb-surface)",
              color: "var(--pb-warn)",
              cursor: "pointer",
            }}
          >
            立即重试
          </button>
        </div>
      )}

      <TopBar
        currentPaper={workspace.currentPaper}
        papersList={workspace.papersList}
        providerSettings={workspace.providerSettings}
        llmAccess={llmAccessState.llmAccess}
        llmUnlocked={llmAccessState.llmUnlocked}
        authStatus={llmAccessState.authStatus}
        breakpoint={breakpoint}
        leftCollapsed={leftCollapsed}
        rightCollapsed={rightCollapsed}
        showPapersMenu={showPapersMenu}
        showSettingsModal={showSettingsModal}
        showTranslatedPdf={showTranslatedPdf}
        showTranslateMenu={showTranslateMenu}
        collapsedBadgeText={collapsedBadgeText}
        assistantUnseen={ai.assistantUnseen}
        pageInput={nav.pageInput}
        pageInputRef={pageInputRef}
        searchInputRef={searchInputRef}
        readerRef={readerRef}
        onToggleLeftCollapsed={toggleLeftCollapsed}
        onToggleRightCollapsed={toggleRightCollapsed}
        onSetRightCollapsed={setRightCollapsed}
        onSetShowPapersMenu={setShowPapersMenu}
        onOpenPaper={workspace.handleOpenPaper}
        onOpenImport={() => runWithDraftGuard(() => setShowImportModal(true))}
        onOpenSettings={() => setShowSettingsModal(true)}
        onOpenUnlock={() => llmAccessState.openUnlockDialog()}
        onRelockLlm={llmAccessState.relock}
        onPageInputChange={nav.setPageInput}
        onPageJumpSubmit={nav.handlePageJumpSubmit}
        onExecuteSearch={() => void nav.executeSearch()}
        onReturnToOriginalPosition={nav.handleReturnToOriginalPosition}
        onSetShowTranslatedPdf={setShowTranslatedPdf}
        onSetShowTranslateMenu={setShowTranslateMenu}
      />

      {selection && workspace.currentPaper && (
        <SelectionToolbar
          selection={selection}
          translateEngine={ai.translateEngine}
          llmDisabled={llmAccessState.llmDisabled}
          onChangeTranslateEngine={ai.handleChangeTranslateEngine}
          onAction={(act) => void ai.handleToolbarAction(act)}
          onTranslateInline={ai.handleQuickTranslateSelection}
          onCreateMark={async (annotation, inlineTr) => {
            if (!selection.anchor || !workspace.currentPaper) return;
            const anchor = selection.anchor;
            try {
              const created = await createNoteApi(workspace.currentPaper.id, {
                anchor,
                annotation,
                ...(inlineTr
                  ? {
                      assist_text: inlineTr.text,
                      assist_kind: "translation" as const,
                      assist_meta: {
                        scope_type: "selection",
                        scope_label: `选中文本 · 第 ${anchor.page} 页`,
                        language: "zh",
                        provider: inlineTr.provider,
                        demo: inlineTr.demo,
                      },
                    }
                  : {}),
              });
              const updatedList = await listNotesApi(workspace.currentPaper.id);
              workspace.setNotes(updatedList);
              setSelection(null);
              setPinnedSelection(null);
              window.getSelection()?.removeAllRanges();
              announce("已标记并保存到笔记，点击高亮可查看");
              if (!useAppStore.getState().leftCollapsed && useAppStore.getState().leftTab === "notes") {
                window.setTimeout(() => {
                  notesControllerRef.current?.expandAndFocusNote(created.id);
                }, 40);
              }
            } catch {
              setInlineNavError("创建标记失败，请重试。");
            }
          }}
          onClose={() => setSelection(null)}
        />
      )}

      {inlineNavError && (
        <div
          role="alert"
          data-testid="pb-inline-nav-error"
          style={{
            background: "var(--pb-danger-bg)",
            color: "var(--pb-danger)",
            borderBottom: "1px solid var(--pb-danger)",
            padding: "6px 14px",
            fontSize: "0.84rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexShrink: 0,
          }}
        >
          <span>{inlineNavError}</span>
          <button
            type="button"
            aria-label="关闭错误提示"
            onClick={() => setInlineNavError(null)}
            style={{
              minHeight: "26px",
              minWidth: "26px",
              border: "none",
              background: "transparent",
              color: "var(--pb-danger)",
              cursor: "pointer",
            }}
          >
            ×
          </button>
        </div>
      )}

      {!workspace.currentPaper ? (
        <main id="pb-reader-scroll" tabIndex={-1} className="pb-home-main">
          <div data-testid="pb-home-container" className="pb-home-container">
            <ImportDialog inline onImported={workspace.handleImported} />
          </div>
        </main>
      ) : (
        <div
          data-testid="pb-workspace-body"
          data-breakpoint={breakpoint}
          style={{
            flex: 1,
            display: "flex",
            position: "relative",
            overflow: "hidden",
            minHeight: 0,
            gap: breakpoint === "narrow" ? "0px" : "var(--pb-pane-gap)",
            padding: breakpoint === "narrow" ? "0 6px 8px" : "0 10px 10px",
            background: "var(--pb-bg)",
          }}
        >
          <div
            data-testid="pb-left-column"
            style={
              breakpoint === "narrow"
                ? {
                    display: leftCollapsed ? "none" : "flex",
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    left: 0,
                    width: "min(280px, 92vw)",
                    zIndex: 60,
                    boxShadow: "4px 0 18px rgba(0,0,0,0.22)",
                  }
                : {
                    display: leftCollapsed ? "none" : "flex",
                    width: "260px",
                    flexShrink: 0,
                    height: "100%",
                  }
            }
          >
            <Sidebar
              chapters={workspace.chapters}
              activeChapterId={nav.activeChapter?.id ?? null}
              pageCount={workspace.currentPaper.page_count}
              onSelectChapter={nav.handleSelectChapter}
              onSelectSearchHit={nav.handleSelectSearchHit}
              onRetrySearch={() => void nav.executeSearch()}
              onSwitchTab={(tab: LeftTab) => {
                if (tab === useAppStore.getState().leftTab) {
                  setLeftCollapsed(false);
                  return;
                }
                runWithDraftGuard(() => setLeftTab(tab));
              }}
              notesSlot={
                <NotesPanel
                  notes={workspace.notes}
                  onNotesChanged={workspace.setNotes}
                  onLocateNote={nav.handleLocateNote}
                  onOpenExportPreview={() => setShowExportPreview(true)}
                  onAnnounce={announce}
                  onGuardAction={runWithDraftGuard}
                  controllerRef={notesControllerRef}
                />
              }
            />
          </div>

          <main
            aria-label="主阅读区域"
            data-testid="pb-center-column"
            style={{
              flex: 1,
              minWidth: breakpoint === "wide" ? "480px" : 0,
              minHeight: 0,
              height: "100%",
              display: "flex",
              flexDirection: "row",
              overflow: "hidden",
              borderRadius: "var(--pb-pane-radius)",
              background: "var(--pb-canvas-bg)",
              boxShadow: "var(--pb-shadow-pane)",
            }}
          >
            <Reader
              ref={readerRef}
              paper={workspace.currentPaper}
              initialSession={workspace.initialSession}
              paragraphs={workspace.paragraphs}
              notes={workspace.notes}
              chapterScopeIds={nav.chapterScopeIds}
              onSyncScrollTop={handleSyncTranslatedScroll}
              onEffectiveScaleChange={setReaderEffectiveScale}
              onClickMark={(note, rect) => {
                setSelection(null);
                setActiveMarkPopover({ noteId: note.id, rect });
              }}
              onDismissMark={() => setActiveMarkPopover(null)}
              onOpenImport={() => setShowImportModal(true)}
              onNetworkError={() => setBackendOffline(true)}
              onNetworkRecovered={() => setBackendOffline(false)}
            />

            {showTranslatedPdf && (
              <TranslatedPdfPane
                key={workspace.currentPaper.id}
                ref={translatedPdfRef}
                paper={workspace.currentPaper}
                chapters={workspace.chapters}
                activeChapterId={nav.qaChapter?.id ?? nav.activeChapter?.id ?? null}
                paragraphs={workspace.paragraphs}
                currentPage={currentPage}
                scale={readerEffectiveScale}
                providerSettings={workspace.providerSettings}
                llmDisabled={llmAccessState.llmDisabled}
                llmLocked={llmAccessState.llmLocked}
                readingOrder={workspace.readingOrder}
                reparsingPaper={workspace.reparsingPaper}
                translateEngine={ai.translateEngine}
                menuOpen={showTranslateMenu}
                onCloseMenu={() => setShowTranslateMenu(false)}
                onChangeTranslateEngine={ai.handleChangeTranslateEngine}
                onReparsePaper={workspace.handleReparsePaper}
                onEnsureLlmUnlocked={llmAccessState.ensureLlmUnlocked}
                onHandleLlmApiError={llmAccessState.handleLlmApiError}
                onLlmTokenExpired={llmAccessState.markTokenExpiredFromJob}
                onEnsureMtConsent={ai.ensureMtConsent}
                withCloudConsent={ai.withCloudConsent}
                onSyncScrollTop={handleSyncReaderScroll}
                getLeaderScrollTop={getReaderScrollTop}
                onAnnounce={announce}
                onClose={() => {
                  setShowTranslateMenu(false);
                  setShowTranslatedPdf(false);
                }}
              />
            )}
          </main>

          <AiAssistantPane
            breakpoint={breakpoint}
            rightCollapsed={rightCollapsed}
            paperFileMissing={workspace.currentPaper.file_missing}
            providerSettings={workspace.providerSettings}
            llmAccess={llmAccessState.llmAccess}
            llmDisabled={llmAccessState.llmDisabled}
            llmUnlocked={llmAccessState.llmUnlocked}
            llmLocked={llmAccessState.llmLocked}
            authStatus={llmAccessState.authStatus}
            authNotice={llmAccessState.authNotice}
            trackedJobs={ai.trackedJobs}
            answers={workspace.answers}
            scopes={ai.scopes}
            selectedScope={ai.selectedScope}
            explainLevel={ai.explainLevel}
            answerLanguage={ai.answerLanguage}
            askDraft={ai.askDraft}
            activeChapter={nav.activeChapter}
            selectedTocChapterId={nav.selectedTocChapterId}
            askInputRef={askInputRef}
            onAskDraftChange={ai.setAskDraft}
            onSubmitAsk={ai.handleSubmitAsk}
            onCancelJob={ai.handleCancelJob}
            onRetryJob={ai.handleRetryJob}
            onEditAndRetryJob={ai.handleEditAndRetryJob}
            onDismissJob={ai.handleDismissJob}
            onJumpToEvidence={nav.handleJumpToEvidence}
            onSaveAnswerAsNote={(ans) => void ai.handleSaveAnswerAsNote(ans)}
            onChangeScope={ai.setSelectedScope}
            onChangeExplainLevel={ai.handleChangeExplainLevel}
            onChangeAnswerLanguage={ai.handleChangeAnswerLanguage}
            onOpenUnlock={() => llmAccessState.openUnlockDialog()}
            onRelockLlm={llmAccessState.relock}
            onSetLeftTab={setLeftTab}
            onSetPinnedSelectionNull={() => setPinnedSelection(null)}
            onSetTocFramedChapterId={nav.setTocFramedChapterId}
          />
        </div>
      )}

      {activeMarkPopover &&
        (() => {
          const targetNote = workspace.notes.find((n) => n.id === activeMarkPopover.noteId);
          if (!targetNote) return null;
          return (
            <MarkPopover
              note={targetNote}
              rect={activeMarkPopover.rect}
              onSaveAnnotation={async (noteId, annotation) => {
                const updated = await patchNoteApi(noteId, annotation);
                workspace.setNotes((prev) => prev.map((x) => (x.id === noteId ? updated : x)));
                announce("标记内容已更新");
              }}
              onDeleteMark={async (note) => {
                await deleteNoteApi(note.id);
                clearNoteDraft(note.id);
                workspace.setNotes((prev) => prev.filter((x) => x.id !== note.id));
                announce("已删除标记");
              }}
              onOpenInNotes={(noteId) => {
                setLeftTab("notes");
                window.setTimeout(() => {
                  notesControllerRef.current?.expandAndFocusNote(noteId);
                }, 40);
              }}
              onClose={() => setActiveMarkPopover(null)}
            />
          );
        })()}

      {showExportPreview && workspace.currentPaper && (
        <ExportPreview
          paperId={workspace.currentPaper.id}
          notesCount={workspace.notes.length}
          onClose={() => setShowExportPreview(false)}
        />
      )}

      {llmAccessState.unlockDialogOpen && (
        <UnlockDialog
          reason={llmAccessState.unlockReason}
          onUnlock={llmAccessState.unlockWithPassword}
          onCancel={llmAccessState.closeUnlockDialog}
        />
      )}

      {ai.pendingMtConsentReq && (
        <MtConsentDialog
          scopeLabel={ai.pendingMtConsentReq.scopeLabel}
          paragraphCount={ai.pendingMtConsentReq.paragraphCount}
          charCount={ai.pendingMtConsentReq.charCount}
          onAllow={(mode) => ai.resolveMtConsent(true, mode)}
          onDeny={() => ai.resolveMtConsent(false)}
        />
      )}

      {ai.pendingConsentReq && workspace.providerSettings && (
        <ConsentDialog
          providerName={workspace.providerSettings.name}
          modelName={workspace.providerSettings.model}
          scopeLabel={ai.pendingConsentReq.scopeLabel}
          paragraphCount={ai.pendingConsentReq.paragraphCount}
          charCount={ai.pendingConsentReq.charCount}
          onAllow={async (mode) => {
            const req = ai.pendingConsentReq!;
            ai.setPendingConsentReq(null);
            await grantConsentApi(workspace.providerSettings!.name, mode);
            await workspace.refreshProviderSettings();
            await req.onAuthorized();
          }}
          onDeny={async () => {
            const req = ai.pendingConsentReq!;
            ai.setPendingConsentReq(null);
            announce("已拒绝云端模型授权");
            await req.onDenied();
          }}
        />
      )}

      {pendingGuardedAction && (
        <ConfirmDialog
          testId="pb-unsaved-draft-dialog"
          title="存在未保存的批注修改"
          description="当前笔记有尚未保存的批注内容，是否先保存再离开？"
          onCancel={() => setPendingGuardedAction(null)}
          actions={[
            {
              id: "continue",
              label: "继续编辑",
              variant: "secondary",
              autoFocus: true,
              onClick: () => setPendingGuardedAction(null),
            },
            {
              id: "discard",
              label: "放弃修改",
              variant: "danger",
              onClick: () => {
                notesControllerRef.current?.discardActiveDraft();
                const fn = pendingGuardedAction;
                setPendingGuardedAction(null);
                fn();
              },
            },
            {
              id: "save-and-leave",
              label: "保存并离开",
              variant: "primary",
              onClick: async () => {
                const ok = await notesControllerRef.current?.saveActiveDraft();
                if (ok) {
                  const fn = pendingGuardedAction;
                  setPendingGuardedAction(null);
                  fn();
                } else {
                  setPendingGuardedAction(null);
                }
              },
            },
          ]}
        />
      )}

      {showImportModal && (
        <ImportDialog onImported={workspace.handleImported} onClose={() => setShowImportModal(false)} />
      )}

      {showSettingsModal && (
        <SettingsPanel
          providerSettings={workspace.providerSettings}
          llmAccess={llmAccessState.llmAccess}
          llmUnlocked={llmAccessState.llmUnlocked}
          authStatus={llmAccessState.authStatus}
          authNotice={llmAccessState.authNotice}
          expiresAt={llmAccessState.expiresAt}
          papers={workspace.papersList}
          currentPaper={workspace.currentPaper}
          readingOrder={workspace.readingOrder}
          reparsingPaper={workspace.reparsingPaper}
          singleKeyEnabled={singleKeyEnabled}
          onToggleSingleKey={setSingleKeyEnabled}
          onReparsePaper={workspace.handleReparsePaper}
          onRefreshProvider={workspace.refreshProviderSettings}
          onUnlockWithPassword={llmAccessState.unlockWithPassword}
          onRelockLlm={llmAccessState.relock}
          mtSessionConsent={ai.mtSessionConsent}
          onRevokeMtConsent={ai.revokeMtConsent}
          onRequestDeletePaper={workspace.handleRequestDeletePaper}
          onAnnounce={announce}
          onClose={() => setShowSettingsModal(false)}
        />
      )}

      {workspace.deletePaperPreview && (
        <ConfirmDialog
          testId="pb-delete-paper-dialog"
          title="确认删除论文"
          description={
            <div>
              <p style={{ margin: "0 0 8px" }}>
                即将永久清除论文 <strong>{workspace.deletePaperPreview.title}</strong> 的全部本地数据：
              </p>
              <ul style={{ margin: "0 0 8px", paddingLeft: "20px" }}>
                <li>原始 PDF 文件</li>
                <li>
                  {workspace.deletePaperPreview.chapters_count} 个章节与{" "}
                  {workspace.deletePaperPreview.paragraphs_count} 个段落
                </li>
                <li>{workspace.deletePaperPreview.notes_count} 条笔记</li>
                <li>{workspace.deletePaperPreview.answers_count} 条 AI 回答</li>
                <li>{workspace.deletePaperPreview.translations_count} 条译文</li>
              </ul>
              <p style={{ margin: 0, fontWeight: 600 }}>
                云端发送记录：
                {workspace.deletePaperPreview.sent_to_cloud
                  ? workspace.deletePaperPreview.cloud_provider === "default_mt"
                    ? "曾外发至第三方默认机器翻译服务，该服务未提供删除接口且无法保证从远端删除。"
                    : `曾发送至云端提供方（${workspace.deletePaperPreview.cloud_provider}），删除后将同步发起云端删除请求。${
                        workspace.deletePaperPreview.sent_to_default_mt
                          ? "同时曾外发至第三方默认机器翻译服务，第三方服务未提供删除接口且无法保证从远端删除。"
                          : ""
                      }`
                  : "从未发送到云端提供方。"}
              </p>
            </div>
          }
          onCancel={() => workspace.setDeletePaperPreview(null)}
          actions={[
            {
              id: "cancel",
              label: "取消",
              variant: "secondary",
              autoFocus: true,
              onClick: () => workspace.setDeletePaperPreview(null),
            },
            {
              id: "confirm-delete-paper",
              label: "确认删除",
              variant: "danger",
              onClick: () => void workspace.handleConfirmDeletePaper(),
            },
          ]}
        />
      )}
        </div>
      )}
    </>
  );
}

export default App;
