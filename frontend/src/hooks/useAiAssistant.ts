import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AnchorObject,
  AnswerItem,
  askQuestionApi,
  cancelJob,
  ChapterItem,
  createNoteApi,
  explainSelectionApi,
  getJob,
  getProviderSettingsApi,
  getScopesApi,
  JobObject,
  listAnswersApi,
  listNotesApi,
  NoteItem,
  PaperSummary,
  ParagraphItem,
  ProviderSettings,
  retryJobApi,
  ScopesResponse,
  translateSelectionApi,
} from "../api/client";
import { TrackedJob } from "../components/JobStatus";
import { NotesController } from "../components/NotesPanel";
import { AnswerLanguage, ExplainLevel, ScopeType } from "../components/ScopeSelector";
import { InlineTranslationResult } from "../components/SelectionToolbar";
import { useAppStore } from "../store/appStore";
import {
  readTranslateEngine,
  saveTranslateEngine,
  TranslateEngine,
  tryBrowserNativeTranslate,
} from "../utils/defaultTranslator";
import { UseLlmAccessResult } from "./useLlmAccess";

const AI_PREFS_KEY = "pb:ai-prefs";
export const DEFAULT_MODEL_TIMEOUT_SEC = 55;
export const SELECTION_TRANSLATE_POLL_INTERVAL_MS = 200;
export const SELECTION_TRANSLATE_MIN_TIMEOUT_MS = 70_000;

export function resolveSelectionTranslateTimeoutMs(
  modelTimeoutSec?: number | null
): number {
  const backendMs =
    typeof modelTimeoutSec === "number" && Number.isFinite(modelTimeoutSec) && modelTimeoutSec > 0
      ? Math.ceil(modelTimeoutSec * 1000)
      : DEFAULT_MODEL_TIMEOUT_SEC * 1000;
  return Math.max(SELECTION_TRANSLATE_MIN_TIMEOUT_MS, backendMs + 15_000);
}

export async function pollSelectionTranslateJob(
  jobId: string,
  options?: {
    timeoutMs?: number;
    pollIntervalMs?: number;
    defaultErrorMessage?: string;
    fetchJob?: (id: string) => Promise<JobObject>;
    onFailed?: (job: JobObject) => void;
  }
): Promise<JobObject> {
  const timeoutMs = options?.timeoutMs ?? SELECTION_TRANSLATE_MIN_TIMEOUT_MS;
  const pollIntervalMs = options?.pollIntervalMs ?? SELECTION_TRANSLATE_POLL_INTERVAL_MS;
  const fetchJob = options?.fetchJob ?? getJob;
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const job = await fetchJob(jobId);
    if (job.status === "succeeded" && job.result) {
      return job;
    }
    if (job.status === "failed") {
      options?.onFailed?.(job);
      throw new Error(
        job.error?.message ?? options?.defaultErrorMessage ?? "翻译失败，请重试。"
      );
    }
    if (job.status === "cancelled" || job.status === "superseded") {
      throw new Error("翻译任务已取消。");
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error("翻译超时，请重试。");
    }
    await new Promise((r) => window.setTimeout(r, Math.min(pollIntervalMs, remainingMs)));
  }
}

function readInitialAiPrefs(): { level: ExplainLevel; language: AnswerLanguage } {
  try {
    const raw = localStorage.getItem(AI_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { level?: string; language?: string };
      return {
        level: parsed.level === "academic" ? "academic" : "intro",
        language: parsed.language === "en" ? "en" : "zh",
      };
    }
  } catch {
    // ignore
  }
  return { level: "intro", language: "zh" };
}

function saveAiPrefs(level: ExplainLevel, language: AnswerLanguage): void {
  try {
    localStorage.setItem(AI_PREFS_KEY, JSON.stringify({ level, language }));
  } catch {
    // ignore
  }
}

export interface PendingConsentRequest {
  scopeLabel: string;
  paragraphCount: number;
  charCount: number;
  onAuthorized: () => Promise<void>;
  onDenied: () => Promise<void>;
}

export interface PendingMtConsentRequest {
  scopeLabel: string;
  paragraphCount: number;
  charCount: number;
  onResolve: (allowed: boolean, mode?: "once" | "session") => void;
}

