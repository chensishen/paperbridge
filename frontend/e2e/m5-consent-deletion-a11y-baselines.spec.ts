import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { APIRequestContext, expect, Page, test } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, "../../backend/tests/fixtures");

async function importFixture(request: APIRequestContext, fileName = "paper_outline.pdf"): Promise<string> {
  const buf = fs.readFileSync(path.join(fixturesDir, fileName));
  const resp = await request.post("/api/papers/import", {
    multipart: {
      file: {
        name: fileName,
        mimeType: "application/pdf",
        buffer: buf,
      },
    },
  });
  const { job_id } = await resp.json();
  for (let i = 0; i < 60; i++) {
    const job = await (await request.get(`/api/jobs/${job_id}`)).json();
    if (job.status === "succeeded") return job.result.paper_id as string;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Import timed out");
}

async function selectSpanOnPage(page: Page, pageNum: number, substring: string) {
  const pageLoc = page.getByTestId(`pb-pdf-page-${pageNum}`);
  await expect(pageLoc.locator(".textLayer span").first()).toBeVisible({ timeout: 10000 });
  await page.evaluate(
    ({ pNum, sub }) => {
      const container = document.querySelector(`[data-testid="pb-pdf-page-${pNum}"] .textLayer`);
      if (!container) throw new Error("No textLayer");
      const spans = Array.from(container.querySelectorAll("span"));
      const target = spans.find((s) => (s.textContent || "").includes(sub)) ?? spans[0];
      if (!target || !target.firstChild) throw new Error("No target span");
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      container.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    },
    { pNum: pageNum, sub: substring }
  );
}

test("T-40, T-42, T-43, T-68, T-69(E): cloud consent lifecycle, draft retention, and 4-state paper deletion UI", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  const paperId = await importFixture(request, "paper_outline.pdf");

  // Switch backend to fake_cloud with test password for unlock, consent & remote deletion testing
  await request.post("/api/_test/set-provider", {
    data: { provider: "fake_cloud", llm_password: "e2e-cloud-password" },
  });
  await request.post("/api/_test/fake-cloud", {
    data: { reset: true, request_status: "pending", check_status: "confirmed" },
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("pb-pdf-page-1")).toBeVisible();
  await expect(page.getByTestId("pb-llm-locked-banner")).toBeVisible();

  // Verify wrong password is rejected, then valid password unlocks and triggers cloud consent
  await page.getByTestId("pb-scope-radio-paper").click();
  await page.getByTestId("pb-ask-input").fill("What is BridgeNet?");
  await page.getByTestId("pb-ask-submit-btn").click();

  const unlockDlg = page.getByTestId("pb-unlock-dialog");
  await expect(unlockDlg).toBeVisible();
  await page.getByTestId("pb-unlock-password-input").fill("wrong-password");
  await page.getByTestId("pb-unlock-submit-btn").click();
  await expect(page.getByTestId("pb-unlock-error")).toBeVisible();

  await page.getByTestId("pb-unlock-password-input").fill("e2e-cloud-password");
  await page.getByTestId("pb-unlock-submit-btn").click();
  await expect(unlockDlg).toHaveCount(0);

  // T-40: without consent, submitting pops ConsentDialog; denying yields CONSENT_DENIED while reading/search stay usable (T-42)
  const consentDlg = page.getByTestId("pb-consent-dialog");
  await expect(consentDlg).toBeVisible();
  await expect(consentDlg).toContainText("fake_cloud");
  await expect(consentDlg).toContainText("第三方服务");
  await page.getByTestId("pb-consent-deny").click();
  await expect(page.locator('[data-job-status="failed"]').first()).toContainText("尚未授权", { timeout: 10000 });

  // T-68: edit-and-retry puts question back into ask input without losing page/zoom
  await page.locator('[data-job-status="failed"]').first().getByRole("button", { name: "编辑后重试" }).click();
  await expect(page.getByTestId("pb-ask-input")).toHaveValue("What is BridgeNet?");

  // T-42: local search & reading still work after denying cloud consent
  await page.getByTestId("pb-search-input").fill("self-attention");
  await page.getByTestId("pb-search-submit").click();
  await expect(page.getByTestId("pb-search-count")).toContainText("命中");

  // T-43: allow session -> succeeds without re-prompting on 2nd submit; revoking in Settings prompts again
  await page.getByTestId("pb-ask-submit-btn").click();
  await expect(page.getByTestId("pb-consent-dialog")).toBeVisible();
  await page.getByTestId("pb-consent-session").click();
  await expect(page.getByTestId("pb-answer-list").locator("article").first()).toContainText("What is BridgeNet?", {
    timeout: 10000,
  });

  await page.getByTestId("pb-ask-input").fill("Second question without prompt");
  await page.getByTestId("pb-ask-submit-btn").click();
  await expect(page.getByTestId("pb-consent-dialog")).toHaveCount(0);
  await expect(page.getByTestId("pb-answer-list").locator("article").first()).toContainText(
    "Second question without prompt",
    { timeout: 10000 }
  );

  // Revoke consent in SettingsPanel
  await page.getByTestId("pb-settings-btn").click();
  await page.getByTestId("pb-revoke-consent-btn").click();
  await page.getByTestId("pb-settings-close-btn").click();
  await page.getByTestId("pb-ask-input").fill("Prompt again after revoke");
  await page.getByTestId("pb-ask-submit-btn").click();
  await expect(page.getByTestId("pb-consent-dialog")).toBeVisible();
  await page.getByTestId("pb-consent-deny").click();

  // T-69(E): delete paper via Settings -> confirmation lists counts & cloud status -> local_cleared + pending -> refresh -> confirmed
  await page.getByTestId("pb-settings-btn").click();
  await page.getByTestId(`pb-delete-paper-btn-${paperId}`).click();
  const delPaperDlg = page.getByTestId("pb-delete-paper-dialog");
  await expect(delPaperDlg).toBeVisible();
  await expect(delPaperDlg).toContainText("曾发送至云端提供方");
  await page.getByTestId("pb-dialog-action-confirm-delete-paper").click();

  // Refresh deletion history -> pending transitions to confirmed
  await page.getByTestId("pb-refresh-deletions-btn").click();
  await expect(page.getByTestId("pb-deletion-history-list")).toContainText("本地已清除");
  await expect(page.getByTestId("pb-deletion-history-list")).toContainText("云端已确认删除");
  await page.getByTestId("pb-settings-close-btn").click();

  // Current paper is now null -> shows inline import area!
  await expect(page.getByText("导入英文论文 PDF")).toBeVisible();
});

test("T-44, T-45, T-46, T-47, T-74, T-75: offline zero external requests, keyboard-only flow, 200%/400% reflow, axe & WCAG checks", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  await importFixture(request, "paper_outline.pdf");

  // T-44: intercept ALL non-localhost requests -> must be 0!
  const blockedExternal: string[] = [];
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    if (
      url.startsWith("http://127.0.0.1:") ||
      url.startsWith("http://localhost:") ||
      url.startsWith("blob:") ||
      url.startsWith("data:")
    ) {
      await route.continue();
    } else {
      blockedExternal.push(url);
      await route.abort("blockedbyclient");
    }
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("pb-pdf-page-1")).toBeVisible();

  // T-45: Keyboard-only flow: focus reader -> J/J/J (land on body paragraph) -> Enter -> toolbar Ask -> submit -> evidence jump -> Alt+Left -> save note -> export preview
  await page.getByTestId("pb-reader-scroll").focus();
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pb-selection-toolbar")).toBeVisible();
  await expect(page.getByTestId("pb-selection-toolbar").getByRole("button", { name: "解释" })).toBeFocused();
  await page.keyboard.press("ArrowRight"); // move to 提问
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pb-ask-input")).toBeFocused();
  await page.keyboard.type("Keyboard only question");
  await page.keyboard.press("Enter");

  const ansCard = page.getByTestId("pb-answer-list").locator("article").first();
  await expect(ansCard).toContainText("Keyboard only question", { timeout: 10000 });
  await ansCard.getByRole("button", { name: "定位" }).first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pb-active-highlight")).toBeAttached();

  // T-74: Alt+ArrowLeft returns position and does NOT navigate browser history back
  const urlBefore = page.url();
  await page.keyboard.press("Alt+ArrowLeft");
  expect(page.url()).toBe(urlBefore);
  await expect(page.getByTestId("pb-active-highlight")).toHaveCount(0);

  // Save answer as note & open export preview
  await ansCard.getByRole("button", { name: "保存为笔记" }).click();
  await expect(page.getByTestId("pb-notes-panel")).toBeVisible();
  await page.getByTestId("pb-open-export-preview-btn").click();
  await expect(page.getByTestId("pb-export-preview-dialog")).toBeVisible();

  // T-47: axe-core scan on ExportPreview & workspace in BOTH light and dark themes (0 serious/critical!)
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    const axeModal = await new AxeBuilder({ page }).analyze();
    const badModal = axeModal.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(badModal, `axe violations in ${theme} ExportPreview: ${JSON.stringify(badModal)}`).toEqual([]);
  }
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pb-export-preview-dialog")).toHaveCount(0);

  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    const axeMain = await new AxeBuilder({ page }).analyze();
    const badMain = axeMain.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(badMain, `axe violations in ${theme} workspace: ${JSON.stringify(badMain)}`).toEqual([]);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));

  // T-74: programmatic WCAG checks (target size >= 24x24, text spacing, single-key shortcut disable)
  const smallTargets = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll<HTMLElement>("button:not([disabled])"));
    return btns
      .filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (r.width < 24 || r.height < 24);
      })
      .map((b) => ({ text: b.textContent?.trim(), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }));
  });
  expect(smallTargets).toEqual([]);

  // Disable single-key shortcuts -> `/` must NOT focus search box, while `Alt+]` still toggles assistant
  await page.getByTestId("pb-settings-btn").click();
  await page.getByTestId("pb-single-key-toggle").uncheck();
  await page.getByTestId("pb-settings-close-btn").click();
  await page.getByTestId("pb-reader-scroll").focus();
  await page.keyboard.press("/");
  await expect(page.getByTestId("pb-search-input")).not.toBeFocused();
  await page.keyboard.press("Alt+]");
  await expect(page.getByTestId("pb-toggle-right-btn")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Alt+]");
  await expect(page.getByTestId("pb-toggle-right-btn")).toHaveAttribute("aria-expanded", "true");

  // T-74: Text spacing override check (no horizontal overflow)
  await page.addStyleTag({
    content: "* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }",
  });
  const overflowAfterSpacing = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(overflowAfterSpacing).toBe(false);

  // T-46: 640x720 (200% zoom) and 320x720 (400% reflow) have zero document-level horizontal overflow
  for (const width of [640, 320]) {
    await page.setViewportSize({ width, height: 720 });
    await page.waitForTimeout(100);
    const hasHorizOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(hasHorizOverflow, `Horizontal overflow at width ${width}`).toBe(false);
    // Drawers open and close cleanly
    await page.getByTestId("pb-toggle-left-btn").click();
    await expect(page.getByTestId("pb-toggle-left-btn")).toHaveAttribute("aria-expanded", "true");
    await page.getByTestId("pb-toggle-left-btn").click();
  }

  // T-44: Zero external network requests throughout the entire session!
  expect(blockedExternal).toEqual([]);
});

