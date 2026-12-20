/**
 * In-memory-only Admin authentication & token management API client.
 * - Admin token is stored strictly in module memory (never localStorage/sessionStorage/cookies).
 * - Independent from ordinary LLM access tokens in llmAuth.ts.
 * - Admin Bearer tokens are only sent to fixed /api/admin/* endpoints on the validated API origin.
 */

import { ApiErrorShape, ApiRequestError, ProviderSettings } from "./client";
import { assertSameApiTarget, buildApiUrl, getExpectedApiOrigin } from "./url";

export type ProviderSettingsWithAdmin = ProviderSettings & {
  admin_enabled?: boolean;
};

export type AdminAuthStatus = "logged_out" | "authenticated" | "expired";

export interface AdminAuthSnapshot {
  status: AdminAuthStatus;
  authenticated: boolean;
  username: string | null;
  expiresAt: number | null;
  notice: string | null;
}

export interface AdminLoginResponse {
  token: string;
  expires_in: number;
  username: string;
}

export type AdminTokenKind = "session" | "issued" | "admin";

export interface AdminTokenItem {
  id: string;
  name: string;
  kind: AdminTokenKind;
  issued_at: number;
  expires_at: number;
  current: boolean;
}

export interface CreateAdminTokenResponse {
  token: string;
  expires_in: number;
}

let inMemoryAdminToken: string | null = null;
let inMemoryAdminExpiresAt: number | null = null;
let inMemoryAdminUsername: string | null = null;
let adminAuthStatus: AdminAuthStatus = "logged_out";
let adminAuthNotice: string | null = null;
let adminExpiryTimerId: number | null = null;

const listeners = new Set<() => void>();

let cachedSnapshot: AdminAuthSnapshot = {
  status: "logged_out",
  authenticated: false,
  username: null,
  expiresAt: null,
  notice: null,
};

function updateSnapshot(): void {
  const authenticated = Boolean(inMemoryAdminToken) && adminAuthStatus === "authenticated";
  cachedSnapshot = {
    status: adminAuthStatus,
    authenticated,
    username: authenticated ? inMemoryAdminUsername : null,
    expiresAt: authenticated ? inMemoryAdminExpiresAt : null,
    notice: adminAuthNotice,
  };
}

function notifyListeners(): void {
  updateSnapshot();
  listeners.forEach((fn) => fn());
}

function clearExpiryTimer(): void {
  if (adminExpiryTimerId !== null && typeof window !== "undefined") {
    window.clearTimeout(adminExpiryTimerId);
    adminExpiryTimerId = null;
  }
}

export function getAdminAuthSnapshot(): AdminAuthSnapshot {
  if (
    inMemoryAdminToken &&
    inMemoryAdminExpiresAt !== null &&
    Date.now() >= inMemoryAdminExpiresAt
  ) {
    expireAdminSession();
  }
  return cachedSnapshot;
}

export function subscribeAdminAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setAdminSession(token: string, expiresInSeconds: number, username: string): void {
  clearExpiryTimer();
  const safeSeconds =
    Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600;
  inMemoryAdminToken = token;
  inMemoryAdminExpiresAt = Date.now() + safeSeconds * 1000;
  inMemoryAdminUsername = username;
  adminAuthStatus = "authenticated";
  adminAuthNotice = null;

  if (typeof window !== "undefined") {
    const delayMs = Math.max(100, Math.min(safeSeconds * 1000, 2_147_483_647));
    adminExpiryTimerId = window.setTimeout(() => {
      expireAdminSession();
    }, delayMs);
  }
  notifyListeners();
}

export function expireAdminSession(customNotice?: string): void {
  clearExpiryTimer();
  inMemoryAdminToken = null;
  inMemoryAdminExpiresAt = null;
  inMemoryAdminUsername = null;
  adminAuthStatus = "expired";
  adminAuthNotice = customNotice ?? "管理员会话已过期，请重新登录。";
  notifyListeners();
}

export function clearAdminSession(notice?: string | null): void {
  clearExpiryTimer();
  inMemoryAdminToken = null;
  inMemoryAdminExpiresAt = null;
  inMemoryAdminUsername = null;
  adminAuthStatus = "logged_out";
  adminAuthNotice = notice ?? null;
  notifyListeners();
}

export function getAdminToken(): string | null {
  if (!inMemoryAdminToken) {
    return null;
  }
  if (inMemoryAdminExpiresAt !== null && Date.now() >= inMemoryAdminExpiresAt) {
    expireAdminSession();
    return null;
  }
  return inMemoryAdminToken;
}

