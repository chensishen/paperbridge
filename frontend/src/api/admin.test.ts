import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminLoginApi,
  adminLogoutApi,
  clearAdminSession,
  createAdminTokenApi,
  getAdminAuthSnapshot,
  getAdminToken,
  listAdminTokensApi,
  resetSharedPasswordApi,
  revokeAdminTokenApi,
  revokeAllAdminTokensApi,
  setAdminSession,
} from "./admin";
import { getLlmAuthSnapshot, getLlmToken, lockLlmAccess, setLlmToken } from "./llmAuth";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("In-memory admin token and strict admin API client", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearAdminSession(null);
    lockLlmAccess(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    clearAdminSession(null);
    lockLlmAccess(null);
  });

  it("keeps admin token strictly in memory, expires on TTL, and stays independent from LLM token", () => {
    vi.useFakeTimers();

    setLlmToken("ordinary-llm-token", 300);
    setAdminSession("admin-mem-token", 15, "admin");

    expect(getAdminToken()).toBe("admin-mem-token");
    expect(getAdminAuthSnapshot()).toMatchObject({
      status: "authenticated",
      authenticated: true,
      username: "admin",
      notice: null,
    });
    expect(getLlmToken()).toBe("ordinary-llm-token");
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    vi.advanceTimersByTime(15_001);
    expect(getAdminToken()).toBeNull();
    expect(getAdminAuthSnapshot().status).toBe("expired");
    expect(getAdminAuthSnapshot().authenticated).toBe(false);
    // Ordinary LLM token remains untouched
    expect(getLlmToken()).toBe("ordinary-llm-token");
    expect(getLlmAuthSnapshot().unlocked).toBe(true);
  });

  it("logs in via /api/admin/login without Bearer, uses VITE_API_BASE_URL, and sends Bearer to fixed admin APIs", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com/");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.example.com/api/admin/login") {
        return jsonResp({ token: "adm-tok-1", expires_in: 3600, username: "rootadmin" });
      }
      if (url === "https://api.example.com/api/admin/tokens") {
        return jsonResp({
          items: [
            {
              id: "tok-1",
              name: "rootadmin",
              kind: "admin",
              issued_at: 1700000000,
              expires_at: 1700003600,
              current: true,
            },
          ],
        });
      }
      return new Response(null, { status: 204 });
    });

    const loginRes = await adminLoginApi("rootadmin", "demo-admin-pass");
    expect(loginRes).toEqual({ token: "adm-tok-1", expires_in: 3600, username: "rootadmin" });
    expect(getAdminToken()).toBe("adm-tok-1");
    expect(getAdminAuthSnapshot().username).toBe("rootadmin");

    const loginHeaders = new Headers(fetchSpy.mock.calls[0][1]?.headers);
    expect(loginHeaders.get("Authorization")).toBeNull();

    const items = await listAdminTokensApi();
    expect(items).toHaveLength(1);
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://api.example.com/api/admin/tokens",
      expect.objectContaining({ method: "GET", redirect: "error", cache: "no-store" })
    );
    expect(new Headers(fetchSpy.mock.calls[1][1]?.headers).get("Authorization")).toBe(
      "Bearer adm-tok-1"
    );

    await createAdminTokenApi({ name: "lab-user", ttl_seconds: 900 });
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://api.example.com/api/admin/tokens",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ name: "lab-user", ttl_seconds: 900 }),
      })
    );

    await revokeAdminTokenApi("tok-2");
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://api.example.com/api/admin/tokens/tok-2",
      expect.objectContaining({ method: "DELETE" })
    );

    await revokeAllAdminTokensApi();
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://api.example.com/api/admin/tokens",
      expect.objectContaining({ method: "DELETE" })
    );

    await resetSharedPasswordApi("007890");
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://api.example.com/api/admin/password",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ new_password: "007890" }),
      })
    );

    await adminLogoutApi();
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://api.example.com/api/admin/logout",
      expect.objectContaining({ method: "POST" })
    );
    expect(getAdminToken()).toBeNull();
    expect(getAdminAuthSnapshot().status).toBe("logged_out");
  });

  it("expires admin session on 401 from admin endpoints, but keeps session on 403 from PUT /api/admin/password", async () => {
    setAdminSession("adm-tok-live", 3600, "admin");

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResp({ error: { code: "PASSWORD_MANAGEMENT_DISABLED", message: "未开启改密开关" } }, 403)
      )
      .mockResolvedValueOnce(
        jsonResp({ error: { code: "ADMIN_AUTH_REQUIRED", message: "管理员会话已失效" } }, 401)
      );

    await expect(resetSharedPasswordApi("new-pass-1")).rejects.toThrow("未开启改密开关");
    expect(getAdminToken()).toBe("adm-tok-live");
    expect(getAdminAuthSnapshot().authenticated).toBe(true);

    await expect(listAdminTokensApi()).rejects.toThrow("管理员会话已失效");
    expect(getAdminToken()).toBeNull();
    expect(getAdminAuthSnapshot().status).toBe("expired");
    expect(getAdminAuthSnapshot().notice).toBe("管理员会话已失效");
  });

  it("never sends admin token when unauthenticated and rejects empty token ID", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(listAdminTokensApi()).rejects.toThrow("管理员会话未登录或已过期");
    expect(fetchSpy).not.toHaveBeenCalled();

    setAdminSession("adm-tok-live", 3600, "admin");
    await expect(revokeAdminTokenApi("   ")).rejects.toThrow("令牌 ID 不能为空");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("clears local auth and shows a notice if server-side logout is unconfirmed", async () => {
    setAdminSession("virtual-admin-session", 3600, "admin");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("network down"));

    await adminLogoutApi();

    expect(getAdminToken()).toBeNull();
    expect(getAdminAuthSnapshot().notice).toContain("服务端未确认撤销会话");
  });

  it("expires the requesting session on a non-JSON 401 without exposing the response body", async () => {
    setAdminSession("virtual-admin-session", 3600, "admin");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("upstream body", { status: 401 }));

    await expect(listAdminTokensApi()).rejects.toMatchObject({ status: 401 });

    expect(getAdminToken()).toBeNull();
    expect(getAdminAuthSnapshot().notice).toContain("会话已失效或已过期");
  });
});
