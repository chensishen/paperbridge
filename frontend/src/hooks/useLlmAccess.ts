import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ApiRequestError,
  getModelsApi,
  LlmAccessMode,
  lockLlmApi,
  ProviderSettings,
  unlockLlmApi,
} from "../api/client";
import {
  clearLlmModelState,
  expireLlmToken,
  getLlmAuthGeneration,
  getLlmAuthSnapshot,
  getLlmModelSnapshot,
  getLlmToken,
  LlmAuthStatus,
  lockLlmAccess,
  setLlmModelsError,
  setLlmModelsLoading,
  setLlmModelsResult,
  setLlmToken,
  subscribeLlmAuth,
} from "../api/llmAuth";

let inFlightModelsPromise: Promise<void> | null = null;
let inFlightModelsGen = -1;

export async function loadLlmModels(force = false): Promise<void> {
  const snap = getLlmModelSnapshot();
  const gen = getLlmAuthGeneration();
  if (
    !force &&
    (snap.status === "ready" || (snap.status === "loading" && inFlightModelsGen === gen))
  ) {
    return inFlightModelsPromise ?? undefined;
  }
  if (!setLlmModelsLoading(gen)) {
    return;
  }
  inFlightModelsGen = gen;
  const promise = (async () => {
    try {
      const data = await getModelsApi();
      const models = Array.isArray(data?.models) ? data.models : [];
      const current = typeof data?.current === "string" ? data.current : null;
      setLlmModelsResult(models, current, gen);
    } catch (err) {
      const msg =
        err instanceof ApiRequestError
          ? err.message || "获取模型列表失败，请重试。"
          : "获取模型列表失败，请检查网络连接后重试。";
      setLlmModelsError(msg, gen);
    } finally {
      if (inFlightModelsGen === gen) {
        inFlightModelsPromise = null;
      }
    }
  })();
  inFlightModelsPromise = promise;
  return promise;
}

export function resolveLlmAccessMode(providerSettings: ProviderSettings | null): LlmAccessMode {
  if (!providerSettings) return "open";
  if (
    providerSettings.llm_access === "open" ||
    providerSettings.llm_access === "password" ||
    providerSettings.llm_access === "disabled"
  ) {
    return providerSettings.llm_access;
  }
  return providerSettings.configured === false ? "disabled" : "open";
}

export function formatUnlockError(err: unknown): string {
  if (err instanceof ApiRequestError) {
    if (err.status === 429) {
      return err.message || "解锁尝试过于频繁，请稍后再试。";
    }
    if (err.status === 403 || err.code === "LLM_DISABLED") {
      return err.message || "服务端已禁用模型访问，请检查 PB_LLM_PASSWORD 配置。";
    }
    if (err.status === 401 || err.code === "LLM_PASSWORD_REQUIRED") {
      return err.message || "访问密码或限时令牌无效，请重新输入。";
    }
    return err.message || "解锁失败，请重试。";
  }
  return "与服务端通信失败，请检查网络连接后重试。";
}

export interface UseLlmAccessParams {
  providerSettings: ProviderSettings | null;
  onRefreshProvider: () => Promise<void>;
  onAnnounce: (msg: string) => void;
}

export interface UseLlmAccessResult {
  llmAccess: LlmAccessMode;
  llmDisabled: boolean;
  llmRequiresPassword: boolean;
  llmUnlocked: boolean;
  llmLocked: boolean;
  authStatus: LlmAuthStatus;
  authNotice: string | null;
  expiresAt: number | null;
  unlockDialogOpen: boolean;
  unlockReason: string | null;
  openUnlockDialog: (reason?: string | null) => void;
  closeUnlockDialog: () => void;
  unlockWithPassword: (password: string) => Promise<void>;
  relock: () => void;
  ensureLlmUnlocked: (reason?: string) => Promise<boolean>;
  handleLlmApiError: (err: unknown) => "password_required" | "disabled" | "other";
  markTokenExpiredFromJob: (message?: string | null) => void;
}

