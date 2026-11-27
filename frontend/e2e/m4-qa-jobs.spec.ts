import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APIRequestContext, expect, Page, test } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, "../../backend/tests/fixtures");

async function importOutlinePaper(request: APIRequestContext): Promise<string> {
  const buf = fs.readFileSync(path.join(fixturesDir, "paper_outline.pdf"));
  const resp = await request.post("/api/papers/import", {
    multipart: {
      file: {
        name: "paper_outline.pdf",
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
  throw new Error("Import timeout");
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

test("T-23, T-26, T-32, T-33, T-38, T-58, T-59, T-60, T-61: scoped QA, explain levels/lang, evidence jump & return, save answer as note", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  const paperId = await importOutlinePaper(request);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("pb-assistant-empty")).toBeVisible();

  // T-58: without selection, selection radio is aria-disabled=true with tooltip reason (no inline clutter line)
  await expect(page.getByTestId("pb-scope-radio-selection")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("pb-scope-radio-selection")).toHaveAttribute("title", /请先在原文中选择文本/);
  await expect(page.getByTestId("pb-scope-reason-selection")).toHaveCount(0);

  // Jump to page 5 and select paragraph 1 of 2.1 Encoder
  const pageInput = page.getByTestId("pb-page-input");
  await pageInput.fill("5");
  await pageInput.press("Enter");
  await selectSpanOnPage(page, 5, "twelve identical layers");
  await expect(page.getByTestId("pb-selection-toolbar")).toBeVisible();

  // T-33 & T-59: Explain in intro level, then academic level -> both saved with distinct prefixes
  await page.getByTestId("pb-selection-toolbar").getByRole("button", { name: "解释" }).click();
  await expect(page.getByTestId("pb-answer-list").locator("article")).toHaveCount(1, { timeout: 10000 });
  await expect(page.getByTestId("pb-answer-list").locator("article").first()).toContainText("【演示模式·入门】");

  // Switch level to academic & language to en -> persisted in pb:ai-prefs
  await page.getByTestId("pb-level-academic").click();
  await page.getByTestId("pb-answer-lang-select").selectOption("en");
  await selectSpanOnPage(page, 5, "twelve identical layers");
  await page.getByTestId("pb-selection-toolbar").getByRole("button", { name: "解释" }).click();
  await expect(page.getByTestId("pb-answer-list").locator("article")).toHaveCount(2, { timeout: 10000 });
  await expect(page.getByTestId("pb-answer-list").locator("article").first()).toContainText("[Demo mode · Academic]");

  // Selection translation (T-33, T-60: unaffected by answer language)
  await selectSpanOnPage(page, 5, "twelve identical layers");
  await page.getByTestId("pb-selection-toolbar").getByRole("button", { name: "翻译" }).click();
  await expect(page.getByTestId("pb-selection-translation-card").first()).toContainText("【演示译文】");
  await expect(page.getByTestId("pb-selection-translation-card").first()).toContainText("演示模式");
  await expect(page.getByTestId("pb-selection-translation-card").first()).toContainText("p.5");

  // Reload verifies pb:ai-prefs (academic + en) restored (T-60)
  await page.reload();
  await expect(page.getByTestId("pb-level-academic")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("pb-answer-lang-select")).toHaveValue("en");
  await page.getByTestId("pb-answer-lang-select").selectOption("zh");

  // T-23 & T-26: Ask with selection scope, then switch scope selector -> old answer keeps its snapshot scope label
  await pageInput.fill("5");
  await pageInput.press("Enter");
  await selectSpanOnPage(page, 5, "twelve identical layers");
  await page.getByTestId("pb-selection-toolbar").getByRole("button", { name: "提问" }).click();
  await expect(page.getByTestId("pb-scope-radio-selection")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("pb-ask-input").fill("How many layers are in the encoder?");
  await page.getByTestId("pb-ask-submit-btn").click();

  const newestCard = page.getByTestId("pb-answer-list").locator("article").first();
  await expect(newestCard).toContainText("How many layers are in the encoder?", { timeout: 10000 });
  await expect(newestCard).toContainText("选中文本 · 第 5 页");
  await expect(newestCard).toContainText("已有证据");

  // Switch scope selector to paper -> old answer's scope badge stays "选中文本 · 第 5 页" (T-26)
  await page.getByTestId("pb-scope-radio-paper").click();
  await expect(newestCard).toContainText("选中文本 · 第 5 页");

  // T-32 & T-61: Jump to page 1, then click "在原文中查看" on evidence card -> jumps to p.5 with highlight containing quote prefix, then return restores p.1!
  await pageInput.fill("1");
  await pageInput.press("Enter");
  await expect(pageInput).toHaveValue("1");

  const firstEvJump = newestCard.getByRole("button", { name: "在原文中查看" }).first();
  await firstEvJump.click();
  await expect(pageInput).toHaveValue("5");
  const activeHl = page.getByTestId("pb-active-highlight");
  await expect(activeHl).toBeAttached();
  const hlText = (await activeHl.textContent()) ?? "";
  expect(hlText.length).toBeGreaterThanOrEqual(20);

  await page.getByTestId("pb-return-pos-btn").click();
  await expect(pageInput).toHaveValue("1");
  await expect(page.getByTestId("pb-active-highlight")).toHaveCount(0);

  // T-38 & T-63(assist): Save answer as note -> note has read-only AI assist & scope line, export includes 依据 list
  await newestCard.getByRole("button", { name: "保存为笔记" }).click();
  await expect(page.getByTestId("pb-note-assist-readonly")).toBeVisible();
  await expect(page.getByTestId("pb-note-assist-scope")).toContainText("使用范围：选中文本 · 第 5 页");
  const exported = await (await request.get(`/api/papers/${paperId}/notes/export.md`)).text();
  expect(exported).toContain("依据：");
  expect(exported).toContain("- p.5：「");
});

test("T-28, T-29, T-34, T-35, T-67: unsupported/partial evidence, slow cancel, error retry, and collapsed assistant badge", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  await importOutlinePaper(request);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("pb-scope-radio-paper")).toHaveAttribute("aria-disabled", "false");
  await page.getByTestId("pb-scope-radio-paper").click();

  // T-28: [[mock:invalid_evidence]] -> unsupported banner, 0 evidence cards, collapsible details closed by default
  await page.getByTestId("pb-ask-input").fill("Check unsupported [[mock:invalid_evidence]]");
  await page.getByTestId("pb-ask-submit-btn").click();
  const cardUnsupported = page.locator('[data-support-status="unsupported"]').first();
  await expect(cardUnsupported).toBeVisible({ timeout: 10000 });
  await expect(cardUnsupported).toContainText("证据不足：未能在所选范围内找到可核验的原文依据");
  await expect(cardUnsupported.locator('[data-testid^="pb-evidence-card-"]')).toHaveCount(0);
  await expect(cardUnsupported.locator("details")).not.toHaveAttribute("open", "");

  // T-29: [[mock:partial]] -> partial badge + "有 1 条引用未通过校验，已隐藏"
  await page.getByTestId("pb-ask-input").fill("Check partial [[mock:partial]]");
  await page.getByTestId("pb-ask-submit-btn").click();
  const cardPartial = page.locator('[data-support-status="partial"]').first();
  await expect(cardPartial).toBeVisible({ timeout: 10000 });
  await expect(cardPartial).toContainText("有 1 条引用未通过校验，已隐藏");
  await expect(cardPartial.locator('[data-testid^="pb-evidence-card-"]')).toHaveCount(1);

  // T-35: [[mock:error]] -> failed card with retry & edit-and-retry
  await page.getByTestId("pb-ask-input").fill("Trigger fail [[mock:error]]");
  await page.getByTestId("pb-ask-submit-btn").click();
  const failedCard = page.locator('[data-job-status="failed"]').first();
  await expect(failedCard).toBeVisible({ timeout: 10000 });
  await expect(failedCard.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await failedCard.getByRole("button", { name: "编辑后重试" }).click();
  await expect(page.getByTestId("pb-ask-input")).toHaveValue("Trigger fail [[mock:error]]");

  // T-34 & T-67: [[mock:slow]] with assistant collapsed -> shows badge "1 进行中" without auto-expanding, then cancel
  await page.getByTestId("pb-ask-input").fill("Slow task [[mock:slow]]");
  await page.getByTestId("pb-ask-submit-btn").click();
  await page.getByTestId("pb-toggle-right-btn").click();
  await expect(page.getByTestId("pb-toggle-right-btn")).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("pb-assistant-badge")).toContainText("进行中");

  // Re-open assistant and cancel slow job
  await page.getByTestId("pb-toggle-right-btn").click();
  const runningCard = page.locator('[data-job-status="running"], [data-job-status="queued"]').first();
  await expect(runningCard).toBeVisible();
  await runningCard.getByRole("button", { name: "取消" }).click();
  await expect(page.locator('[data-job-status="cancelled"]').first()).toBeVisible({ timeout: 5000 });
});
