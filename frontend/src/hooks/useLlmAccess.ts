import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ApiRequestError,
  LlmAccessMode,
  ProviderSettings,
  unlockLlmApi,
} from "../api/client";
import {
  expireLlmToken,
  getLlmAuthSnapshot,
  getLlmToken,
  LlmAuthStatus,
  lockLlmAccess,
  setLlmToken,
  subscribeLlmAuth,
} from "../api/llmAuth";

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
      return err.message || "访问密码错误，请重新输入。";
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

  // Announce when an active session expires on timer
  const prevStatusRef = useRef<LlmAuthStatus>(authSnapshot.status);
  useEffect(() => {
    if (prevStatusRef.current === "unlocked" && authSnapshot.status === "expired") {
      onAnnounce("模型访问解锁已过期，请重新输入密码解锁。");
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
    async (password: string) => {
      try {
        const res = await unlockLlmApi(password);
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
    lockLlmAccess(null);
    onAnnounce("已重新锁定模型访问");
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
        if (err.status === 401 || err.code === "LLM_PASSWORD_REQUIRED") {
          expireLlmToken(err.message || "访问令牌已过期或未解锁，请重新输入密码解锁。");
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
      expireLlmToken(message || "访问令牌已过期或未解锁，请重新输入密码解锁。");
      onAnnounce("模型访问需要重新输入密码解锁");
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