const FIXED_ADMIN_PATHS: ReadonlyArray<(pathname: string) => boolean> = [
  (p) => p === "/api/admin/login",
  (p) => p === "/api/admin/logout",
  (p) => p === "/api/admin/tokens",
  (p) => /^\/api\/admin\/tokens\/[^/?#]+$/.test(p),
  (p) => p === "/api/admin/password",
];

function assertFixedAdminEndpoint(resolvedUrl: string): void {
  assertSameApiTarget(resolvedUrl);
  const parsed = new URL(resolvedUrl, getExpectedApiOrigin());
  if (!FIXED_ADMIN_PATHS.some((matcher) => matcher(parsed.pathname))) {
    throw new Error(`禁止向非固定管理员接口发送管理员请求: ${parsed.pathname}`);
  }
}

async function adminFetch<T>(
  path: string,
  init?: RequestInit,
  options?: { requireAdminAuth?: boolean }
): Promise<T> {
  const requireAdminAuth = options?.requireAdminAuth ?? true;
  const resolvedUrl = buildApiUrl(path);
  assertFixedAdminEndpoint(resolvedUrl);

  const token = requireAdminAuth ? getAdminToken() : null;
  const headers = new Headers(init?.headers);
  if (requireAdminAuth) {
    if (!token) {
      const msg = "管理员会话未登录或已过期，请重新登录。";
      expireAdminSession(msg);
      throw new ApiRequestError(401, {
        code: "ADMIN_AUTH_REQUIRED",
        message: msg,
      });
    }
    headers.set("Authorization", `Bearer ${token}`);
  }

  const resp = await fetch(resolvedUrl, { ...init, headers, redirect: "error", cache: "no-store" });
  if (resp.status === 204) {
    return undefined as T;
  }

  if (!resp.ok) {
    const data: unknown = resp.headers.get("content-type")?.includes("application/json")
      ? await resp.json().catch(() => null)
      : null;
    const errObj = (data as { error?: ApiErrorShape })?.error ?? {
      code: "HTTP_ERROR",
      message: `请求失败（状态码 ${resp.status}）`,
    };
    if (token && token === inMemoryAdminToken && resp.status === 401) {
      const message = (data as { error?: ApiErrorShape } | null)?.error?.message;
      expireAdminSession(message || "管理员会话已失效或已过期，请重新登录。");
    }
    throw new ApiRequestError(resp.status, errObj);
  }

  return (await resp.json()) as T;
}

export async function adminLoginApi(
  username: string,
  password: string
): Promise<AdminLoginResponse> {
  const res = await adminFetch<AdminLoginResponse>(
    "/api/admin/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    },
    { requireAdminAuth: false }
  );
  setAdminSession(res.token, res.expires_in, res.username || username);
  return res;
}

export async function adminLogoutApi(): Promise<void> {
  const token = getAdminToken();
  if (!token) return;
  let notice: string | null = null;
  try {
    await adminFetch<void>("/api/admin/logout", { method: "POST" });
  } catch (err) {
    if (!(err instanceof ApiRequestError && err.status === 401)) {
      notice = "本页已退出登录。服务端未确认撤销会话，请重新登录并检查令牌列表。";
    }
  } finally {
    if (inMemoryAdminToken === token) clearAdminSession(notice);
  }
}

export async function listAdminTokensApi(): Promise<AdminTokenItem[]> {
  const res = await adminFetch<{ items: AdminTokenItem[] }>(
    "/api/admin/tokens",
    { method: "GET" },
    { requireAdminAuth: true }
  );
  return Array.isArray(res.items) ? res.items : [];
}

export async function createAdminTokenApi(payload: {
  name: string;
  ttl_seconds: number;
}): Promise<CreateAdminTokenResponse> {
  return adminFetch<CreateAdminTokenResponse>(
    "/api/admin/tokens",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    { requireAdminAuth: true }
  );
}

export async function revokeAdminTokenApi(tokenId: string): Promise<void> {
  const trimmedId = tokenId.trim();
  if (!trimmedId) {
    throw new Error("令牌 ID 不能为空");
  }
  await adminFetch<void>(
    `/api/admin/tokens/${encodeURIComponent(trimmedId)}`,
    { method: "DELETE" },
    { requireAdminAuth: true }
  );
}

export async function revokeAllAdminTokensApi(): Promise<void> {
  await adminFetch<void>("/api/admin/tokens", { method: "DELETE" }, { requireAdminAuth: true });
}

export async function resetSharedPasswordApi(newPassword: string): Promise<void> {
  await adminFetch<void>(
    "/api/admin/password",
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ new_password: newPassword }),
    },
    { requireAdminAuth: true }
  );
}
