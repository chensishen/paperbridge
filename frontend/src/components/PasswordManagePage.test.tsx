import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLlmAuthSnapshot, getLlmToken, lockLlmAccess, setLlmToken } from "../api/llmAuth";
import { App } from "../App";
import { PasswordManagePage, validatePasswordForm } from "./PasswordManagePage";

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

function mockReaderFetch(options?: {
  passwordManagement?: boolean;
  llmAccess?: "open" | "password" | "disabled";
  onPutPassword?: (body: { current_password: string; new_password: string }) => Promise<Response> | Response;
}) {
  let passwordManagement = options?.passwordManagement ?? true;
  const llmAccess = options?.llmAccess ?? "password";

  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/api/papers/current")) {
      return jsonResp({ paper: MOCK_PAPER, chapters: MOCK_CHAPTERS });
    }
    if (url.endsWith("/api/papers")) {
      return jsonResp({ papers: [MOCK_PAPER] });
    }
    if (url.endsWith("/api/settings/provider")) {
      return jsonResp({
        name: "openai_compat",
        api_format: "chat_completions",
        is_cloud: true,
        model: "gpt-test",
        configured: true,
        consent: null,
        confirm_chars: 50000,
        llm_access: llmAccess,
        password_management: passwordManagement,
      });
    }
    if (url.endsWith("/api/settings/password") && init?.method === "PUT") {
      const body = JSON.parse(String(init.body ?? "{}")) as {
        current_password: string;
        new_password: string;
      };
      if (options?.onPutPassword) {
        const resp = await options.onPutPassword(body);
        if (resp.status === 403) {
          passwordManagement = false;
        }
        return resp;
      }
      return new Response(null, { status: 204 });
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
    return jsonResp({});
  });
}

