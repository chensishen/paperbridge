import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AdminTokenItem,
  clearAdminSession,
  getAdminAuthSnapshot,
  getAdminToken,
  setAdminSession,
} from "../api/admin";
import { getLlmAuthSnapshot, getLlmToken, lockLlmAccess, setLlmToken } from "../api/llmAuth";
import { App } from "../App";
import {
  AdminPage,
  formatDurationSeconds,
  validateAdminResetPasswordForm,
  validateIssueTokenForm,
} from "./AdminPage";

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: () => ({
    promise: new Promise(() => undefined),
    destroy: async () => undefined,
  }),
  TextLayer: class {},
}));

const MOCK_PAPER = {
  id: "paper-1",
  title: "Test Paper",
  file_sha256: "abc",
  page_count: 3,
  size_bytes: 1024,
  is_current: true,
  file_missing: false,
  created_at: "2026-01-01T00:00:00Z",
};

const MOCK_CHAPTERS = [
  {
    id: "ch-1",
    parent_id: null,
    title: "1 Introduction",
    level: 1,
    ord: 1,
    page_start: 1,
    page_end: 3,
    source: "outline",
  },
];

const MOCK_PARAGRAPHS = [
  {
    id: "para-1",
    ord: 1,
    page: 1,
    chapter_id: "ch-1",
    kind: "body",
    has_formula: false,
    text: "Sample paragraph",
    bboxes: [[50, 100, 300, 130, 1]],
  },
];

const MOCK_SCOPES = {
  selection: { available: false, reason: "请先在原文中选择文本", paragraph_count: 0, char_count: 0, label: null },
  chapter: { available: true, reason: null, paragraph_count: 1, char_count: 16, label: "当前章节：1 Introduction" },
  paper: { available: true, reason: null, paragraph_count: 1, char_count: 16, label: "全文" },
  provider: { ready: true, reason: null },
};

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface MockAdminServerOptions {
  adminEnabled?: boolean;
  passwordManagement?: boolean;
  initialTokens?: AdminTokenItem[];
  onLogin?: (body: { username: string; password: string }) => Response | Promise<Response>;
  onListTokens?: () => Response | Promise<Response>;
  onCreateToken?: (body: { name: string; ttl_seconds: number }) => Response | Promise<Response>;
  onDeleteToken?: (id: string) => Response | Promise<Response>;
  onDeleteAllTokens?: () => Response | Promise<Response>;
  onResetPassword?: (body: { new_password: string }) => Response | Promise<Response>;
  onLogout?: () => Response | Promise<Response>;
}