test("T-70 (S1), T-71 (S2), T-72 (S4): deterministic screenshot baselines under fixed clock and reduced motion", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  await request.post("/api/_test/set-clock", { data: { now: "2026-11-24T10:00:00Z" } });
  const paperId = await importFixture(request, "paper_outline.pdf");

  await page.clock.setFixedTime("2026-11-24T10:00:00Z");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-theme", "light");
    return document.fonts.ready;
  });

  // T-70 S1: Reading workspace — page 5, 100% zoom, TOC highlights "2.1 Encoder", assistant empty, no selection
  await page.getByRole("button", { name: /2\.1 Encoder/ }).click();
  await expect(page.getByTestId("pb-page-input")).toHaveValue("5");
  await page.getByTestId("pb-return-pos-btn").locator("..").getByRole("button", { name: "关闭返回原位置提示" }).click();
  await expect(page.getByTestId("pb-pdf-page-5").locator(".textLayer span").first()).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId("pb-toc-source")).toHaveText("PDF 目录");
  await expect(page.getByTestId("pb-assistant-empty")).toBeVisible();
  await expect(page).toHaveScreenshot("s1-reading-workspace.png", { maxDiffPixelRatio: 0.01 });

  // T-71 S2: Scoped QA — select p.5 2.1 first paragraph, ask with selection scope -> supported with 2 evidence cards & visible selection mark
  await selectSpanOnPage(page, 5, "twelve identical layers");
  await page.getByTestId("pb-selection-toolbar").getByRole("button", { name: "提问" }).click();
  await page.getByTestId("pb-ask-input").fill("What does the encoder stack?");
  await page.getByTestId("pb-ask-submit-btn").click();
  const s2Card = page.getByTestId("pb-answer-list").locator("article").first();
  await expect(s2Card).toContainText("已有证据", { timeout: 10000 });
  await expect(s2Card.locator('[data-testid^="pb-evidence-card-"]')).toHaveCount(2);
  await expect(page.getByTestId("pb-selection-mark").first()).toBeVisible();
  await expect(page).toHaveScreenshot("s2-scoped-qa.png", { maxDiffPixelRatio: 0.01 });

  // T-72 S4: Notes preview — 3 notes (1 broken anchor, 1 with answer assist, 1 plain), ExportPreview open
  const answers = (await (await request.get(`/api/papers/${paperId}/answers`)).json()).answers;
  const anc1 = (
    await (
      await request.post(`/api/papers/${paperId}/anchors/resolve`, {
        data: { page: 1, text: "BridgeNet introduces a deterministic neural sequence architecture" },
      })
    ).json()
  ).anchor;
  const anc5 = (
    await (
      await request.post(`/api/papers/${paperId}/anchors/resolve`, {
        data: { page: 5, text: "The encoder stacks twelve identical layers in sequence" },
      })
    ).json()
  ).anchor;
  const anc7 = (
    await (
      await request.post(`/api/papers/${paperId}/anchors/resolve`, {
        data: { page: 7, text: "The decoder comprises ten stacked layers" },
      })
    ).json()
  ).anchor;

  await request.post(`/api/papers/${paperId}/notes`, { data: { anchor: anc1, annotation: "第一条纯批注笔记" } });
  await request.post(`/api/papers/${paperId}/notes`, { data: { anchor: anc5, assist_ref: answers[0].id, annotation: "带问答依据的笔记" } });
  const brokenCreated = (
    await (await request.post(`/api/papers/${paperId}/notes`, { data: { anchor: anc7, annotation: "锚点失效测试笔记" } })).json()
  ).note;
  await request.post(`/api/_test/break-anchor/${brokenCreated.id}`);

  await page.reload();
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-theme", "light");
    return document.fonts.ready;
  });
  await page.getByRole("tab", { name: "笔记" }).click();
  await expect(page.getByTestId(`pb-note-broken-badge-${brokenCreated.id}`)).toBeVisible();
  await page.getByTestId("pb-open-export-preview-btn").click();
  await expect(page.getByTestId("pb-export-preview-dialog")).toBeVisible();
  await expect(page.getByTestId("pb-export-notes-count")).toContainText("3 条笔记");
  await expect(page).toHaveScreenshot("s4-notes-preview.png", { maxDiffPixelRatio: 0.01 });
});
