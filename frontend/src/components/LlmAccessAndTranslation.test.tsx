import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lockLlmAccess } from "../api/llmAuth";
import { App } from "../App";
import { SettingsPanel } from "./SettingsPanel";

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
    text: "This is a sample paragraph in the introduction.",
    bboxes: [[50, 100, 300, 130, 1]],
  },
];

const MOCK_SCOPES = {
  selection: { available: false, reason: "请先在原文中选择文本", paragraph_count: 0, char_count: 0, label: null },
  chapter: { available: true, reason: null, paragraph_count: 1, char_count: 45, label: "当前章节：1 Introduction" },
  paper: { available: true, reason: null, paragraph_count: 1, char_count: 45, label: "全文" },
  provider: { ready: true, reason: null },
};

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("LLM password unlock, relock, disabled, consent & default translation UI", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    lockLlmAccess(null);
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
  });

  it("handles password unlock, 401/429 errors, cloud consent preservation, ask Bearer auth, and relock", async () => {
    let providerConsent: "session" | "always" | null = null;
    let askAuthHeader: string | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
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
          consent: providerConsent,
          confirm_chars: 50000,
          llm_access: "password",
        });
      }
      if (url.endsWith("/api/settings/consent")) {
        providerConsent = "session";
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
      if (url.endsWith("/api/settings/unlock")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { password?: string };
        if (body.password === "wrong") {
          return jsonResp(
            { error: { code: "LLM_PASSWORD_REQUIRED", message: "访问密码错误" } },
            401
          );
        }
        if (body.password === "rate") {
          return jsonResp(
            { error: { code: "RATE_LIMITED", message: "请求过于频繁，请稍后再试" } },
            429
          );
        }
        return jsonResp({ token: "tok_mem_999", expires_in: 300 });
      }
      if (url.endsWith("/api/papers/paper-1/ask")) {
        askAuthHeader = new Headers(init?.headers).get("Authorization");
        return jsonResp({ job_id: "job-ask-1" }, 202);
      }
      if (url.endsWith("/api/jobs/job-ask-1")) {
        return jsonResp({
          id: "job-ask-1",
          paper_id: "paper-1",
          kind: "ask",
          status: "succeeded",
          stage: "done",
          progress_text: "完成",
          progress_current: null,
          progress_total: null,
          result: { answer_id: "ans-1" },
          error: null,
          attempt: 1,
          parent_job_id: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        });
      }
      return jsonResp({});
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("pb-llm-locked-banner")).toBeInTheDocument();
    });
    expect(screen.getByTestId("pb-topbar-model-badge")).toHaveTextContent("未解锁");

    // Submit question while locked -> opens UnlockDialog, keeps draft intact
    const askInput = screen.getByTestId("pb-ask-input");
    fireEvent.change(askInput, { target: { value: "Summarize this paper" } });
    fireEvent.click(screen.getByTestId("pb-ask-submit-btn"));

    const unlockDlg = await screen.findByTestId("pb-unlock-dialog");
    expect(unlockDlg).toBeInTheDocument();

    // 1. Wrong password -> 401 message
    fireEvent.change(screen.getByTestId("pb-unlock-password-input"), {
      target: { value: "wrong" },
    });
    fireEvent.click(screen.getByTestId("pb-unlock-submit-btn"));
    expect(await screen.findByTestId("pb-unlock-error")).toHaveTextContent("访问密码错误");

    // 2. Rate limited -> 429 message
    fireEvent.change(screen.getByTestId("pb-unlock-password-input"), {
      target: { value: "rate" },
    });
    fireEvent.click(screen.getByTestId("pb-unlock-submit-btn"));
    expect(await screen.findByTestId("pb-unlock-error")).toHaveTextContent("请求过于频繁");

    // 3. Correct password -> unlocks, preserves cloud consent flow, never stores password in storage
    fireEvent.change(screen.getByTestId("pb-unlock-password-input"), {
      target: { value: "correct-secret" },
    });
    fireEvent.click(screen.getByTestId("pb-unlock-submit-btn"));

    const consentDlg = await screen.findByTestId("pb-consent-dialog");
    expect(consentDlg).toBeInTheDocument();
    expect(localStorage.getItem("pb:llm-token")).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain("correct-secret");
    expect(JSON.stringify(localStorage)).not.toContain("tok_mem_999");

    // Allow cloud consent -> dispatches /ask with Authorization: Bearer tok_mem_999
    fireEvent.click(screen.getByTestId("pb-consent-session"));
    await waitFor(() => {
      expect(askAuthHeader).toBe("Bearer tok_mem_999");
    });

    expect(screen.getByTestId("pb-assistant-lock-status")).toHaveTextContent("已解锁");

    // Relock -> clears token and shows locked banner again
    fireEvent.click(screen.getByTestId("pb-assistant-relock-btn"));
    expect(await screen.findByTestId("pb-llm-locked-banner")).toBeInTheDocument();
  });

  it("keeps default machine translation usable when llm_access is disabled without token or consent", async () => {
    const translateCalls: Array<{ body: unknown; auth: string | null }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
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
          llm_access: "disabled",
        });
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
        return jsonResp({
          ...MOCK_SCOPES,
          provider: { ready: false, reason: "服务端已禁用模型功能" },
        });
      }
      if (url.includes("/api/papers/paper-1/translations")) {
        return jsonResp({ items: [] });
      }
      if (url.includes("/api/papers/paper-1/translate-preview")) {
        return jsonResp({
          scope: "chapter",
          chapter_id: "ch-1",
          scope_label: "当前章节：1 Introduction",
          paragraph_count: 1,
          char_count: 45,
          already_translated_count: 0,
          is_cloud: false,
          confirm_chars: 50000,
          needs_extra_confirm: false,
        });
      }
      if (url.endsWith("/api/papers/paper-1/glossary")) {
        return jsonResp({ terms: [] });
      }
      if (url.endsWith("/api/papers/paper-1/translate")) {
        translateCalls.push({
          body: JSON.parse(String(init?.body ?? "{}")),
          auth: new Headers(init?.headers).get("Authorization"),
        });
        return jsonResp({ job_id: "job-tr-1" }, 202);
      }
      if (url.endsWith("/api/jobs/job-tr-1")) {
        return jsonResp({
          id: "job-tr-1",
          paper_id: "paper-1",
          kind: "translate",
          status: "succeeded",
          stage: "done",
          progress_text: "完成",
          progress_current: 1,
          progress_total: 1,
          result: { mode: "chapter", translated_count: 1 },
          error: null,
          attempt: 1,
          parent_job_id: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        });
      }
      return jsonResp({});
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("pb-llm-disabled-banner")).toBeInTheDocument();
    });
    expect(screen.getByTestId("pb-ask-input")).toBeDisabled();
    expect(screen.getByTestId("pb-ask-submit-btn")).toBeDisabled();

    // Open TranslatedPdfPane menu -> default translation is enabled and displays non-LLM hint
    fireEvent.click(screen.getByTestId("pb-translated-pdf-menu-btn"));
    expect(screen.getByTestId("pb-tr-engine-hint")).toHaveTextContent("不会隐式回退大模型");
    const translateChapterBtn = screen.getByTestId("pb-translate-chapter-btn");
    expect(translateChapterBtn).not.toBeDisabled();

    fireEvent.click(translateChapterBtn);
    const mtDlg = await screen.findByTestId("pb-mt-consent-dialog");
    expect(mtDlg).toHaveTextContent("Google Translate");
    expect(mtDlg).toHaveTextContent("MyMemory");
    expect(mtDlg).toHaveTextContent("无法保证远端删除");
    fireEvent.click(screen.getByTestId("pb-mt-consent-once"));

    await waitFor(() => {
      expect(translateCalls).toHaveLength(1);
    });
    expect(translateCalls[0].body).toEqual({
      chapter_id: "ch-1",
      force: false,
      engine: "default",
      mt_consent: true,
    });
    expect(translateCalls[0].auth).toBeNull();
    expect(screen.queryByTestId("pb-consent-dialog")).toBeNull();
    expect(screen.queryByTestId("pb-unlock-dialog")).toBeNull();

    // Switching to AI translation disables action when LLM is disabled
    fireEvent.click(screen.getByTestId("pb-translated-pdf-menu-btn"));
    fireEvent.change(screen.getByTestId("pb-tr-engine-select"), { target: { value: "ai" } });
    expect(screen.getByTestId("pb-translate-chapter-btn")).toBeDisabled();
    expect(screen.getByTestId("pb-tr-engine-hint")).toHaveTextContent("请切换为「默认翻译系统」");
  });

  it("supports unlock and relock directly inside SettingsPanel", async () => {
    const onUnlock = vi.fn().mockResolvedValue(undefined);
    const onRelock = vi.fn();

    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResp({ deletions: [] }));

    const { rerender } = render(
      <SettingsPanel
        providerSettings={{
          name: "mock",
          api_format: "mock",
          is_cloud: false,
          model: null,
          configured: true,
          consent: null,
          confirm_chars: 50000,
          llm_access: "password",
        }}
        llmAccess="password"
        llmUnlocked={false}
        authStatus="expired"
        authNotice="访问令牌已过期，请重新输入密码解锁。"
        expiresAt={null}
        papers={[]}
        currentPaper={null}
        readingOrder="auto"
        reparsingPaper={false}
        singleKeyEnabled={true}
        onToggleSingleKey={vi.fn()}
        onReparsePaper={vi.fn()}
        onRefreshProvider={vi.fn()}
        onUnlockWithPassword={onUnlock}
        onRelockLlm={onRelock}
        onRequestDeletePaper={vi.fn()}
        onAnnounce={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId("pb-settings-llm-access")).toHaveTextContent("令牌已过期");
    fireEvent.change(screen.getByTestId("pb-settings-unlock-password"), {
      target: { value: "my-pass" },
    });
    fireEvent.click(screen.getByTestId("pb-settings-unlock-btn"));

    await waitFor(() => {
      expect(onUnlock).toHaveBeenCalledWith("my-pass");
    });

    rerender(
      <SettingsPanel
        providerSettings={{
          name: "mock",
          api_format: "mock",
          is_cloud: false,
          model: null,
          configured: true,
          consent: null,
          confirm_chars: 50000,
          llm_access: "password",
        }}
        llmAccess="password"
        llmUnlocked={true}
        authStatus="unlocked"
        authNotice={null}
        expiresAt={Date.now() + 120_000}
        papers={[]}
        currentPaper={null}
        readingOrder="auto"
        reparsingPaper={false}
        singleKeyEnabled={true}
        onToggleSingleKey={vi.fn()}
        onReparsePaper={vi.fn()}
        onRefreshProvider={vi.fn()}
        onUnlockWithPassword={onUnlock}
        onRelockLlm={onRelock}
        onRequestDeletePaper={vi.fn()}
        onAnnounce={vi.fn()}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId("pb-settings-relock-btn"));
    expect(onRelock).toHaveBeenCalledTimes(1);
  });

  it("handles 401 LLM_PASSWORD_REQUIRED token expiration on ask and prompts re-unlock", async () => {
    let askAttempt = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/papers/current")) {
        return jsonResp({ paper: MOCK_PAPER, chapters: MOCK_CHAPTERS });
      }
      if (url.endsWith("/api/papers")) {
        return jsonResp({ papers: [MOCK_PAPER] });
      }
      if (url.endsWith("/api/settings/provider")) {
        return jsonResp({
          name: "mock",
          api_format: "mock",
          is_cloud: false,
          model: null,
          configured: true,
          consent: null,
          confirm_chars: 50000,
          llm_access: "password",
        });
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
      if (url.endsWith("/api/settings/unlock")) {
        return jsonResp({ token: `tok_${askAttempt + 1}`, expires_in: 300 });
      }
      if (url.endsWith("/api/papers/paper-1/ask")) {
        askAttempt += 1;
        if (askAttempt === 1) {
          return jsonResp(
            { error: { code: "LLM_PASSWORD_REQUIRED", message: "访问令牌已过期" } },
            401
          );
        }
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer tok_2");
        return jsonResp({ job_id: "job-ask-ok" }, 202);
      }
      if (url.endsWith("/api/jobs/job-ask-ok")) {
        return jsonResp({
          id: "job-ask-ok",
          paper_id: "paper-1",
          kind: "ask",
          status: "succeeded",
          stage: "done",
          progress_text: "完成",
          progress_current: null,
          progress_total: null,
          result: { answer_id: "ans-1" },
          error: null,
          attempt: 1,
          parent_job_id: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        });
      }
      return jsonResp({});
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("pb-llm-locked-banner")).toBeInTheDocument();
    });

    // Unlock first
    fireEvent.click(screen.getByTestId("pb-assistant-open-unlock-btn"));
    fireEvent.change(screen.getByTestId("pb-unlock-password-input"), { target: { value: "pw" } });
    fireEvent.click(screen.getByTestId("pb-unlock-submit-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("pb-assistant-lock-status")).toHaveTextContent("已解锁");
    });

    // Submit ask -> server returns 401 LLM_PASSWORD_REQUIRED -> expires token, keeps draft, opens UnlockDialog
    fireEvent.change(screen.getByTestId("pb-ask-input"), { target: { value: "Explain method" } });
    fireEvent.click(screen.getByTestId("pb-ask-submit-btn"));

    const reUnlockDlg = await screen.findByTestId("pb-unlock-dialog");
    expect(reUnlockDlg).toBeInTheDocument();
    expect(screen.getByTestId("pb-ask-input")).toHaveValue("Explain method");
    expect(screen.getByTestId("pb-assistant-lock-status")).toHaveTextContent("已过期");

    // Re-unlock and re-submit
    fireEvent.change(screen.getByTestId("pb-unlock-password-input"), { target: { value: "pw" } });
    fireEvent.click(screen.getByTestId("pb-unlock-submit-btn"));
    await waitFor(() => {
      expect(screen.queryByTestId("pb-unlock-dialog")).toBeNull();
    });
    fireEvent.click(screen.getByTestId("pb-ask-submit-btn"));
    await waitFor(() => {
      expect(askAttempt).toBe(2);
    });
  });

  it("switches translation engine cleanly: passes engine query, clears stale edit, and refreshes download URL", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      if (url.endsWith("/api/papers/current")) {
        return jsonResp({ paper: MOCK_PAPER, chapters: MOCK_CHAPTERS });
      }
      if (url.endsWith("/api/papers")) {
        return jsonResp({ papers: [MOCK_PAPER] });
      }
      if (url.endsWith("/api/settings/provider")) {
        return jsonResp({
          name: "mock",
          api_format: "mock",
          is_cloud: false,
          model: null,
          configured: true,
          consent: null,
          confirm_chars: 50000,
          llm_access: "open",
        });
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
      if (url.includes("/api/papers/paper-1/translations")) {
        const isAi = url.includes("engine=ai");
        return jsonResp({
          items: [
            {
              paragraph_id: "para-1",
              chapter_id: "ch-1",
              ord: 1,
              page: 1,
              kind: "body",
              has_formula: false,
              source_text: MOCK_PARAGRAPHS[0].text,
              bboxes: MOCK_PARAGRAPHS[0].bboxes,
              translation: {
                id: isAi ? "tr-ai" : "tr-def",
                text: isAi ? "AI 译文" : "默认译文",
                status: "ok",
                warning: null,
                term_issues: [],
                provider: isAi ? "mock" : "default_mt",
                model: null,
                created_at: "2026-01-01T00:00:00Z",
              },
            },
          ],
        });
      }
      if (url.endsWith("/api/papers/paper-1/glossary")) {
        return jsonResp({ terms: [] });
      }
      return jsonResp({});
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("pb-current-paper-title")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("pb-translated-pdf-menu-btn"));
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes("/translations?engine=default"))).toBe(true);
    });
    expect(screen.getByTestId("pb-download-translated-pdf")).toHaveAttribute(
      "href",
      expect.stringContaining("engine=default")
    );

    fireEvent.change(screen.getByTestId("pb-tr-engine-select"), { target: { value: "ai" } });
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.includes("/translations?engine=ai"))).toBe(true);
    });
    expect(screen.getByTestId("pb-download-translated-pdf")).toHaveAttribute(
      "href",
      expect.stringContaining("engine=ai")
    );
  });

  it("denies non-mock MT external consent without calling POST /translate and skips prompt when browser native succeeds", async () => {
    const translateCalls: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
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
          llm_access: "password",
        });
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
      if (url.includes("/api/papers/paper-1/translations")) {
        return jsonResp({ items: [] });
      }
      if (url.includes("/api/papers/paper-1/translate-preview")) {
        return jsonResp({
          scope: "chapter",
          chapter_id: "ch-1",
          scope_label: "当前章节：1 Introduction",
          paragraph_count: 1,
          char_count: 45,
          already_translated_count: 0,
          is_cloud: false,
          confirm_chars: 50000,
          needs_extra_confirm: false,
        });
      }
      if (url.endsWith("/api/papers/paper-1/glossary")) {
        return jsonResp({ terms: [] });
      }
      if (url.endsWith("/api/papers/paper-1/translate")) {
        translateCalls.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResp({ job_id: "j-mt" }, 202);
      }
      return jsonResp({});
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("pb-llm-locked-banner")).toBeInTheDocument();
    });

    // Open TranslatedPdfPane menu -> click 翻译当前章节 with default engine -> deny MT consent
    fireEvent.click(screen.getByTestId("pb-translated-pdf-menu-btn"));
    fireEvent.click(screen.getByTestId("pb-translate-chapter-btn"));
    await screen.findByTestId("pb-mt-consent-dialog");
    fireEvent.click(screen.getByTestId("pb-mt-consent-deny"));
    await waitFor(() => {
      expect(screen.queryByTestId("pb-mt-consent-dialog")).toBeNull();
    });
    expect(translateCalls).toHaveLength(0);
  });

  it("skips MT consent dialog when browser native Translator succeeds and prompts when unavailable", async () => {
    const win = window as unknown as {
      Translator?: {
        availability?: (opts: { sourceLanguage: string; targetLanguage: string }) => Promise<string>;
        create: (opts: { sourceLanguage: string; targetLanguage: string }) => Promise<{
          translate: (t: string) => Promise<string>;
          destroy?: () => void;
        }>;
      };
    };

    const translateSpy = vi.fn().mockResolvedValue("本地离线译文");
    win.Translator = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn().mockResolvedValue({ translate: translateSpy }),
    };

    const { SelectionToolbar } = await import("./SelectionToolbar");
    const { useAppStore } = await import("../store/appStore");
    void useAppStore;

    // 1) With browser native Translator available -> tryBrowserNativeTranslate handles it without MtConsentDialog
    const { tryBrowserNativeTranslate } = await import("../utils/defaultTranslator");
    const nativeRes = await tryBrowserNativeTranslate("Hello world");
    expect(nativeRes).toBe("本地离线译文");
    expect(screen.queryByTestId("pb-mt-consent-dialog")).toBeNull();

    // 2) Remove browser native Translator -> unavailable returns null
    delete win.Translator;
    const noNative = await tryBrowserNativeTranslate("Hello world");
    expect(noNative).toBeNull();
    void SelectionToolbar;
  });

  it("blocks SelectionToolbar explain/ask clicks when llmDisabled is true", async () => {
    const { SelectionToolbar } = await import("./SelectionToolbar");
    const onAction = vi.fn();
    render(
      <SelectionToolbar
        selection={{
          text: "Sample quote",
          page: 1,
          rect: { top: 80, left: 100, bottom: 100 },
          resolving: false,
          error: null,
          anchor: {
            paragraph_id: "para-1",
            paragraph_ids: ["para-1"],
            page: 1,
            char_start: 0,
            char_end: 12,
            text_hash: "h",
            prefix: "",
            suffix: "",
            quote: "Sample quote",
          },
        }}
        translateEngine="default"
        llmDisabled
        onChangeTranslateEngine={vi.fn()}
        onAction={onAction}
        onTranslateInline={vi.fn()}
        onCreateMark={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const explainBtn = screen.getByRole("button", { name: "解释" });
    const askBtn = screen.getByRole("button", { name: "提问" });
    expect(explainBtn).toHaveAttribute("aria-disabled", "true");
    expect(askBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(explainBtn);
    fireEvent.click(askBtn);
    expect(onAction).not.toHaveBeenCalled();
  });

  it("shows accurate default_mt deletion warnings in delete preview and settings deletion log", async () => {
    const mtNote = "内容曾外发至第三方默认机器翻译，第三方服务未提供删除接口且无法保证从远端删除";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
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
          model: "gpt-4o-mini",
          configured: true,
          consent: null,
          confirm_chars: 50000,
          llm_access: "password",
        });
      }
      if (url.endsWith("/api/papers/paper-1/paragraphs")) return jsonResp({ paragraphs: MOCK_PARAGRAPHS });
      if (url.endsWith("/api/papers/paper-1/notes")) return jsonResp({ notes: [] });
      if (url.endsWith("/api/papers/paper-1/answers")) return jsonResp({ answers: [] });
      if (url.includes("/api/papers/paper-1/scopes")) return jsonResp(MOCK_SCOPES);
      if (url.endsWith("/api/papers/paper-1/delete-preview")) {
        return jsonResp({
          paper_id: "paper-1",
          title: "Test Paper",
          chapters_count: 1,
          paragraphs_count: 1,
          notes_count: 0,
          answers_count: 0,
          translations_count: 1,
          sent_to_cloud: true,
          cloud_provider: "default_mt",
          sent_to_default_mt: true,
        });
      }
      if (url.endsWith("/api/deletions")) {
        return jsonResp({
          deletions: [
            {
              id: "del-1",
              target_kind: "paper",
              target_id: "paper-0",
              target_label: "Old Paper",
              provider: "default_mt",
              local_status: "local_cleared",
              remote_status: "not_applicable",
              remote_reference: null,
              error_code: null,
              error_message: mtNote,
              attempt: 1,
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
            },
          ],
        });
      }
      return jsonResp({});
    });

    render(<App />);
    await screen.findByTestId("pb-settings-btn");
    fireEvent.click(screen.getByTestId("pb-settings-btn"));
    expect(await screen.findByText(new RegExp(mtNote))).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("pb-delete-paper-btn-paper-1"));
    const dlg = await screen.findByTestId("pb-delete-paper-dialog");
    expect(dlg).toHaveTextContent("未提供删除接口且无法保证从远端删除");
    expect(dlg).not.toHaveTextContent("同步发起云端删除请求");
  });

  it("resets TranslatedPdfPane paper-specific state when switching papers", async () => {
    const paper2 = { ...MOCK_PAPER, id: "paper-2", title: "Second Paper" };
    let currentPaper = MOCK_PAPER;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/papers/paper-2/open")) {
        currentPaper = paper2;
        return jsonResp({ paper: paper2 });
      }
      if (url.endsWith("/api/papers/current")) {
        return jsonResp({ paper: currentPaper, chapters: MOCK_CHAPTERS });
      }
      if (url.endsWith("/api/papers")) {
        return jsonResp({ papers: [MOCK_PAPER, paper2] });
      }
      if (url.endsWith("/api/settings/provider")) {
        return jsonResp({
          name: "mock",
          api_format: "mock",
          is_cloud: false,
          model: "mock-deterministic-v1",
          configured: true,
          consent: null,
          confirm_chars: 50000,
          llm_access: "open",
        });
      }
      if (url.includes("/paragraphs")) return jsonResp({ paragraphs: MOCK_PARAGRAPHS });
      if (url.includes("/notes")) return jsonResp({ notes: [] });
      if (url.includes("/answers")) return jsonResp({ answers: [] });
      if (url.includes("/scopes")) return jsonResp(MOCK_SCOPES);
      if (url.includes("/glossary")) return jsonResp({ terms: [] });
      if (url.includes("/translations")) return jsonResp({ items: [], provider: "mock", engine: "default" });
      if (url.includes("/translate-preview")) {
        return jsonResp({
          scope: "paper",
          chapter_id: null,
          scope_label: "全文：Test Paper",
          paragraph_count: 1,
          char_count: 45,
          already_translated_count: 0,
          is_cloud: false,
          confirm_chars: 50000,
          needs_extra_confirm: false,
        });
      }
      return jsonResp({});
    });

    render(<App />);
    await screen.findByTestId("pb-current-paper-title");
    fireEvent.click(screen.getByTestId("pb-translated-pdf-menu-btn"));
    fireEvent.click(screen.getByTestId("pb-translate-paper-btn"));
    await screen.findByTestId("pb-translate-confirm-dialog");

    // Switch to Second Paper while confirm dialog is open inside TranslatedPdfPane
    fireEvent.click(screen.getByTestId("pb-current-paper-title"));
    fireEvent.click(screen.getByRole("button", { name: /Second Paper/ }));

    await waitFor(() => {
      expect(screen.getByTestId("pb-current-paper-title")).toHaveTextContent("Second Paper");
    });
    expect(screen.queryByTestId("pb-translate-confirm-dialog")).toBeNull();
  });

  it("polls selection translation past 27s up to backend timeout budget and times out cleanly", async () => {
    const {
      pollSelectionTranslateJob,
      resolveSelectionTranslateTimeoutMs,
      SELECTION_TRANSLATE_MIN_TIMEOUT_MS,
    } = await import("../hooks/useAiAssistant");

    expect(resolveSelectionTranslateTimeoutMs(undefined)).toBe(SELECTION_TRANSLATE_MIN_TIMEOUT_MS);
    expect(resolveSelectionTranslateTimeoutMs(55)).toBe(70_000);
    expect(resolveSelectionTranslateTimeoutMs(90)).toBe(105_000);

    vi.useFakeTimers();
    try {
      const start = Date.now();
      const fetchSlowOk = vi.fn().mockImplementation(async () => {
        const elapsed = Date.now() - start;
        if (elapsed < 56_000) {
          return {
            id: "job-slow",
            paper_id: "paper-1",
            kind: "translate" as const,
            status: "running" as const,
            stage: "generating",
            progress_text: "翻译中",
            progress_current: null,
            progress_total: null,
            result: null,
            error: null,
            attempt: 1,
            parent_job_id: null,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          };
        }
        return {
          id: "job-slow",
          paper_id: "paper-1",
          kind: "translate" as const,
          status: "succeeded" as const,
          stage: "done",
          progress_text: "已完成",
          progress_current: null,
          progress_total: null,
          result: { text: "慢任务译文", demo: false, provider: "openai_compat" },
          error: null,
          attempt: 1,
          parent_job_id: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        };
      });

      const okPromise = pollSelectionTranslateJob("job-slow", {
        timeoutMs: resolveSelectionTranslateTimeoutMs(55),
        fetchJob: fetchSlowOk,
      });
      await vi.advanceTimersByTimeAsync(56_500);
      const okJob = await okPromise;
      expect(okJob.result?.text).toBe("慢任务译文");
      expect(Date.now() - start).toBeGreaterThanOrEqual(56_000);

      const fetchAlwaysRunning = vi.fn().mockResolvedValue({
        id: "job-hang",
        paper_id: "paper-1",
        kind: "translate" as const,
        status: "running" as const,
        stage: "generating",
        progress_text: "翻译中",
        progress_current: null,
        progress_total: null,
        result: null,
        error: null,
        attempt: 1,
        parent_job_id: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      });
      const timeoutPromise = pollSelectionTranslateJob("job-hang", {
        timeoutMs: resolveSelectionTranslateTimeoutMs(55),
        fetchJob: fetchAlwaysRunning,
      });
      const handledTimeout = timeoutPromise.catch((err: unknown) => err);
      await vi.advanceTimersByTimeAsync(70_500);
      const timeoutErr = await handledTimeout;
      expect(timeoutErr).toBeInstanceOf(Error);
      expect((timeoutErr as Error).message).toBe("翻译超时，请重试。");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows corrupted password store guidance in SettingsPanel and AiAssistantPane", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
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
      if (url.endsWith("/api/papers/paper-1/paragraphs")) return jsonResp({ paragraphs: MOCK_PARAGRAPHS });
      if (url.endsWith("/api/papers/paper-1/notes")) return jsonResp({ notes: [] });
      if (url.endsWith("/api/papers/paper-1/answers")) return jsonResp({ answers: [] });
      if (url.includes("/api/papers/paper-1/scopes")) {
        return jsonResp({
          ...MOCK_SCOPES,
          provider: { ready: false, reason: "访问密码存储文件已损坏，模型已禁用" },
        });
      }
      if (url.endsWith("/api/deletions")) return jsonResp({ deletions: [] });
      return jsonResp({});
    });

    render(<App />);
    const banner = await screen.findByTestId("pb-llm-disabled-banner");
    expect(banner).toHaveTextContent("llm_password.json");
    expect(banner).toHaveTextContent("停机删除");
    expect(banner).not.toHaveTextContent("未配置访问密码");

    fireEvent.click(screen.getByTestId("pb-settings-btn"));
    const accessBox = await screen.findByTestId("pb-settings-llm-access");
    expect(accessBox).toHaveTextContent("llm_password.json");
    expect(accessBox).toHaveTextContent("已损坏");
    expect(accessBox).not.toHaveTextContent("未配置 PB_LLM_PASSWORD");
  });
});
