/**
 * Centralized API base URL resolution, pure HTTP(S) origin validation, and endpoint URL builder.
 * Supports same-origin deployment (default empty) and static frontend + remote FastAPI
 * deployment via VITE_API_BASE_URL (pure http(s) origin, e.g. "https://api.example.com").
 */

export function normalizeApiBaseUrl(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";

  const withoutTrailingSlashes = trimmed.replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `Invalid VITE_API_BASE_URL "${trimmed}": must be a pure http(s) origin without path, query, hash, or credentials.`
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid VITE_API_BASE_URL "${trimmed}": protocol must be http or https.`
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(
      `Invalid VITE_API_BASE_URL "${trimmed}": credentials are not allowed in origin.`
    );
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error(
      `Invalid VITE_API_BASE_URL "${trimmed}": query string and hash are not allowed in origin.`
    );
  }
  if ((parsed.pathname !== "/" && parsed.pathname !== "") || withoutTrailingSlashes !== parsed.origin) {
    throw new Error(
      `Invalid VITE_API_BASE_URL "${trimmed}": must be a pure origin without path.`
    );
  }

  return parsed.origin;
}

export function getApiBaseUrl(): string {
  return normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL);
}

export function getExpectedApiOrigin(baseUrlOverride?: string): string {
  const base =
    baseUrlOverride !== undefined ? normalizeApiBaseUrl(baseUrlOverride) : getApiBaseUrl();
  if (base) return base;
  if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
    return window.location.origin;
  }
  return "http://localhost";
}

export function assertSameApiTarget(urlStr: string, baseUrlOverride?: string): void {
  const trimmed = urlStr.trim();
  if (trimmed.startsWith("//")) {
    throw new Error(`禁止请求协议相对外部 URL: ${urlStr}`);
  }
  const expectedOrigin = getExpectedApiOrigin(baseUrlOverride);
  let parsed: URL;
  try {
    parsed = new URL(trimmed, expectedOrigin);
  } catch {
    throw new Error(`非法请求 URL: ${urlStr}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`禁止非 HTTP(S) 请求 URL: ${urlStr}`);
  }
  if (parsed.origin !== expectedOrigin) {
    throw new Error(`禁止向外部 URL 发送请求或模型访问令牌: ${parsed.origin}`);
  }
  if (!parsed.pathname.startsWith("/api/")) {
    throw new Error(`禁止向非 /api/ 路径发送模型访问令牌: ${parsed.pathname}`);
  }
}

export function buildApiUrl(path: string, baseUrlOverride?: string): string {
  const trimmed = path.trim();
  if (trimmed.startsWith("//")) {
    throw new Error(`Invalid relative API path "${path}"`);
  }
  const base =
    baseUrlOverride !== undefined ? normalizeApiBaseUrl(baseUrlOverride) : getApiBaseUrl();

  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    const parsed = new URL(trimmed);
    const expectedOrigin = getExpectedApiOrigin(base);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.origin !== expectedOrigin
    ) {
      throw new Error(`禁止使用外部 URL 作为 API 目标: ${parsed.origin}`);
    }
    return trimmed;
  }

  const normalizedPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function getHealthUrl(baseUrlOverride?: string): string {
  return buildApiUrl("/api/health", baseUrlOverride);
}

export function getPaperFileUrl(paperId: string, baseUrlOverride?: string): string {
  return buildApiUrl(`/api/papers/${paperId}/file`, baseUrlOverride);
}
