/**
 * In-memory-only LLM access token management.
 * - Token is kept strictly in module memory (never localStorage/sessionStorage/cookies).
 * - Password is never stored.
 * - Only model-related APIs should read and send this token via Authorization: Bearer.
 */

export type LlmAuthStatus = "locked" | "unlocked" | "expired";

export interface LlmAuthSnapshot {
  status: LlmAuthStatus;
  unlocked: boolean;
  expiresAt: number | null;
  notice: string | null;
}

let inMemoryToken: string | null = null;
let inMemoryExpiresAt: number | null = null;
let authStatus: LlmAuthStatus = "locked";
let authNotice: string | null = null;
let expiryTimerId: number | null = null;

const listeners = new Set<() => void>();

let cachedSnapshot: LlmAuthSnapshot = {
  status: "locked",
  unlocked: false,
  expiresAt: null,
  notice: null,
};

function updateSnapshot(): void {
  const unlocked = Boolean(inMemoryToken) && authStatus === "unlocked";
  cachedSnapshot = {
    status: authStatus,
    unlocked,
    expiresAt: unlocked ? inMemoryExpiresAt : null,
    notice: authNotice,
  };
}

function notifyListeners(): void {
  updateSnapshot();
  listeners.forEach((fn) => fn());
}

function clearExpiryTimer(): void {
  if (expiryTimerId !== null && typeof window !== "undefined") {
    window.clearTimeout(expiryTimerId);
    expiryTimerId = null;
  }
}

export function getLlmAuthSnapshot(): LlmAuthSnapshot {
  if (inMemoryToken && inMemoryExpiresAt !== null && Date.now() >= inMemoryExpiresAt) {
    expireLlmToken();
  }
  return cachedSnapshot;
}

export function subscribeLlmAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setLlmToken(token: string, expiresInSeconds: number): void {
  clearExpiryTimer();
  const safeSeconds = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600;
  inMemoryToken = token;
  inMemoryExpiresAt = Date.now() + safeSeconds * 1000;
  authStatus = "unlocked";
  authNotice = null;

  if (typeof window !== "undefined") {
    const delayMs = Math.max(100, Math.min(safeSeconds * 1000, 2_147_483_647));
    expiryTimerId = window.setTimeout(() => {
      expireLlmToken();
    }, delayMs);
  }
  notifyListeners();
}

export function expireLlmToken(customNotice?: string): void {
  clearExpiryTimer();
  inMemoryToken = null;
  inMemoryExpiresAt = null;
  authStatus = "expired";
  authNotice = customNotice ?? "访问令牌已过期，请重新输入密码解锁。";
  notifyListeners();
}

export function lockLlmAccess(notice?: string | null): void {
  clearExpiryTimer();
  inMemoryToken = null;
  inMemoryExpiresAt = null;
  authStatus = "locked";
  authNotice = notice ?? null;
  notifyListeners();
}

export function getLlmToken(): string | null {
  if (!inMemoryToken) {
    return null;
  }
  if (inMemoryExpiresAt !== null && Date.now() >= inMemoryExpiresAt) {
    expireLlmToken();
    return null;
  }
  return inMemoryToken;
}