function setupMockAdminServer(options?: MockAdminServerOptions) {
  const adminEnabled = options?.adminEnabled ?? true;
  const passwordManagement = options?.passwordManagement ?? false;
  const nowSec = Math.floor(Date.now() / 1000);
  let tokens: AdminTokenItem[] = options?.initialTokens ?? [
    {
      id: "adm-current",
      name: "admin",
      kind: "admin",
      issued_at: nowSec - 120,
      expires_at: nowSec + 3480,
      current: true,
    },
    {
      id: "llm-sess-1",
      name: "浏览器会话",
      kind: "session",
      issued_at: nowSec - 60,
      expires_at: nowSec + 1800,
      current: false,
    },
    {
      id: "llm-issued-1",
      name: "助教临时访问",
      kind: "issued",
      issued_at: nowSec - 30,
      expires_at: nowSec + 7200,
      current: false,
    },
  ];

  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.endsWith("/api/papers/current")) {
      return jsonResp({ paper: MOCK_PAPER, chapters: MOCK_CHAPTERS });
    }
    if (url.endsWith("/api/papers")) {
      return jsonResp({ papers: [MOCK_PAPER] });
    }
    if (url.endsWith("/api/papers/paper-1/paragraphs")) {
      return jsonResp({ paragraphs: MOCK_PARAGRAPHS });
    }
    if (url.endsWith("/api/papers/paper-1/notes")) {
      return jsonResp({ notes: [] });
    }
    if (url.endsWith("/api/papers/paper-1/answers")) {
      return jsonResp({ answers: [] });
    }
    if (url.includes("/api/papers/paper-1/scopes")) {
      return jsonResp(MOCK_SCOPES);
    }
    if (url.endsWith("/api/deletions")) {
      return jsonResp({ deletions: [] });
    }
    if (url.endsWith("/api/settings/provider")) {
      return jsonResp({
        name: "openai_compat",
        api_format: "chat_completions",
        is_cloud: true,
        model: "group/auto-dfmodel",
        configured: true,
        consent: null,
        confirm_chars: 50000,
        llm_access: "password",
        password_management: passwordManagement,
        admin_enabled: adminEnabled,
      });
    }

    if (url.endsWith("/api/admin/login") && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        username: string;
        password: string;
      };
      if (options?.onLogin) return options.onLogin(body);
      return jsonResp({ token: "adm-session-tok-1", expires_in: 3600, username: body.username });
    }

    if (url.endsWith("/api/admin/logout") && method === "POST") {
      if (options?.onLogout) return options.onLogout();
      return new Response(null, { status: 204 });
    }

    if (url.endsWith("/api/admin/tokens") && method === "GET") {
      if (options?.onListTokens) return options.onListTokens();
      return jsonResp({ items: tokens });
    }

    if (url.endsWith("/api/admin/tokens") && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        name: string;
        ttl_seconds: number;
      };
      if (options?.onCreateToken) return options.onCreateToken(body);
      const tNow = Math.floor(Date.now() / 1000);
      tokens = [
        ...tokens,
        {
          id: "llm-issued-new",
          name: body.name,
          kind: "issued",
          issued_at: tNow,
          expires_at: tNow + body.ttl_seconds,
          current: false,
        },
      ];
      return jsonResp({ token: "pbllm_virtual_one_time_token", expires_in: body.ttl_seconds });
    }

    if (url.endsWith("/api/admin/tokens") && method === "DELETE") {
      if (options?.onDeleteAllTokens) return options.onDeleteAllTokens();
      tokens = tokens.filter((t) => t.current);
      return new Response(null, { status: 204 });
    }

    if (url.includes("/api/admin/tokens/") && method === "DELETE") {
      const id = decodeURIComponent(url.split("/api/admin/tokens/")[1] ?? "");
      if (options?.onDeleteToken) return options.onDeleteToken(id);
      tokens = tokens.filter((t) => t.id !== id);
      return new Response(null, { status: 204 });
    }

    if (url.endsWith("/api/admin/password") && method === "PUT") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { new_password: string };
      if (options?.onResetPassword) return options.onResetPassword(body);
      tokens = tokens.filter((t) => t.kind === "admin");
      return new Response(null, { status: 204 });
    }

    return jsonResp({});
  });

  return { fetchSpy };
}