interface UseAiAssistantParams {
  currentPaper: PaperSummary | null;
  paragraphs: ParagraphItem[];
  providerSettings: ProviderSettings | null;
  qaChapter: ChapterItem | null;
  effectiveAnchor: AnchorObject | null;
  setActiveAnchorForAsk: (anchor: AnchorObject | null) => void;
  askInputRef: React.RefObject<HTMLTextAreaElement>;
  notesControllerRef: React.RefObject<NotesController>;
  llmAccessState: UseLlmAccessResult;
  onRefreshProvider: () => Promise<void>;
  onAnswersUpdated: (answers: AnswerItem[]) => void;
  onNotesUpdated: (notes: NoteItem[]) => void;
}

export function useAiAssistant({
  currentPaper,
  paragraphs,
  providerSettings,
  qaChapter,
  effectiveAnchor,
  setActiveAnchorForAsk,
  askInputRef,
  notesControllerRef,
  llmAccessState,
  onRefreshProvider,
  onAnswersUpdated,
  onNotesUpdated,
}: UseAiAssistantParams) {
  const initPrefs = useMemo(() => readInitialAiPrefs(), []);
  const [explainLevel, setExplainLevel] = useState<ExplainLevel>(initPrefs.level);
  const [answerLanguage, setAnswerLanguage] = useState<AnswerLanguage>(initPrefs.language);
  const [selectedScope, setSelectedScope] = useState<ScopeType>("chapter");
  const [scopes, setScopes] = useState<ScopesResponse | null>(null);
  const [trackedJobs, setTrackedJobs] = useState<TrackedJob[]>([]);
  const [assistantUnseen, setAssistantUnseen] = useState<"none" | "new" | "failed">("none");
  const [translateEngine, setTranslateEngine] = useState<TranslateEngine>(() =>
    readTranslateEngine()
  );
  const [askDraft, setAskDraft] = useState("");
  const [pendingConsentReq, setPendingConsentReq] = useState<PendingConsentRequest | null>(null);
  const [pendingMtConsentReq, setPendingMtConsentReq] = useState<PendingMtConsentRequest | null>(null);
  const [mtSessionConsent, setMtSessionConsent] = useState(false);
  const mtSessionConsentRef = useRef(false);

  const pollFailCountsRef = useRef<Record<string, number>>({});

  const {
    rightCollapsed,
    selection,
    setRightCollapsed,
    setLeftCollapsed,
    setLeftTab,
    setBackendOffline,
    announce,
    setInlineNavError,
    setSelection,
    setPinnedSelection,
  } = useAppStore();

  useEffect(() => {
    if (!rightCollapsed) {
      setAssistantUnseen("none");
    }
  }, [rightCollapsed]);

  const handleChangeTranslateEngine = useCallback((next: TranslateEngine) => {
    setTranslateEngine(next);
    saveTranslateEngine(next);
  }, []);

  const handleChangeExplainLevel = useCallback(
    (lvl: ExplainLevel) => {
      setExplainLevel(lvl);
      saveAiPrefs(lvl, answerLanguage);
    },
    [answerLanguage]
  );

  const handleChangeAnswerLanguage = useCallback(
    (lang: AnswerLanguage) => {
      setAnswerLanguage(lang);
      saveAiPrefs(explainLevel, lang);
    },
    [explainLevel]
  );

  const resetAssistantForPaper = useCallback(() => {
    setTrackedJobs([]);
    setActiveAnchorForAsk(null);
  }, [setActiveAnchorForAsk]);

  // Refresh GET /api/papers/{id}/scopes debounced <= 150ms (spec <= 200ms, §9.7, T-58)
  useEffect(() => {
    if (!currentPaper) {
      setScopes(null);
      return;
    }
    const selState: "none" | "unresolved" | "ok" =
      selection && !selection.resolving && !selection.anchor
        ? "unresolved"
        : effectiveAnchor
          ? "ok"
          : "none";
    const pids =
      effectiveAnchor?.paragraph_ids ?? (effectiveAnchor ? [effectiveAnchor.paragraph_id] : []);

    const timer = window.setTimeout(async () => {
      try {
        const res = await getScopesApi(currentPaper.id, {
          chapterId: qaChapter?.id ?? null,
          selection: selState,
          paragraphIds: pids,
        });
        setScopes(res);
        setSelectedScope((prev) => {
          if (selState === "ok" && res.selection.available && selection?.anchor) {
            return "selection";
          }
          if (res[prev].available) return prev;
          if (res.selection.available) return "selection";
          if (res.chapter.available) return "chapter";
          if (res.paper.available) return "paper";
          return prev;
        });
      } catch {
        // ignore transient errors
      }
    }, 120);

    return () => window.clearTimeout(timer);
  }, [currentPaper, qaChapter?.id, effectiveAnchor, selection]);

  // Poll non-terminal jobs
  const activeJobIdsKey = trackedJobs
    .filter((t) => t.job.status === "queued" || t.job.status === "running")
    .map((t) => t.job.id)
    .join(",");

  useEffect(() => {
    if (!activeJobIdsKey || !currentPaper) return;
    const ids = activeJobIdsKey.split(",");

    const pollOnce = async () => {
      for (const jid of ids) {
        try {
          const fresh = await getJob(jid);
          pollFailCountsRef.current[jid] = 0;

          setTrackedJobs((prev) =>
            prev.map((item) => {
              if (item.job.id !== jid) return item;
              const stageChanged = item.job.stage !== fresh.stage;
              if (stageChanged && fresh.progress_text) {
                announce(fresh.progress_text);
              }
              return {
                ...item,
                job: fresh,
                stageStartedAtMs: stageChanged ? Date.now() : item.stageStartedAtMs,
              };
            })
          );

          if (fresh.status === "succeeded") {
            if (fresh.kind === "ask" || fresh.kind === "explain") {
              const updatedAnswers = await listAnswersApi(currentPaper.id);
              onAnswersUpdated(updatedAnswers);
              setTrackedJobs((prev) => prev.filter((item) => item.job.id !== jid));
              announce("AI 回答已生成");
              if (useAppStore.getState().rightCollapsed) {
                setAssistantUnseen("new");
              }
            } else {
              setTrackedJobs((prev) => prev.filter((item) => item.job.id !== jid));
            }
          } else if (fresh.status === "failed") {
            if (fresh.error?.code === "LLM_PASSWORD_REQUIRED") {
              llmAccessState.markTokenExpiredFromJob(fresh.error.message);
            } else if (fresh.error?.code === "LLM_DISABLED") {
              void onRefreshProvider();
            }
            announce(`任务失败：${fresh.error?.message ?? "未知错误"}`);
            if (useAppStore.getState().rightCollapsed) {
              setAssistantUnseen("failed");
            }
          } else if (fresh.status === "cancelled") {
            announce("任务已取消");
          } else if (fresh.status === "superseded") {
            announce("旧任务已被新请求取代");
          }
        } catch {
          const fails = (pollFailCountsRef.current[jid] ?? 0) + 1;
          pollFailCountsRef.current[jid] = fails;
          if (fails >= 3) {
            setBackendOffline(true);
          }
        }
      }
    };

    const fastTimer = window.setTimeout(() => void pollOnce(), 200);
    const interval = window.setInterval(() => void pollOnce(), 1000);
    return () => {
      window.clearTimeout(fastTimer);
      window.clearInterval(interval);
    };
  }, [
    activeJobIdsKey,
    currentPaper,
    announce,
    setBackendOffline,
    onAnswersUpdated,
    onRefreshProvider,
    llmAccessState,
  ]);

  const registerTrackedJob = useCallback(
    (
      jobId: string,
      kind: "ask" | "explain" | "translate",
      meta: {
        question: string;
        scopeType: ScopeType;
        scopeLabel: string;
        anchor?: AnchorObject | null;
        level?: ExplainLevel;
        language: AnswerLanguage;
        translateEngine?: TranslateEngine;
      }
    ) => {
      const placeholder: TrackedJob = {
        job: {
          id: jobId,
          paper_id: currentPaper?.id ?? null,
          kind,
          status: "queued",
          stage: "queued",
          progress_text: "排队中",
          progress_current: null,
          progress_total: null,
          result: null,
          error: null,
          attempt: 1,
          parent_job_id: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        ...meta,
        stageStartedAtMs: Date.now(),
      };
      setTrackedJobs((prev) => [placeholder, ...prev]);
    },
    [currentPaper?.id]
  );

  // Cloud consent gate (§7.4, T-40..T-43)
  const withCloudConsent = useCallback(
    async (
      scopeLabel: string,
      paragraphCount: number,
      charCount: number,
      runAuthorized: () => Promise<void>,
      runWhenDenied?: () => Promise<void>
    ) => {
      const ps = providerSettings ?? (await getProviderSettingsApi().catch(() => null));
      if (ps && ps.is_cloud && !ps.consent) {
        setPendingConsentReq({
          scopeLabel,
          paragraphCount,
          charCount,
          onAuthorized: runAuthorized,
          onDenied: runWhenDenied ?? runAuthorized,
        });
        return;
      }
      await runAuthorized();
    },
    [providerSettings]
  );

  // External machine translation consent gate (Google Translate / MyMemory; non-mock default MT only)
  const ensureMtConsent = useCallback(
    async (scopeLabel: string, paragraphCount: number, charCount: number): Promise<boolean> => {
      const ps = providerSettings ?? (await getProviderSettingsApi().catch(() => null));
      if (ps?.name === "mock") {
        return true;
      }
      if (mtSessionConsentRef.current) {
        return true;
      }
      return new Promise<boolean>((resolve) => {
        setPendingMtConsentReq({
          scopeLabel,
          paragraphCount,
          charCount,
          onResolve: (allowed, mode) => {
            setPendingMtConsentReq(null);
            if (allowed && mode === "session") {
              mtSessionConsentRef.current = true;
              setMtSessionConsent(true);
            }
            if (!allowed) {
              announce("已取消向外部机器翻译服务发送文本");
            }
            resolve(allowed);
          },
        });
      });
    },
    [providerSettings, announce]
  );

  const resolveMtConsent = useCallback(
    (allowed: boolean, mode?: "once" | "session") => {
      pendingMtConsentReq?.onResolve(allowed, mode);
    },
    [pendingMtConsentReq]
  );

  const revokeMtConsent = useCallback(() => {
    mtSessionConsentRef.current = false;
    setMtSessionConsent(false);
    announce("已撤销默认机器翻译外发会话授权");
  }, [announce]);

  const handleSubmitAsk = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (!currentPaper) return;
      const q = askDraft.trim();
      if (!q) return;
      if (llmAccessState.llmDisabled || (scopes && !scopes.provider.ready)) {
        setInlineNavError("当前未启用模型访问，无法提交提问。");
        return;
      }
      const scopeAvailable =
        selectedScope === "selection"
          ? Boolean(effectiveAnchor)
          : !scopes || scopes[selectedScope].available;
      if (!scopeAvailable) return;

      const unlocked = await llmAccessState.ensureLlmUnlocked(
        "AI 问答受密码保护，请先解锁模型访问（解锁后将自动继续提交）。"
      );
      if (!unlocked) return;

      const scopeInfo = scopes?.[selectedScope];
      const scopeLabel =
        selectedScope === "selection" && effectiveAnchor
          ? `选中文本 · 第 ${effectiveAnchor.page} 页`
          : scopeInfo?.label ?? (selectedScope === "paper" ? "全文" : selectedScope);
      const paraCount = scopeInfo?.paragraph_count ?? 1;
      const charCount = scopeInfo?.char_count ?? q.length;
      const anchorSnapshot = selectedScope === "selection" ? effectiveAnchor : null;
      const chapterIdSnapshot = selectedScope === "chapter" ? qaChapter?.id ?? null : null;

      const dispatchAsk = async () => {
        try {
          const { job_id } = await askQuestionApi(currentPaper.id, {
            question: q,
            scope_type: selectedScope,
            anchor: anchorSnapshot,
            chapter_id: chapterIdSnapshot,
            answer_language: answerLanguage,
          });
          setAskDraft("");
          registerTrackedJob(job_id, "ask", {
            question: q,
            scopeType: selectedScope,
            scopeLabel,
            anchor: anchorSnapshot,
            language: answerLanguage,
          });
        } catch (err) {
          const kind = llmAccessState.handleLlmApiError(err);
          if (kind === "password_required") {
            llmAccessState.openUnlockDialog("访问令牌已过期或无效，请重新输入密码解锁。");
            return;
          }
          setInlineNavError(err instanceof Error ? err.message : "提交提问失败，请重试。");
        }
      };

      await withCloudConsent(scopeLabel, paraCount, charCount, dispatchAsk, dispatchAsk);
    },
    [
      currentPaper,
      askDraft,
      llmAccessState,
      scopes,
      selectedScope,
      effectiveAnchor,
      qaChapter?.id,
      answerLanguage,
      registerTrackedJob,
      setInlineNavError,
      withCloudConsent,
    ]
  );

  const handleExplainAnchor = useCallback(
    async (anchor: AnchorObject) => {
      if (!currentPaper) return;
      if (llmAccessState.llmDisabled || (scopes && !scopes.provider.ready)) {
        setInlineNavError("当前未启用模型访问，无法使用 AI 解释。");
        return;
      }
      const unlocked = await llmAccessState.ensureLlmUnlocked(
        "AI 解释受密码保护，请先解锁模型访问。"
      );
      if (!unlocked) return;

      const scopeLabel = `选中文本 · 第 ${anchor.page} 页`;
      const dispatchExplain = async () => {
        try {
          const { job_id } = await explainSelectionApi(currentPaper.id, {
            anchor,
            level: explainLevel,
            answer_language: answerLanguage,
          });
          registerTrackedJob(job_id, "explain", {
            question: "解释所选文本",
            scopeType: "selection",
            scopeLabel,
            anchor,
            level: explainLevel,
            language: answerLanguage,
          });
        } catch (err) {
          const kind = llmAccessState.handleLlmApiError(err);
          if (kind === "password_required") {
            llmAccessState.openUnlockDialog("访问令牌已过期或无效，请重新输入密码解锁。");
            return;
          }
          setInlineNavError(err instanceof Error ? err.message : "提交解释失败，请重试。");
        }
      };
      await withCloudConsent(
        scopeLabel,
        anchor.paragraph_ids.length || 1,
        anchor.quote.length,
        dispatchExplain,
        dispatchExplain
      );
    },
    [
      currentPaper,
      llmAccessState,
      scopes,
      explainLevel,
      answerLanguage,
      registerTrackedJob,
      setInlineNavError,
      withCloudConsent,
    ]
  );

  const handleQuickTranslateSelection = useCallback(
    async (
      anchor: AnchorObject,
      engine: TranslateEngine
    ): Promise<InlineTranslationResult> => {
      if (!currentPaper) {
        throw new Error("当前未打开论文");
      }

      // Default translation path: strictly non-LLM (never asks for LLM password or cloud LLM consent)
      if (engine === "default") {
        const ps = providerSettings ?? (await getProviderSettingsApi().catch(() => null));
        const isMock = ps?.name === "mock";

        if (!isMock) {
          const nativeZh = await tryBrowserNativeTranslate(anchor.quote);
          if (nativeZh) {
            announce("选区翻译已完成");
            return {
              text: nativeZh,
              demo: false,
              provider: "browser_native",
              engine: "default",
            };
          }
          const mtApproved = await ensureMtConsent(
            `选中文本 · 第 ${anchor.page} 页`,
            anchor.paragraph_ids.length || 1,
            anchor.quote.length
          );
          if (!mtApproved) {
            throw new Error("已取消向 Google Translate / MyMemory 发送文本。");
          }
        }
        const { job_id } = await translateSelectionApi(currentPaper.id, anchor, "default", !isMock);
        const job = await pollSelectionTranslateJob(job_id, {
          timeoutMs: resolveSelectionTranslateTimeoutMs(ps?.model_timeout_sec),
          defaultErrorMessage: "默认机器翻译失败，请重试或改用 AI 翻译。",
        });
        const res = job.result ?? {};
        announce("选区翻译已完成");
        return {
          text: String(res.text ?? ""),
          demo: Boolean(res.demo),
          provider: String(res.provider ?? "default_mt"),
          engine: "default",
        };
      }

      // AI translation path: enforces LLM disabled/password unlock + Bearer token + cloud consent
      if (llmAccessState.llmDisabled) {
        throw new Error("当前服务端已禁用模型功能，无法使用 AI 翻译，请切换到「默认翻译」。");
      }
      const unlocked = await llmAccessState.ensureLlmUnlocked(
        "AI 翻译受密码保护，请先解锁模型访问。"
      );
      if (!unlocked) {
        throw new Error("已取消密码解锁，未执行 AI 翻译。");
      }

      const runAiTranslate = async (modelTimeoutSec?: number): Promise<InlineTranslationResult> => {
        try {
          const { job_id } = await translateSelectionApi(currentPaper.id, anchor, "ai");
          const job = await pollSelectionTranslateJob(job_id, {
            timeoutMs: resolveSelectionTranslateTimeoutMs(modelTimeoutSec),
            defaultErrorMessage: "AI 翻译失败，请重试。",
            onFailed: (failedJob) => {
              if (failedJob.error?.code === "LLM_PASSWORD_REQUIRED") {
                llmAccessState.markTokenExpiredFromJob(failedJob.error.message);
              } else if (failedJob.error?.code === "LLM_DISABLED") {
                void onRefreshProvider();
              }
            },
          });
          const res = job.result ?? {};
          announce("选区 AI 翻译已完成");
          return {
            text: String(res.text ?? ""),
            demo: Boolean(res.demo),
            provider: String(res.provider ?? "ai"),
            engine: "ai",
          };
        } catch (err) {
          const kind = llmAccessState.handleLlmApiError(err);
          if (kind === "password_required") {
            throw new Error("访问令牌已过期或未解锁，请重新输入密码后重试。");
          }
          if (kind === "disabled") {
            throw new Error("服务端已禁用模型访问，请改用「默认翻译」。");
          }
          throw err;
        }
      };

      const ps = providerSettings ?? (await getProviderSettingsApi().catch(() => null));
      if (ps && ps.is_cloud && !ps.consent) {
        return new Promise<InlineTranslationResult>((resolve, reject) => {
          setPendingConsentReq({
            scopeLabel: `选中文本 · 第 ${anchor.page} 页`,
            paragraphCount: anchor.paragraph_ids.length || 1,
            charCount: anchor.quote.length,
            onAuthorized: async () => {
              try {
                resolve(await runAiTranslate(ps?.model_timeout_sec));
              } catch (e) {
                reject(e);
              }
            },
            onDenied: async () => {
              try {
                resolve(await runAiTranslate(ps?.model_timeout_sec));
              } catch (e) {
                reject(e);
              }
            },
          });
        });
      }

      return runAiTranslate(ps?.model_timeout_sec);
    },
    [currentPaper, providerSettings, llmAccessState, ensureMtConsent, announce, onRefreshProvider]
  );

  const handleSaveAnswerAsNote = useCallback(
    async (ans: AnswerItem) => {
      if (!currentPaper) return;
      const firstEv = ans.evidence[0];
      let anchor: AnchorObject;
      if (firstEv) {
        anchor = {
          paragraph_id: firstEv.paragraph_id,
          paragraph_ids: [firstEv.paragraph_id],
          page: firstEv.page,
          char_start: firstEv.start_offset,
          char_end: firstEv.end_offset,
          text_hash: "",
          prefix: "",
          suffix: "",
          quote: firstEv.quote,
        };
      } else {
        const fallbackPara =
          paragraphs.find((p) => ans.scope_paragraph_ids.includes(p.id)) ?? paragraphs[0];
        if (!fallbackPara) return;
        anchor = {
          paragraph_id: fallbackPara.id,
          paragraph_ids: [fallbackPara.id],
          page: fallbackPara.page,
          char_start: 0,
          char_end: Math.min(120, fallbackPara.text.length),
          text_hash: "",
          prefix: "",
          suffix: "",
          quote: fallbackPara.text.slice(0, 120),
        };
      }
      try {
        const created = await createNoteApi(currentPaper.id, {
          anchor,
          assist_ref: ans.id,
          annotation: "",
        });
        const updatedList = await listNotesApi(currentPaper.id);
        onNotesUpdated(updatedList);
        setLeftCollapsed(false);
        setLeftTab("notes");
        announce("已将回答保存为笔记");
        window.setTimeout(() => {
          notesControllerRef.current?.expandAndFocusNote(created.id);
        }, 40);
      } catch {
        setInlineNavError("保存回答为笔记失败，请重试。");
      }
    },
    [
      currentPaper,
      paragraphs,
      onNotesUpdated,
      setLeftCollapsed,
      setLeftTab,
      announce,
      notesControllerRef,
      setInlineNavError,
    ]
  );

  const handleToolbarAction = useCallback(
    async (action: "explain" | "ask") => {
      if (!selection?.anchor || !currentPaper) return;
      const anchor = selection.anchor;
      const matchedParas = paragraphs.filter((p) => anchor.paragraph_ids.includes(p.id));
      const bboxes = matchedParas.flatMap((p) => p.bboxes);
      setPinnedSelection({ anchor, bboxes });
      setActiveAnchorForAsk(anchor);
      setSelection(null);

      if (action === "ask") {
        setSelectedScope("selection");
        setRightCollapsed(false);
        window.setTimeout(() => askInputRef.current?.focus(), 20);
      } else if (action === "explain") {
        setRightCollapsed(false);
        await handleExplainAnchor(anchor);
      }
    },
    [
      selection,
      currentPaper,
      paragraphs,
      setPinnedSelection,
      setActiveAnchorForAsk,
      setSelection,
      setRightCollapsed,
      askInputRef,
      handleExplainAnchor,
    ]
  );

  const handleCancelJob = useCallback(async (jid: string) => {
    try {
      const updated = await cancelJob(jid);
      setTrackedJobs((prev) =>
        prev.map((item) => (item.job.id === jid ? { ...item, job: updated } : item))
      );
    } catch {
      // already finished
    }
  }, []);

  const handleRetryJob = useCallback(
    async (tracked: TrackedJob) => {
      const isModelJob =
        tracked.job.kind === "ask" ||
        tracked.job.kind === "explain" ||
        (tracked.job.kind === "translate" && tracked.translateEngine === "ai");

      if (isModelJob) {
        if (llmAccessState.llmDisabled) {
          setInlineNavError("模型功能已禁用，无法重试该任务。");
          return;
        }
        const unlocked = await llmAccessState.ensureLlmUnlocked(
          "重试模型任务前请先解锁模型访问。"
        );
        if (!unlocked) return;
      }

      try {
        const { job_id } = await retryJobApi(tracked.job.id, false, isModelJob);
        setTrackedJobs((prev) => prev.filter((x) => x.job.id !== tracked.job.id));
        registerTrackedJob(job_id, tracked.job.kind as "ask" | "explain" | "translate", {
          question: tracked.question,
          scopeType: tracked.scopeType,
          scopeLabel: tracked.scopeLabel,
          anchor: tracked.anchor,
          level: tracked.level,
          language: tracked.language,
          translateEngine: tracked.translateEngine,
        });
      } catch (err) {
        if (isModelJob && llmAccessState.handleLlmApiError(err) === "password_required") {
          llmAccessState.openUnlockDialog("访问令牌已过期或未解锁，请重新输入密码后重试。");
          return;
        }
        setInlineNavError(err instanceof Error ? err.message : "重试任务失败，请稍后重试。");
      }
    },
    [llmAccessState, registerTrackedJob, setInlineNavError]
  );

  const handleEditAndRetryJob = useCallback(
    (tracked: TrackedJob) => {
      setAskDraft(tracked.question);
      setSelectedScope(tracked.scopeType);
      if (tracked.level) handleChangeExplainLevel(tracked.level);
      handleChangeAnswerLanguage(tracked.language);
      if (tracked.anchor) setActiveAnchorForAsk(tracked.anchor);
      askInputRef.current?.focus();
    },
    [handleChangeExplainLevel, handleChangeAnswerLanguage, askInputRef, setActiveAnchorForAsk]
  );

  const handleDismissJob = useCallback((jid: string) => {
    setTrackedJobs((prev) => prev.filter((item) => item.job.id !== jid));
  }, []);

  return {
    explainLevel,
    answerLanguage,
    selectedScope,
    setSelectedScope,
    scopes,
    trackedJobs,
    assistantUnseen,
    translateEngine,
    askDraft,
    setAskDraft,
    pendingConsentReq,
    setPendingConsentReq,
    pendingMtConsentReq,
    mtSessionConsent,
    ensureMtConsent,
    resolveMtConsent,
    revokeMtConsent,
    handleChangeTranslateEngine,
    handleChangeExplainLevel,
    handleChangeAnswerLanguage,
    resetAssistantForPaper,
    withCloudConsent,
    handleSubmitAsk,
    handleQuickTranslateSelection,
    handleSaveAnswerAsNote,
    handleToolbarAction,
    handleCancelJob,
    handleRetryJob,
    handleEditAndRetryJob,
    handleDismissJob,
  };
}