describe("#/password independent management page", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    lockLlmAccess(null);
    window.location.hash = "";
    Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: 1440 });
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    lockLlmAccess(null);
    window.location.hash = "";
  });

  it("supports direct #/password URL, Settings entry, no-refresh return to reader, and browser back", async () => {
    mockReaderFetch({ passwordManagement: true, llmAccess: "password" });
    window.location.hash = "#/password";

    render(<App />);

    const page = await screen.findByTestId("pb-password-page");
    expect(page).toBeVisible();
    expect(screen.getByRole("heading", { level: 1, name: "修改模型访问密码" })).toBeInTheDocument();
    expect(screen.queryByTestId("pb-password-status-pill")).toBeNull();
    expect(screen.getByTestId("pb-password-scope-notice")).toHaveTextContent(
      "此密码供所有人共享。修改后，所有人都需要重新解锁，模型 API 密钥不受影响。"
    );
    expect(screen.getAllByRole("link", { name: /返回阅读器/ })).toHaveLength(1);
    expect(screen.queryByTestId("pb-reader-shell")).toBeNull();

    // Return to reader via link without full page reload
    fireEvent.click(screen.getByTestId("pb-password-back-link"));
    await waitFor(() => {
      expect(window.location.hash).toBe("#/");
      expect(screen.queryByTestId("pb-password-page")).toBeNull();
      expect(screen.getByTestId("pb-reader-shell")).toBeVisible();
    });

    // Preserve reader draft across Settings -> #/password -> browser back
    const askInput = await screen.findByTestId("pb-ask-input");
    fireEvent.change(askInput, { target: { value: "Keep this question draft" } });

    fireEvent.click(screen.getByTestId("pb-settings-btn"));
    const settingsLink = await screen.findByTestId("pb-settings-password-link");
    expect(settingsLink).toHaveAttribute("href", "#/password");
    expect(settingsLink).toHaveTextContent("密码管理");
    fireEvent.click(settingsLink);

    await waitFor(() => {
      expect(window.location.hash).toBe("#/password");
      expect(screen.getByTestId("pb-password-page")).toBeVisible();
      expect(screen.queryByTestId("pb-settings-dialog")).toBeNull();
    });

    // Simulate browser Back button returning to #/
    window.location.hash = "#/";
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    await waitFor(() => {
      expect(screen.queryByTestId("pb-password-page")).toBeNull();
      expect(screen.getByTestId("pb-reader-shell")).toBeVisible();
    });
    expect(screen.getByTestId("pb-ask-input")).toHaveValue("Keep this question draft");
  });

  it("shows clear disabled state when password_management is false and refreshes on demand", async () => {
    let enabled = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/settings/provider")) {
        return jsonResp({
          name: "openai_compat",
          api_format: "chat_completions",
          is_cloud: true,
          model: "gpt-test",
          configured: true,
          consent: null,
          confirm_chars: 50000,
          llm_access: "password",
          password_management: enabled,
        });
      }
      if (url.endsWith("/api/papers/current")) {
        return jsonResp({ paper: null });
      }
      if (url.endsWith("/api/papers")) {
        return jsonResp({ papers: [] });
      }
      return jsonResp({});
    });

    window.location.hash = "#/password";
    render(<App />);

    const disabledBanner = await screen.findByTestId("pb-password-disabled-banner");
    expect(disabledBanner).toHaveTextContent("当前实例未开启网页改密功能");
    expect(screen.getByTestId("pb-password-status-pill")).toHaveTextContent("当前已禁用");
    expect(screen.getByTestId("pb-current-password-input")).toBeDisabled();
    expect(screen.getByTestId("pb-new-password-input")).toBeDisabled();
    expect(screen.getByTestId("pb-confirm-password-input")).toBeDisabled();
    expect(screen.getByTestId("pb-current-password-toggle")).toBeDisabled();
    expect(screen.getByTestId("pb-password-submit-btn")).toBeDisabled();

    // Server turns on PB_PASSWORD_MANAGEMENT=1 and user clicks refresh
    enabled = true;
    fireEvent.click(screen.getByTestId("pb-password-refresh-btn"));

    await waitFor(() => {
      expect(screen.queryByTestId("pb-password-status-pill")).toBeNull();
      expect(screen.queryByTestId("pb-password-disabled-banner")).toBeNull();
    });
    expect(screen.getByTestId("pb-current-password-input")).not.toBeDisabled();
    expect(screen.getByTestId("pb-password-submit-btn")).not.toBeDisabled();
  });

  it("shows provider error recovery when initial status fetch fails", async () => {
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
        llm_access: "open",
        password_management: false,
      });

    render(
      <PasswordManagePage
        providerSettings={null}
        llmAccess="open"
        onRefreshProvider={refreshSpy}
        onPasswordChanged={vi.fn()}
        onBackToReader={vi.fn()}
      />
    );

    const errBox = await screen.findByTestId("pb-password-provider-error");
    expect(errBox).toHaveTextContent("无法获取服务端配置状态");

    fireEvent.click(screen.getByTestId("pb-password-retry-status-btn"));
    await waitFor(() => {
      expect(refreshSpy).toHaveBeenCalledTimes(2);
    });
  });

  it("supports show/hide toggles, validates rules, preserves leading zeros, clears token & fields on 204", async () => {
    const submittedPayloads: Array<{ current_password: string; new_password: string }> = [];
    let resolvePut!: (res: Response) => void;

    mockReaderFetch({
      passwordManagement: true,
      llmAccess: "password",
      onPutPassword: (body) => {
        submittedPayloads.push(body);
        return new Promise<Response>((resolve) => {
          resolvePut = resolve;
        });
      },
    });

    setLlmToken("mem-tok-before", 300);
    window.location.hash = "#/password";
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("pb-current-password-input")).not.toBeDisabled();
    });

    const curInput = screen.getByTestId("pb-current-password-input") as HTMLInputElement;
    const newInput = screen.getByTestId("pb-new-password-input") as HTMLInputElement;
    const confirmInput = screen.getByTestId("pb-confirm-password-input") as HTMLInputElement;

    // 1. Show/hide toggles for all 3 fields
    expect(curInput.type).toBe("password");
    expect(newInput.type).toBe("password");
    expect(confirmInput.type).toBe("password");
    fireEvent.click(screen.getByTestId("pb-current-password-toggle"));
    fireEvent.click(screen.getByTestId("pb-new-password-toggle"));
    fireEvent.click(screen.getByTestId("pb-confirm-password-toggle"));
    expect(curInput.type).toBe("text");
    expect(newInput.type).toBe("text");
    expect(confirmInput.type).toBe("text");

    // 2. Empty validation + accessible attributes
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-current-password-error")).toHaveTextContent("请输入当前密码");
    expect(screen.getByTestId("pb-new-password-error")).toHaveTextContent("请输入新密码");
    expect(screen.getByTestId("pb-confirm-password-error")).toHaveTextContent("请再次输入新密码");
    expect(curInput).toHaveAttribute("aria-invalid", "true");
    expect(curInput).toHaveAttribute("aria-describedby", "pb-current-password-error");
    expect(document.activeElement).toBe(curInput);

    // 3. Leading/trailing whitespace, newline, short, long, same-as-current, mismatch
    fireEvent.change(curInput, { target: { value: "001234" } });

    fireEvent.change(newInput, { target: { value: " 005678" } });
    fireEvent.change(confirmInput, { target: { value: " 005678" } });
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-new-password-error")).toHaveTextContent("首尾不能包含空白字符");

    fireEvent.change(newInput, { target: { value: "12345" } });
    fireEvent.change(confirmInput, { target: { value: "12345" } });
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-new-password-error")).toHaveTextContent("6–128 个字符");

    fireEvent.change(newInput, { target: { value: "a".repeat(129) } });
    fireEvent.change(confirmInput, { target: { value: "a".repeat(129) } });
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-new-password-error")).toHaveTextContent("6–128 个字符");

    fireEvent.change(newInput, { target: { value: "001234" } });
    fireEvent.change(confirmInput, { target: { value: "001234" } });
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-new-password-error")).toHaveTextContent("不能与当前密码相同");

    fireEvent.change(newInput, { target: { value: "005678" } });
    fireEvent.change(confirmInput, { target: { value: "005679" } });
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-confirm-password-error")).toHaveTextContent("两次输入的新密码不一致");
    expect(submittedPayloads).toHaveLength(0);

    // 4. Valid submit with leading zeros -> submitting state -> 204 clears fields, toggles, and memory token
    fireEvent.change(confirmInput, { target: { value: "005678" } });
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("pb-password-submit-btn")).toBeDisabled();
      expect(screen.getByTestId("pb-password-submit-btn")).toHaveTextContent("正在提交修改");
    });
    expect(submittedPayloads).toEqual([
      { current_password: "001234", new_password: "005678" },
    ]);

    resolvePut(new Response(null, { status: 204 }));

    const successBanner = await screen.findByTestId("pb-password-success");
    expect(successBanner).toHaveTextContent("密码已修改，所有人需使用新密码重新解锁");
    expect(screen.getByTestId("pb-password-success-back-link")).toBeVisible();
    expect(curInput).toHaveValue("");
    expect(newInput).toHaveValue("");
    expect(confirmInput).toHaveValue("");
    expect(curInput.type).toBe("password");
    expect(newInput.type).toBe("password");
    expect(confirmInput.type).toBe("password");

    expect(getLlmToken()).toBeNull();
    expect(getLlmAuthSnapshot().unlocked).toBe(false);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    // Returning to reader shows locked state immediately without reload
    fireEvent.click(screen.getByTestId("pb-password-success-back-link"));
    await waitFor(() => {
      expect(screen.getByTestId("pb-reader-shell")).toBeVisible();
    });
    expect(screen.getByTestId("pb-llm-locked-banner")).toBeInTheDocument();
  });

  it("handles 401, 429, 422, and 403 errors without invalidating an active in-memory LLM token", async () => {
    let mode: "401" | "429" | "422" | "403" = "401";
    mockReaderFetch({
      passwordManagement: true,
      llmAccess: "password",
      onPutPassword: () => {
        if (mode === "401") {
          return jsonResp({ error: { code: "LLM_PASSWORD_REQUIRED", message: "当前密码不正确" } }, 401);
        }
        if (mode === "429") {
          return jsonResp(
            {
              error: {
                code: "RATE_LIMITED",
                message: "请求过于频繁，请稍后再试",
                details: { retry_after: 45 },
              },
            },
            429
          );
        }
        if (mode === "422") {
          return jsonResp(
            { error: { code: "VALIDATION", message: "新密码不符合复杂度要求" } },
            422
          );
        }
        return jsonResp(
          { error: { code: "FORBIDDEN", message: "服务端未启用网页改密" } },
          403
        );
      },
    });

    setLlmToken("active-token-keep", 300);
    Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: 375 });
    Object.defineProperty(window, "innerHeight", { writable: true, configurable: true, value: 720 });
    window.location.hash = "#/password";
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("pb-current-password-input")).not.toBeDisabled();
    });
    expect(screen.getByTestId("pb-password-submit-btn")).toHaveClass("pb-pwd-submit-btn");

    fireEvent.change(screen.getByTestId("pb-current-password-input"), { target: { value: "wrong-cur" } });
    fireEvent.change(screen.getByTestId("pb-new-password-input"), { target: { value: "newpass1" } });
    fireEvent.change(screen.getByTestId("pb-confirm-password-input"), { target: { value: "newpass1" } });

    // 401
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-password-submit-error")).toHaveTextContent("当前密码不正确");
    expect(getLlmToken()).toBe("active-token-keep");

    // 429
    mode = "429";
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-password-submit-error")).toHaveTextContent("45 秒");
    expect(getLlmToken()).toBe("active-token-keep");

    // 422
    mode = "422";
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-password-submit-error")).toHaveTextContent("新密码不符合复杂度要求");
    expect(getLlmToken()).toBe("active-token-keep");

    // 403 -> refreshes provider to disabled state, still preserves existing token
    mode = "403";
    fireEvent.click(screen.getByTestId("pb-password-submit-btn"));
    expect(await screen.findByTestId("pb-password-submit-error")).toHaveTextContent("服务端未启用网页改密");
    await waitFor(() => {
      expect(screen.getByTestId("pb-password-disabled-banner")).toBeInTheDocument();
    });
    expect(screen.getByTestId("pb-password-submit-btn")).toBeDisabled();
    expect(getLlmToken()).toBe("active-token-keep");
  });

  it("validatePasswordForm enforces length, whitespace/newline, sameness, and preserves leading zeros", () => {
    expect(validatePasswordForm("001234", "005\n678", "005\n678").newError).toContain("换行符");
    expect(validatePasswordForm("001234", "005\r\n678", "005\r\n678").newError).toContain("换行符");
    expect(validatePasswordForm("001234", "005\v678", "005\v678").newError).toContain("换行符");
    expect(validatePasswordForm("001234", "005\f678", "005\f678").newError).toContain("换行符");
    expect(validatePasswordForm("001234", "005\u2028678", "005\u2028678").newError).toContain("换行符");
    expect(validatePasswordForm("001234", "\t005678", "\t005678").newError).toContain("首尾不能包含空白");
    expect(validatePasswordForm("001234", "005678 ", "005678 ").newError).toContain("首尾不能包含空白");
    expect(validatePasswordForm("001234", "005678", "005678").valid).toBe(true);
    expect(validatePasswordForm("001234", "001234", "001234").newError).toContain("不能与当前密码相同");
    expect(validatePasswordForm("001234", "a".repeat(128), "a".repeat(128)).valid).toBe(true);
    expect(validatePasswordForm("001234", "a".repeat(129), "a".repeat(129)).newError).toContain("6–128");
  });

  it("shows corrupted password store alert with recovery instructions instead of unset copy", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/settings/provider")) {
        return jsonResp({
          name: "openai_compat",
          api_format: "chat_completions",
          is_cloud: true,
          model: "gpt-4o-mini",
          configured: true,
          consent: null,
          confirm_chars: 50000,
          llm_access: "disabled",
          password_store_corrupted: true,
          password_management: false,
          admin_enabled: false,
        });
      }
      if (url.endsWith("/api/papers/current")) return jsonResp({ paper: null });
      if (url.endsWith("/api/papers")) return jsonResp({ papers: [] });
      return jsonResp({});
    });

    window.location.hash = "#/password";
    render(<App />);

    expect(await screen.findByTestId("pb-password-status-pill")).toHaveTextContent("密码存储损坏");
    const banner = await screen.findByTestId("pb-password-corrupted-banner");
    expect(banner).toHaveTextContent("llm_password.json");
    expect(banner).toHaveTextContent("停机");
    expect(banner).toHaveTextContent("删除");
    expect(screen.queryByText(/尚未设置共享模型访问密码/)).toBeNull();
    expect(screen.getByTestId("pb-password-submit-btn")).toBeDisabled();
  });
});