describe("#/admin independent management page and routing", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearAdminSession(null);
    lockLlmAccess(null);
    window.location.hash = "";
    Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: 1280 });
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearAdminSession(null);
    lockLlmAccess(null);
    window.location.hash = "";
  });

  it("supports direct #/admin route, preserves reader progress on return/back/forward, and disables shortcuts on #/admin", async () => {
    setupMockAdminServer({ adminEnabled: true });
    window.location.hash = "#/admin";

    render(<App />);

    const adminPage = await screen.findByTestId("pb-admin-page");
    expect(adminPage).toBeVisible();
    expect(screen.getByTestId("pb-brand-logo")).toHaveAttribute("src", "/paperbridge.svg");
    expect(screen.getByRole("heading", { level: 1, name: "管理员登录" })).toBeInTheDocument();
    // Direct entry does not mount reader shell yet
    expect(screen.queryByTestId("pb-reader-shell")).toBeNull();

    // Return to reader without full page reload
    fireEvent.click(screen.getByTestId("pb-admin-back-link"));
    await waitFor(() => {
      expect(window.location.hash).toBe("#/");
      expect(screen.queryByTestId("pb-admin-page")).toBeNull();
      expect(screen.getByTestId("pb-reader-shell")).toBeVisible();
    });

    // Type an unsent question draft in reader
    const askInput = await screen.findByTestId("pb-ask-input");
    fireEvent.change(askInput, { target: { value: "Preserve reader state across #/admin" } });

    // Navigate to #/admin via hashchange
    window.location.hash = "#/admin";
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    await waitFor(() => {
      expect(screen.getByTestId("pb-admin-page")).toBeVisible();
      expect(screen.getByTestId("pb-reader-shell")).not.toBeVisible();
    });

    // Pressing '/' shortcut on #/admin must not steal focus to reader search input
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).not.toBe(screen.getByTestId("pb-search-input"));

    // Browser back (popstate/hashchange) restores reader with draft intact
    window.location.hash = "#/";
    window.dispatchEvent(new PopStateEvent("popstate"));

    await waitFor(() => {
      expect(screen.queryByTestId("pb-admin-page")).toBeNull();
      expect(screen.getByTestId("pb-reader-shell")).toBeVisible();
    });
    expect(screen.getByTestId("pb-ask-input")).toHaveValue("Preserve reader state across #/admin");
  });

  it("guides old #/password route to #/admin when admin_enabled is true", async () => {
    setupMockAdminServer({ adminEnabled: true, passwordManagement: false });
    window.location.hash = "#/password";

    render(<App />);

    const redirectPage = await screen.findByTestId("pb-admin-redirect-page");
    expect(redirectPage).toBeVisible();
    expect(screen.queryByTestId("pb-password-page")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: /管理员后台/ })).toBeInTheDocument();

    const gotoLink = screen.getByTestId("pb-admin-goto-link");
    expect(gotoLink).toHaveAttribute("href", "#/admin");
    fireEvent.click(gotoLink);

    await waitFor(() => {
      expect(window.location.hash).toBe("#/admin");
      expect(screen.getByTestId("pb-admin-page")).toBeVisible();
    });
  });

  it("keeps legacy #/password page when admin_enabled is false", async () => {
    setupMockAdminServer({ adminEnabled: false, passwordManagement: true });
    window.location.hash = "#/password";

    render(<App />);

    const pwdPage = await screen.findByTestId("pb-password-page");
    expect(pwdPage).toBeVisible();
    expect(screen.queryByTestId("pb-admin-redirect-page")).toBeNull();
  });

  it("shows disabled state on #/admin when admin_enabled is false and supports provider error recovery", async () => {
    const refreshSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        name: "mock",
        api_format: "mock",
        is_cloud: false,
        model: null,
        configured: true,
        consent: null,
        confirm_chars: 50000,
        llm_access: "password" as const,
        password_management: true,
        admin_enabled: false,
      });

    const { rerender } = render(
      <AdminPage
        providerSettings={null}
        onRefreshProvider={refreshSpy}
        onBackToReader={vi.fn()}
      />
    );

    expect(await screen.findByTestId("pb-admin-provider-error")).toHaveTextContent("无法获取服务端配置状态");
    fireEvent.click(screen.getByTestId("pb-admin-retry-status-btn"));
    await waitFor(() => {
      expect(refreshSpy).toHaveBeenCalledTimes(2);
    });

    // Re-render with loaded disabled providerSettings
    rerender(
      <AdminPage
        providerSettings={{
          name: "mock",
          api_format: "mock",
          is_cloud: false,
          model: null,
          configured: true,
          consent: null,
          confirm_chars: 50000,
          llm_access: "password",
          password_management: true,
          admin_enabled: false,
        }}
        onRefreshProvider={refreshSpy}
        onBackToReader={vi.fn()}
      />
    );

    expect(await screen.findByTestId("pb-admin-disabled-banner")).toHaveTextContent(
      "当前实例未启用独立管理员后台"
    );
    expect(screen.getByTestId("pb-admin-status-pill")).toHaveTextContent("未启用");
    expect(screen.getByTestId("pb-admin-username-input")).toBeDisabled();
    expect(screen.getByTestId("pb-admin-password-input")).toBeDisabled();
    expect(screen.getByTestId("pb-admin-login-btn")).toBeDisabled();
    expect(screen.getByTestId("pb-admin-legacy-password-link")).toHaveAttribute("href", "#/password");
  });

  it("handles admin login errors, logs in strictly in memory, renders tokens, prevents self-revoke, and supports issuing + copying", async () => {
    let loginAttempt = 0;
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    setupMockAdminServer({
      adminEnabled: true,
      onLogin: (body) => {
        loginAttempt += 1;
        if (loginAttempt === 1) {
          return jsonResp({ error: { code: "INVALID_ADMIN", message: "管理员账号或密码错误" } }, 401);
        }
        if (loginAttempt === 2) {
          return jsonResp(
            { error: { code: "RATE_LIMITED", message: "登录尝试过于频繁", details: { retry_after: 30 } } },
            429
          );
        }
        return jsonResp({ token: "adm-tok-xyz", expires_in: 3600, username: body.username });
      },
    });

    window.location.hash = "#/admin";
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("pb-admin-password-input")).not.toBeDisabled();
    });

    const pwdInput = screen.getByTestId("pb-admin-password-input") as HTMLInputElement;
    expect(pwdInput.type).toBe("password");
    fireEvent.click(screen.getByTestId("pb-admin-password-toggle"));
    expect(pwdInput.type).toBe("text");

    // Empty password validation
    fireEvent.click(screen.getByTestId("pb-admin-login-btn"));
    expect(await screen.findByTestId("pb-admin-login-error")).toHaveTextContent("请输入管理员密码");

    // 401 error
    fireEvent.change(pwdInput, { target: { value: "wrong-admin-pass" } });
    fireEvent.click(screen.getByTestId("pb-admin-login-btn"));
    expect(await screen.findByTestId("pb-admin-login-error")).toHaveTextContent("管理员账号或密码错误");

    // 429 error
    fireEvent.click(screen.getByTestId("pb-admin-login-btn"));
    expect(await screen.findByTestId("pb-admin-login-error")).toHaveTextContent("30 秒");

    // Success login
    fireEvent.change(pwdInput, { target: { value: "virtual-admin-pass" } });
    fireEvent.click(screen.getByTestId("pb-admin-login-btn"));

    const table = await screen.findByTestId("pb-admin-tokens-table");
    expect(table).toBeInTheDocument();
    expect(getAdminToken()).toBe("adm-tok-xyz");
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    // Current admin token cannot self-revoke
    const currentRow = screen.getByTestId("pb-admin-token-row-adm-current");
    expect(within(currentRow).getByTestId("pb-admin-current-badge")).toHaveTextContent("当前会话");
    const selfBtn = within(currentRow).getByTestId("pb-admin-self-protected-adm-current");
    expect(selfBtn).toBeDisabled();
    expect(selfBtn).toHaveTextContent("不可自撤销");
    expect(within(currentRow).queryByRole("button", { name: "撤销" })).toBeNull();

    // Non-current rows have revoke buttons
    expect(screen.getByTestId("pb-admin-revoke-btn-llm-sess-1")).not.toBeDisabled();
    expect(screen.getByTestId("pb-admin-revoke-btn-llm-issued-1")).not.toBeDisabled();

    // Issue token form validation
    fireEvent.change(screen.getByTestId("pb-admin-issue-ttl-input"), { target: { value: "30" } });
    fireEvent.click(screen.getByTestId("pb-admin-issue-submit-btn"));
    expect(await screen.findByTestId("pb-admin-issue-name-error")).toHaveTextContent("请输入令牌名称");
    expect(screen.getByTestId("pb-admin-issue-ttl-error")).toHaveTextContent("60–86400");

    // Issue valid token using preset + custom name
    fireEvent.change(screen.getByTestId("pb-admin-issue-name-input"), { target: { value: "科研组临时访问" } });
    fireEvent.click(screen.getByTestId("pb-admin-ttl-preset-300"));
    fireEvent.click(screen.getByTestId("pb-admin-issue-submit-btn"));

    const issuedBox = await screen.findByTestId("pb-admin-issued-token-box");
    expect(within(issuedBox).getByTestId("pb-admin-issued-token-value")).toHaveTextContent(
      "pbllm_virtual_one_time_token"
    );

    // Copy token
    fireEvent.click(screen.getByTestId("pb-admin-copy-token-btn"));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith("pbllm_virtual_one_time_token");
      expect(screen.getByTestId("pb-admin-copy-token-btn")).toHaveTextContent("已复制令牌");
    });

    // Newly issued token appears in table
    expect(await screen.findByTestId("pb-admin-token-row-llm-issued-new")).toBeInTheDocument();

    // Dismiss one-time token box
    fireEvent.click(screen.getByTestId("pb-admin-dismiss-token-btn"));
    expect(screen.queryByTestId("pb-admin-issued-token-box")).toBeNull();
  });

  it("supports single revoke, revoke-all clearing ordinary LLM token, shared password reset with 403/204, 401 expiry, and logout", async () => {
    let allowReset = false;
    let force401OnList = false;

    const { fetchSpy } = setupMockAdminServer({
      adminEnabled: true,
      passwordManagement: false,
      onResetPassword: () => {
        if (!allowReset) {
          return jsonResp(
            { error: { code: "PASSWORD_MANAGEMENT_DISABLED", message: "请先设置 PB_PASSWORD_MANAGEMENT=1" } },
            403
          );
        }
        return new Response(null, { status: 204 });
      },
      onListTokens: () => {
        if (force401OnList) {
          return jsonResp({ error: { code: "ADMIN_AUTH_REQUIRED", message: "管理员会话已失效" } }, 401);
        }
        return jsonResp({
          items: [
            {
              id: "adm-current",
              name: "admin",
              kind: "admin",
              issued_at: Math.floor(Date.now() / 1000) - 60,
              expires_at: Math.floor(Date.now() / 1000) + 3540,
              current: true,
            },
            {
              id: "llm-sess-1",
              name: "普通会话",
              kind: "session",
              issued_at: Math.floor(Date.now() / 1000) - 30,
              expires_at: Math.floor(Date.now() / 1000) + 1800,
              current: false,
            },
          ],
        });
      },
    });

    // Simulate active ordinary LLM token in the same browser
    setLlmToken("ordinary-user-llm-tok", 600);
    Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: 375 });
    window.location.hash = "#/admin";
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("pb-admin-password-input")).not.toBeDisabled();
    });
    fireEvent.change(screen.getByTestId("pb-admin-password-input"), {
      target: { value: "virtual-admin-pass" },
    });
    fireEvent.click(screen.getByTestId("pb-admin-login-btn"));

    await screen.findByTestId("pb-admin-tokens-table");

    // 1. Single revoke with confirmation
    fireEvent.click(screen.getByTestId("pb-admin-revoke-btn-llm-sess-1"));
    const dialog1 = await screen.findByTestId("pb-admin-confirm-dialog");
    expect(dialog1).toHaveTextContent("确认撤销令牌");
    fireEvent.click(within(dialog1).getByTestId("pb-dialog-action-confirm"));
    expect(await screen.findByTestId("pb-admin-workbench-notice")).toHaveTextContent("已撤销令牌");
    // Ordinary LLM token is NOT cleared by single revoke of another ID
    expect(getLlmToken()).toBe("ordinary-user-llm-tok");

    // 2. Revoke all with confirmation -> clears ordinary LLM token
    fireEvent.click(screen.getByTestId("pb-admin-revoke-all-btn"));
    const dialog2 = await screen.findByTestId("pb-admin-confirm-dialog");
    expect(dialog2).toHaveTextContent("确认撤销其他全部令牌");
    fireEvent.click(within(dialog2).getByTestId("pb-dialog-action-confirm"));
    expect(await screen.findByTestId("pb-admin-workbench-notice")).toHaveTextContent("已撤销除当前管理员会话外的所有令牌");
    expect(getLlmToken()).toBeNull();
    expect(getLlmAuthSnapshot().unlocked).toBe(false);

    // 3. Shared password reset -> 403 keeps admin logged in and surfaces error
    setLlmToken("ordinary-user-llm-tok-2", 600);
    const resetNew = screen.getByTestId("pb-admin-reset-new-input") as HTMLInputElement;
    const resetConfirm = screen.getByTestId("pb-admin-reset-confirm-input") as HTMLInputElement;
    fireEvent.change(resetNew, { target: { value: "004321" } });
    fireEvent.change(resetConfirm, { target: { value: "004321" } });
    fireEvent.click(screen.getByTestId("pb-admin-reset-submit-btn"));

    const dialog3 = await screen.findByTestId("pb-admin-confirm-dialog");
    fireEvent.click(within(dialog3).getByTestId("pb-dialog-action-confirm"));
    expect(await screen.findByTestId("pb-admin-reset-error")).toHaveTextContent("PB_PASSWORD_MANAGEMENT=1");
    expect(getAdminToken()).not.toBeNull();

    // 4. Shared password reset -> 204 clears fields, clears ordinary LLM token, refreshes
    allowReset = true;
    fireEvent.click(screen.getByTestId("pb-admin-reset-submit-btn"));
    const dialog4 = await screen.findByTestId("pb-admin-confirm-dialog");
    fireEvent.click(within(dialog4).getByTestId("pb-dialog-action-confirm"));

    expect(await screen.findByTestId("pb-admin-workbench-notice")).toHaveTextContent("共享模型访问密码已重置");
    expect(resetNew).toHaveValue("");
    expect(resetConfirm).toHaveValue("");
    expect(getLlmToken()).toBeNull();

    // Verify leading zeros preserved in PUT body
    const putCall = fetchSpy.mock.calls.find(
      ([u, i]) => String(u).endsWith("/api/admin/password") && i?.method === "PUT"
    );
    expect(putCall?.[1]?.body).toBe(JSON.stringify({ new_password: "004321" }));

    // 5. 401 on refresh returns to login view with session expired notice
    force401OnList = true;
    fireEvent.click(screen.getByTestId("pb-admin-refresh-tokens-btn"));
    expect(await screen.findByTestId("pb-admin-session-notice")).toHaveTextContent("管理员会话已失效");
    expect(getAdminAuthSnapshot().status).toBe("expired");
  });

  it("renders empty token state when items is empty and supports explicit logout", async () => {
    setupMockAdminServer({ adminEnabled: true, initialTokens: [] });
    window.location.hash = "#/admin";
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("pb-admin-password-input")).not.toBeDisabled();
    });
    fireEvent.change(screen.getByTestId("pb-admin-password-input"), {
      target: { value: "virtual-admin-pass" },
    });
    fireEvent.click(screen.getByTestId("pb-admin-login-btn"));

    expect(await screen.findByTestId("pb-admin-tokens-empty")).toHaveTextContent("暂无有效令牌");
    expect(screen.getByTestId("pb-admin-token-count")).toHaveTextContent("0 项");

    fireEvent.click(screen.getByTestId("pb-admin-logout-btn"));
    await waitFor(() => {
      expect(getAdminToken()).toBeNull();
      expect(screen.getByRole("heading", { level: 1, name: "管理员登录" })).toBeInTheDocument();
    });
  });

  it.each(["revoke-one", "revoke-all", "reset", "logout", "token-expiry", "admin-expiry"] as const)(
    "removes plaintext after %s",
    async (action) => {
      setupMockAdminServer({ adminEnabled: true });
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      setAdminSession("virtual-admin-session", action === "admin-expiry" ? 30 : 3600, "admin");
      window.location.hash = "#/admin";
      render(<App />);
      await act(async () => {});

      fireEvent.change(screen.getByTestId("pb-admin-issue-name-input"), { target: { value: "临时" } });
      fireEvent.change(screen.getByTestId("pb-admin-issue-ttl-input"), { target: { value: "60" } });
      fireEvent.click(screen.getByTestId("pb-admin-issue-submit-btn"));
      await act(async () => {});
      expect(screen.getByTestId("pb-admin-issued-token-value")).toBeVisible();

      if (action === "token-expiry" || action === "admin-expiry") {
        act(() => {
          vi.advanceTimersByTime(action === "token-expiry" ? 60_000 : 30_000);
        });
      } else if (action === "logout") {
        fireEvent.click(screen.getByTestId("pb-admin-logout-btn"));
      } else {
        if (action === "reset") {
          for (const id of ["pb-admin-reset-new-input", "pb-admin-reset-confirm-input"]) {
            fireEvent.change(screen.getByTestId(id), { target: { value: "test-password" } });
          }
        }
        const trigger = {
          "revoke-one": "pb-admin-revoke-btn-llm-issued-new",
          "revoke-all": "pb-admin-revoke-all-btn",
          reset: "pb-admin-reset-submit-btn",
        }[action];
        fireEvent.click(screen.getByTestId(trigger));
        fireEvent.click(screen.getByTestId("pb-dialog-action-confirm"));
      }
      await act(async () => {});
      expect(screen.queryByTestId("pb-admin-issued-token-value")).toBeNull();
      expect(document.body).not.toHaveTextContent("pbllm_virtual_one_time_token");
    }
  );

  it("validates token issuance, shared password rules, and formats durations cleanly", () => {
    expect(validateIssueTokenForm("", "3600").valid).toBe(false);
    expect(validateIssueTokenForm("a".repeat(65), "3600").nameError).toContain("64");
    expect(validateIssueTokenForm("ok", "59").ttlError).toContain("60–86400");
    expect(validateIssueTokenForm("ok", "86401").ttlError).toContain("60–86400");
    expect(validateIssueTokenForm("ok", "60.5").ttlError).toContain("60–86400");
    expect(validateIssueTokenForm("ok", "60")).toEqual({
      nameError: null,
      ttlError: null,
      parsedTtl: 60,
      valid: true,
    });

    expect(validateAdminResetPasswordForm("12345", "12345").newError).toContain("6–128");
    expect(validateAdminResetPasswordForm(" 123456", " 123456").newError).toContain("空白");
    expect(validateAdminResetPasswordForm("123\n456", "123\n456").newError).toContain("换行");
    expect(validateAdminResetPasswordForm("001234", "001235").confirmError).toContain("不一致");
    expect(validateAdminResetPasswordForm("001234", "001234").valid).toBe(true);

    expect(formatDurationSeconds(45)).toBe("45 秒");
    expect(formatDurationSeconds(300)).toBe("5 分钟");
    expect(formatDurationSeconds(3600)).toBe("1 小时");
    expect(formatDurationSeconds(5400)).toBe("1 小时 30 分");
  });
});
