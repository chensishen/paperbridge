import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiFetch,
  askQuestionApi,
  buildApiUrl,
  checkHealthApi,
  explainSelectionApi,
  exportNotesMarkdownApi,
  getModelsApi,
  getPaperFileUrl,
  getProviderSettingsApi,
  getTranslatePreviewApi,
  getTranslatedPdfUrl,
  listNotesApi,
  listTranslationsApi,
  normalizeApiBaseUrl,
  retryJobApi,
  translateChapterApi,
  translatePaperApi,
  translateParagraphApi,
  translateSelectionApi,
  unlockLlmApi,
  updateLlmPasswordApi,
  updateTranslationApi,
} from "./client";
import {
  getLlmAuthSnapshot,
  getLlmToken,
  getSelectedLlmModel,
  lockLlmAccess,
  setLlmToken,
  setSelectedLlmModel,
} from "./llmAuth";

const SAMPLE_ANCHOR = {
  paragraph_id: "p1",
  paragraph_ids: ["p1"],
  page: 1,
  char_start: 0,
  char_end: 10,
  text_hash: "h1",
  prefix: "",
  suffix: "",
  quote: "Hello world",
};

describe("API URL centralization", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("normalizes VITE_API_BASE_URL origin and rejects non-origin / non-http(s) values", () => {
    expect(normalizeApiBaseUrl("")).toBe("");
    expect(normalizeApiBaseUrl("  https://api.example.com/  ")).toBe("https://api.example.com");
    expect(normalizeApiBaseUrl("http://127.0.0.1:8765")).toBe("http://127.0.0.1:8765");

    expect(() => normalizeApiBaseUrl("javascript:alert(1)")).toThrow();
    expect(() => normalizeApiBaseUrl("ftp://api.example.com")).toThrow();
    expect(() => normalizeApiBaseUrl("https://api.example.com/v1")).toThrow();
    expect(() => normalizeApiBaseUrl("https://api.example.com///")).toThrow();
    expect(() => normalizeApiBaseUrl("https://api.example.com?foo=1")).toThrow();
    expect(() => normalizeApiBaseUrl("https://api.example.com#hash")).toThrow();
    expect(() => normalizeApiBaseUrl("https://user:pass@api.example.com")).toThrow();
    expect(() => normalizeApiBaseUrl("api.example.com")).toThrow();

    expect(buildApiUrl("/api/health", "")).toBe("/api/health");
    expect(buildApiUrl("/api/health", "https://api.example.com/")).toBe(
      "https://api.example.com/api/health"
    );
    expect(getPaperFileUrl("paper-1", "https://api.example.com/")).toBe(
      "https://api.example.com/api/papers/paper-1/file"
    );
    expect(() => buildApiUrl("https://evil.example.com/api/health", "https://api.example.com")).toThrow();
    expect(() => buildApiUrl("//evil.example.com/api/health", "")).toThrow();
  });

  it("uses VITE_API_BASE_URL across fetch, export, health check, and translated PDF URL with engine query", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://backend.example.com/");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ ok: true, items: [], translation: { id: "t1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    await checkHealthApi();
    expect(fetchSpy).toHaveBeenCalledWith("https://backend.example.com/api/health");

    await apiFetch("/api/papers/current");
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://backend.example.com/api/papers/current",
      undefined
    );

    await listTranslationsApi("p-9", "ch-1", "ai");
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://backend.example.com/api/papers/p-9/translations?engine=ai&chapter_id=ch-1",
      undefined
    );

    await getTranslatePreviewApi("p-9", "chapter", "ch-1", "ai");
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://backend.example.com/api/papers/p-9/translate-preview?scope=chapter&engine=ai&chapter_id=ch-1",
      undefined
    );

    await updateTranslationApi("p-9", "para-1", "中文", "ai");
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://backend.example.com/api/papers/p-9/translations/para-1?engine=ai",
      expect.objectContaining({ method: "PATCH" })
    );

    expect(getTranslatedPdfUrl("p-9", 3, true, "ai")).toBe(
      "https://backend.example.com/api/papers/p-9/translated-pdf?v=3&engine=ai&download=1"
    );
    expect(getTranslatedPdfUrl("p-9", 3, false, "default")).toBe(
      "https://backend.example.com/api/papers/p-9/translated-pdf?v=3&engine=default"
    );

    fetchSpy.mockResolvedValueOnce(
      new Response("# Notes", {
        status: 200,
        headers: { "X-PB-Export-Filename": "demo.md" },
      })
    );
    const exp = await exportNotesMarkdownApi("p-9");
    expect(exp.filename).toBe("demo.md");
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://backend.example.com/api/papers/p-9/notes/export.md"
    );
  });
});