export function useLlmAccess({
  providerSettings,
  onRefreshProvider,
  onAnnounce,
}: UseLlmAccessParams): UseLlmAccessResult {
  const authSnapshot = useSyncExternalStore(
    subscribeLlmAuth,
    getLlmAuthSnapshot,
    getLlmAuthSnapshot
  );

  const [unlockDialogOpen, setUnlockDialogOpen] = useState(false);
  const [unlockReason, setUnlockReason] = useState<string | null>(null);
  const pendingResolverRef = useRef<((ok: boolean) => void) | null>(null);

  const llmAccess = resolveLlmAccessMode(providerSettings);
  const llmDisabled = llmAccess === "disabled" || providerSettings?.configured === false;
  const llmRequiresPassword = llmAccess === "password" && !llmDisabled;
  const llmUnlocked = !llmDisabled && (!llmRequiresPassword || authSnapshot.unlocked);
  const llmLocked = llmRequiresPassword && !authSnapshot.unlocked;

  // Clear in-memory token if server mode switches away from password
  useEffect(() => {
    if (providerSettings && llmAccess !== "password" && authSnapshot.unlocked) {
      lockLlmAccess(null);
    }
  }, [providerSettings, llmAccess, authSnapshot.unlocked]);

  // Load or clear per-tab model catalog depending on unlock & provider capability
  const shouldLoadModels =
    Boolean(providerSettings?.configured) &&
    llmUnlocked &&
    (llmAccess === "password" || Boolean(providerSettings?.is_cloud));

  useEffect(() => {
    if (!providerSettings) return;
    if (!shouldLoadModels) {
      clearLlmModelState();
      return;
    }
    void loadLlmModels(false);
  }, [providerSettings, shouldLoadModels, authSnapshot.unlocked]);

  // Announce when an active session expires on timer
  const prevStatusRef = useRef<LlmAuthStatus>(authSnapshot.status);
  useEffect(() => {
    if (prevStatusRef.current === "unlocked" && authSnapshot.status === "expired") {
      onAnnounce("模型访问解锁已过期，请重新输入密码或限时令牌解锁。");
    }
    prevStatusRef.current = authSnapshot.status;
  }, [authSnapshot.status, onAnnounce]);

  const resolvePending = useCallback((ok: boolean) => {
    const resolver = pendingResolverRef.current;
    pendingResolverRef.current = null;
    if (resolver) resolver(ok);
  }, []);

  const openUnlockDialog = useCallback(
    (reason?: string | null) => {
      setUnlockReason(reason ?? authSnapshot.notice ?? null);
      setUnlockDialogOpen(true);
    },
    [authSnapshot.notice]
  );

  const closeUnlockDialog = useCallback(() => {
    setUnlockDialogOpen(false);
    setUnlockReason(null);
    resolvePending(false);
  }, [resolvePending]);

  const unlockWithPassword = useCallback(
    async (credential: string) => {
      try {
        const res = await unlockLlmApi(credential);
        setLlmToken(res.token, res.expires_in);
        setUnlockDialogOpen(false);
        setUnlockReason(null);
        onAnnounce("模型访问已解锁");
        resolvePending(true);
      } catch (err) {
        if (err instanceof ApiRequestError && (err.status === 403 || err.code === "LLM_DISABLED")) {
          lockLlmAccess(null);
          await onRefreshProvider();
        }
        throw new Error(formatUnlockError(err));
      }
    },
    [onAnnounce, onRefreshProvider, resolvePending]
  );

  const relock = useCallback(() => {
    const oldToken = getLlmToken();
    lockLlmAccess(null);
    onAnnounce("已重新锁定模型访问");
    if (oldToken) {
      const generation = getLlmAuthGeneration();
      void lockLlmApi(oldToken).catch(() => {
        if (generation === getLlmAuthGeneration()) {
          const notice = "此标签页已锁定，服务端会话撤销失败。";
          lockLlmAccess(notice);
          onAnnounce(notice);
        }
      });
    }
  }, [onAnnounce]);

  const ensureLlmUnlocked = useCallback(
    (reason?: string): Promise<boolean> => {
      if (llmDisabled) {
        return Promise.resolve(false);
      }
      if (!llmRequiresPassword) {
        return Promise.resolve(true);
      }
      if (getLlmToken()) {
        return Promise.resolve(true);
      }
      resolvePending(false);
      return new Promise<boolean>((resolve) => {
        pendingResolverRef.current = resolve;
        setUnlockReason(reason ?? authSnapshot.notice ?? null);
        setUnlockDialogOpen(true);
      });
    },
    [llmDisabled, llmRequiresPassword, authSnapshot.notice, resolvePending]
  );

  const handleLlmApiError = useCallback(
    (err: unknown): "password_required" | "disabled" | "other" => {
      if (err instanceof ApiRequestError) {
        const snap = getLlmAuthSnapshot();
        if (
          err.staleAuth ||
          (snap.unlocked &&
            err.authGeneration !== undefined &&
            err.authGeneration !== getLlmAuthGeneration())
        ) {
          return "other";
        }
        if (err.status === 401 || err.code === "LLM_PASSWORD_REQUIRED") {
          if (snap.status === "unlocked" || snap.status === "locked") {
            expireLlmToken(err.message || "访问令牌已过期或未解锁，请重新输入密码或限时令牌解锁。");
          }
          return "password_required";
        }
        if (err.status === 403 && err.code === "LLM_DISABLED") {
          lockLlmAccess(null);
          void onRefreshProvider();
          return "disabled";
        }
      }
      return "other";
    },
    [onRefreshProvider]
  );

  const markTokenExpiredFromJob = useCallback(
    (message?: string | null) => {
      expireLlmToken(message || "访问令牌已过期或未解锁，请重新输入密码或限时令牌解锁。");
      onAnnounce("模型访问需要重新输入密码或限时令牌解锁");
    },
    [onAnnounce]
  );

  return {
    llmAccess,
    llmDisabled,
    llmRequiresPassword,
    llmUnlocked,
    llmLocked,
    authStatus: authSnapshot.status,
    authNotice: authSnapshot.notice,
    expiresAt: authSnapshot.expiresAt,
    unlockDialogOpen,
    unlockReason,
    openUnlockDialog,
    closeUnlockDialog,
    unlockWithPassword,
    relock,
    ensureLlmUnlocked,
    handleLlmApiError,
    markTokenExpiredFromJob,
  };
}
