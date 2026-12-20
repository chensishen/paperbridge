/**
 * In-memory-only LLM access token and per-tab model selection management.
 * - Token and selected model are kept strictly in module memory (never localStorage/sessionStorage/cookies).
 * - Password / admin-issued token credentials are never stored.
 * - Only model-related APIs should read and send this token via Authorization: Bearer.
 */

export type LlmAuthStatus = "locked" | "unlocked" | "expired";

export interface LlmAuthSnapshot {
  status: LlmAuthStatus;
  unlocked: boolean;
  expiresAt: number | null;
  notice: string | null;
}

export type ModelListStatus = "idle" | "loading" | "ready" | "error";

export interface LlmModelSnapshot {
  status: ModelListStatus;
  models: string[];
  defaultModel: string | null;
  selectedModel: string | null;
  error: string | null;
}

let inMemoryToken: string | null = null;
let inMemoryExpiresAt: number | null = null;
let authStatus: LlmAuthStatus = "locked";
let authNotice: string | null = null;
let expiryTimerId: number | null = null;
let authGeneration = 0;

let modelStatus: ModelListStatus = "idle";
let modelsList: string[] = [];
let defaultModel: string | null = null;
let selectedModel: string | null = null;
let modelError: string | null = null;

const listeners = new Set<() => void>();
const modelListeners = new Set<() => void>();

let cachedSnapshot: LlmAuthSnapshot = {
  status: "locked",
  unlocked: false,
  expiresAt: null,
  notice: null,
};

let cachedModelSnapshot: LlmModelSnapshot = {
  status: "idle",
  models: [],
  defaultModel: null,
  selectedModel: null,
  error: null,
};

export function isPrintableAsciiModelId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value &&
    /^[\x20-\x7E]+$/.test(value)
  );
}

function updateSnapshot(): void {
  const unlocked = Boolean(inMemoryToken) && authStatus === "unlocked";
  cachedSnapshot = {
    status: authStatus,
    unlocked,
    expiresAt: unlocked ? inMemoryExpiresAt : null,
    notice: authNotice,
  };
}

function updateModelSnapshot(): void {
  cachedModelSnapshot = {
    status: modelStatus,
    models: modelsList,
    defaultModel,
    selectedModel,
    error: modelError,
  };
}

function notifyListeners(): void {
  updateSnapshot();
  listeners.forEach((fn) => fn());
}

function notifyModelListeners(): void {
  updateModelSnapshot();
  modelListeners.forEach((fn) => fn());
}

function resetModelStateInternal(): boolean {
  const changed =
    modelStatus !== "idle" ||
    modelsList.length > 0 ||
    defaultModel !== null ||
    selectedModel !== null ||
    modelError !== null;
  modelStatus = "idle";
  modelsList = [];
  defaultModel = null;
  selectedModel = null;
  modelError = null;
  return changed;
}

function clearExpiryTimer(): void {
  if (expiryTimerId !== null && typeof window !== "undefined") {
    window.clearTimeout(expiryTimerId);
    expiryTimerId = null;
  }
}

export function getLlmAuthGeneration(): number {
  return authGeneration;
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

export function getLlmModelSnapshot(): LlmModelSnapshot {
  return cachedModelSnapshot;
}

export function subscribeLlmModels(listener: () => void): () => void {
  modelListeners.add(listener);
  return () => {
    modelListeners.delete(listener);
  };
}

export function getSelectedLlmModel(): string | null {
  return isPrintableAsciiModelId(selectedModel) ? selectedModel : null;
}

export function setSelectedLlmModel(modelId: string | null): void {
  if (modelId === null) {
    if (selectedModel !== null) {
      selectedModel = null;
      notifyModelListeners();
    }
    return;
  }
  if (!isPrintableAsciiModelId(modelId)) {
    return;
  }
  if (selectedModel !== modelId) {
    selectedModel = modelId;
    notifyModelListeners();
  }
}

export function setLlmModelsLoading(generation: number): boolean {
  if (generation !== authGeneration) return false;
  modelStatus = "loading";
  modelError = null;
  notifyModelListeners();
  return true;
}

export function setLlmModelsResult(
  models: string[],
  current: string | null,
  generation: number
): void {
  if (generation !== authGeneration) return;
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    if (isPrintableAsciiModelId(m) && !seen.has(m)) {
      seen.add(m);
      deduped.push(m);
    }
  }
  modelsList = deduped;
  defaultModel = isPrintableAsciiModelId(current) ? current : null;
  if (selectedModel && !seen.has(selectedModel)) {
    selectedModel = null;
  }
  modelStatus = "ready";
  modelError = null;
  notifyModelListeners();
}

export function setLlmModelsError(message: string, generation: number): void {
  if (generation !== authGeneration) return;
  modelStatus = "error";
  modelError = message;
  notifyModelListeners();
}

export function clearLlmModelState(): void {
  if (resetModelStateInternal()) {
    notifyModelListeners();
  }
}

export function setLlmToken(token: string, expiresInSeconds: number): void {
  clearExpiryTimer();
  authGeneration += 1;
  const safeSeconds = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600;
  inMemoryToken = token;
  inMemoryExpiresAt = Date.now() + safeSeconds * 1000;
  authStatus = "unlocked";
  authNotice = null;
  const modelChanged = resetModelStateInternal();

  if (typeof window !== "undefined") {
    const delayMs = Math.max(100, Math.min(safeSeconds * 1000, 2_147_483_647));
    expiryTimerId = window.setTimeout(() => {
      expireLlmToken(undefined, token);
    }, delayMs);
  }
  if (modelChanged) notifyModelListeners();
  notifyListeners();
}

export function expireLlmToken(customNotice?: string, expectedToken?: string): void {
  if (expectedToken !== undefined && expectedToken !== inMemoryToken) {
    return;
  }
  clearExpiryTimer();
  authGeneration += 1;
  inMemoryToken = null;
  inMemoryExpiresAt = null;
  authStatus = "expired";
  authNotice = customNotice ?? "访问令牌已过期，请重新输入密码或限时令牌解锁。";
  const modelChanged = resetModelStateInternal();
  if (modelChanged) notifyModelListeners();
  notifyListeners();
}

export function lockLlmAccess(notice?: string | null): void {
  clearExpiryTimer();
  authGeneration += 1;
  inMemoryToken = null;
  inMemoryExpiresAt = null;
  authStatus = "locked";
  authNotice = notice ?? null;
  const modelChanged = resetModelStateInternal();
  if (modelChanged) notifyModelListeners();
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