describe("In-memory LLM token and strict Bearer scoping", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    lockLlmAccess(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    lockLlmAccess(null);
  });

  it("keeps token strictly in memory, expires on TTL, and clears on relock", () => {
    vi.useFakeTimers();
    setLlmToken("mem-token-123", 10);
    setSelectedLlmModel("auto/deepseek-v4.1-flash");

    expect(getLlmToken()).toBe("mem-token-123");
    expect(getLlmAuthSnapshot().unlocked).toBe(true);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    vi.advanceTimersByTime(10_001);
    expect(getLlmToken()).toBeNull();
    expect(getLlmAuthSnapshot().status).toBe("expired");
    expect(getLlmAuthSnapshot().unlocked).toBe(false);
    expect(getSelectedLlmModel()).toBeNull();

    setLlmToken("mem-token-456", 60);
    expect(getLlmToken()).toBe("mem-token-456");
    lockLlmAccess(null);
    expect(getLlmToken()).toBeNull();
    expect(getLlmAuthSnapshot().status).toBe("locked");
  });

  it("sends Authorization Bearer ONLY to model-related APIs and AI retries", async () => {
    setLlmToken("secret-bearer-token", 300);
    const model = "auto/deepseek-v4.1-flash";
    setSelectedLlmModel(model);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(JSON.stringify({ job_id: "job-1", notes: [], token: "x", expires_in: 60 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    // Non-model APIs MUST NOT receive Authorization header
    await getProviderSettingsApi();
    await listNotesApi("paper-1");
    await checkHealthApi();
    await unlockLlmApi("pw");
    await updateLlmPasswordApi({ current_password: "001234", new_password: "009876" });
    await translateSelectionApi("paper-1", SAMPLE_ANCHOR, "default");
    await translateChapterApi("paper-1", "ch-1", false, "default");
    await translatePaperApi("paper-1", false, "default");
    await translateParagraphApi("paper-1", "para-1", "default");
    await retryJobApi("job-import", false, false);

    for (const call of fetchSpy.mock.calls) {
      const init = call[1] as RequestInit | undefined;
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBeNull();
      expect(headers.get("X-PB-Model")).toBeNull();
    }

    fetchSpy.mockClear();

    // Model-related APIs MUST receive Authorization: Bearer <token>
    await askQuestionApi("paper-1", {
      question: "What is this?",
      scope_type: "paper",
      answer_language: "zh",
    });
    await explainSelectionApi("paper-1", {
      anchor: SAMPLE_ANCHOR,
      level: "intro",
      answer_language: "zh",
    });
    await translateSelectionApi("paper-1", SAMPLE_ANCHOR, "ai");
    await translateChapterApi("paper-1", "ch-1", false, "ai");
    await translatePaperApi("paper-1", false, "ai");
    await translateParagraphApi("paper-1", "para-1", "ai");
    await retryJobApi("job-ask", false, true);

    expect(fetchSpy).toHaveBeenCalledTimes(7);
    for (const call of fetchSpy.mock.calls) {
      const init = call[1] as RequestInit | undefined;
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer secret-bearer-token");
      expect(headers.get("X-PB-Model")).toBe(model);
    }

    await getModelsApi();
    const catalogHeaders = new Headers(fetchSpy.mock.lastCall?.[1]?.headers);
    expect(catalogHeaders.get("Authorization")).toBe("Bearer secret-bearer-token");
    expect(catalogHeaders.get("X-PB-Model")).toBeNull();

    setSelectedLlmModel(null);
    await retryJobApi("job-ask", false, true);
    expect(new Headers(fetchSpy.mock.lastCall?.[1]?.headers).get("X-PB-Model")).toBeNull();
  });

  it("blocks external URLs and non-/api paths from obtaining the LLM token", async () => {
    setLlmToken("secret-bearer-token", 300);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await expect(
      apiFetch("https://evil.example.com/api/papers/p1/ask", { method: "POST" }, { useLlmAuth: true })
    ).rejects.toThrow();
    await expect(
      apiFetch("/not-api/ask", { method: "POST" }, { useLlmAuth: true })
    ).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("includes mt_consent:true only when explicitly approved for default MT", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ job_id: "j1" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      })
    );

    await translateSelectionApi("paper-1", SAMPLE_ANCHOR, "default", false);
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).not.toHaveProperty("mt_consent");

    await translateSelectionApi("paper-1", SAMPLE_ANCHOR, "default", true);
    expect(JSON.parse(String(fetchSpy.mock.calls[1][1]?.body))).toMatchObject({
      engine: "default",
      mt_consent: true,
    });

    await translateChapterApi("paper-1", "ch-1", false, "ai", true);
    expect(JSON.parse(String(fetchSpy.mock.calls[2][1]?.body))).not.toHaveProperty("mt_consent");
  });

  it("expires in-memory token automatically on 401 LLM_PASSWORD_REQUIRED from model API", async () => {
    setLlmToken("stale-token", 300);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: "LLM_PASSWORD_REQUIRED", message: "令牌已失效" },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      )
    );

    await expect(
      askQuestionApi("paper-1", {
        question: "Q",
        scope_type: "paper",
        answer_language: "zh",
      })
    ).rejects.toThrow("令牌已失效");

    expect(getLlmToken()).toBeNull();
    expect(getLlmAuthSnapshot().status).toBe("expired");
  });

  it("ignores an authentication error from an earlier session", async () => {
    setLlmToken("first-test-session", 300);
    let respond!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(
      () => new Promise<Response>((resolve) => { respond = resolve; })
    );
    const pending = getModelsApi();
    setLlmToken("second-test-session", 300);
    setSelectedLlmModel("auto/deepseek-v4.1-flash");

    respond(Response.json({ error: { code: "LLM_PASSWORD_REQUIRED", message: "已过期" } }, { status: 401 }));

    await expect(pending).rejects.toMatchObject({ status: 401, staleAuth: true });
    expect(getLlmToken()).toBe("second-test-session");
    expect(getSelectedLlmModel()).toBe("auto/deepseek-v4.1-flash");
  });

  it("preserves leading zeros and does NOT invalidate in-memory token when PUT /api/settings/password fails", async () => {
    setLlmToken("valid-mem-token", 300);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: "INVALID_PASSWORD", message: "当前密码错误" },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      )
    );

    await expect(
      updateLlmPasswordApi({ current_password: "001234", new_password: "005678" })
    ).rejects.toThrow("当前密码错误");

    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/settings/password",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ current_password: "001234", new_password: "005678" }),
      })
    );
    const headers = new Headers(fetchSpy.mock.calls[0][1]?.headers);
    expect(headers.get("Authorization")).toBeNull();

    // Failed password update must NOT treat existing unlocked LLM token as expired
    expect(getLlmToken()).toBe("valid-mem-token");
    expect(getLlmAuthSnapshot().status).toBe("unlocked");
  });
});
