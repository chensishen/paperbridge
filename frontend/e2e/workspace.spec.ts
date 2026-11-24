import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../backend/tests/fixtures/paper_outline.pdf",
);

test.describe.configure({ mode: "serial" });

async function openFixture(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "导入论文" }).click();
  await page.locator('input[type="file"]').setInputFiles(fixturePath);
  await expect(page.locator(".dialog")).toBeHidden({ timeout: 12_000 });
  await expect(page.locator(".paper-title")).toContainText("BridgeNet");
  await expect(page.locator(".toast")).toBeVisible({ timeout: 5_000 });
  await expect(page.locator(".toast")).toBeHidden({ timeout: 6_000 });
}

async function goToPage(page: import("@playwright/test").Page, value: number) {
  await page.locator("#page-input").fill(String(value));
  await page.locator("#page-input").press("Enter");
  await expect(page.locator(`[data-page="${value}"] .page-text`)).toBeVisible({
    timeout: 10_000,
  });
}

async function selectEncoderSentence(page: import("@playwright/test").Page) {
  await goToPage(page, 5);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-page="5"] .page-text span',
          ),
        ).some((span) => span.textContent?.startsWith("The encoder stacks")),
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    const spans = Array.from(
      document.querySelectorAll<HTMLElement>('[data-page="5"] .page-text span'),
    );
    const first = spans.find((span) =>
      span.textContent?.startsWith("The encoder stacks"),
    );
    if (!first) throw new Error("selection target not found");
    const range = document.createRange();
    range.selectNodeContents(first);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await expect(page.locator('[data-page="5"] .paragraph-highlight.selection').first()).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-24T10:00:00Z"));
});

test("S1 imports a paper and renders the reading workspace", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "把 AI 回答放回论文原文里" })).toBeVisible();
  await openFixture(page);
  await goToPage(page, 5);
  await page.waitForTimeout(700);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByText("PDF 目录", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: /选中文本/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(page).toHaveScreenshot("reader-workspace.png", {
    animations: "disabled",
    maxDiffPixelRatio: 0.01,
    mask: [page.locator(".task-card")],
  });
});

test("S2 answers from a selection with validated evidence", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".paper-title")).toContainText("BridgeNet");
  await selectEncoderSentence(page);
  await expect(page.locator(".scope-preview")).toContainText("选中文本 · 第 5 页");
  await page.locator(".selection-toolbar").getByRole("button", { name: "提问", exact: true }).click();
  await page.locator("#ask-input").fill("What architecture does the encoder use?");
  await page.locator(".ask-composer").getByRole("button", { name: "提交问题" }).click();
  const answer = page
    .locator(".answer-card")
    .filter({ hasText: "What architecture does the encoder use?" })
    .first();
  await expect(answer).toBeVisible({ timeout: 12_000 });
  await expect(answer.locator(".support-badge")).toContainText("已有证据");
  await expect(answer.locator(".evidence-card")).toHaveCount(2);
  await expect(page.locator('[data-page="5"] .paragraph-highlight.selection').first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot("range-question.png", {
    animations: "disabled",
    maxDiffPixelRatio: 0.01,
    maskColor: "#fbfcfc",
    mask: [page.locator(".task-card")],
  });
  await answer.getByRole("button", { name: "保存为笔记" }).click();
  await expect(page.getByRole("tab", { name: /笔记/ })).toHaveAttribute("aria-selected", "true");
});

test("S4 previews export and supports responsive drawers", async ({ page, request }) => {
  const current = await request.get("/api/papers/current");
  const currentBody = await current.json();
  const paperId = currentBody.paper.id as string;
  const paragraphsResponse = await request.get(
    `/api/papers/${paperId}/paragraphs?page=5`,
  );
  const paragraphs = await paragraphsResponse.json();
  const second = paragraphs.find((item: { kind: string }) => item.kind === "body");
  const anchorResponse = await request.post(
    `/api/papers/${paperId}/anchors/resolve`,
    {
      data: { page: 5, text: second.text, prefix: "", suffix: "" },
    },
  );
  const anchor = await anchorResponse.json();
  const noAssist = await request.post(`/api/papers/${paperId}/notes`, {
    data: { anchor, annotation: "没有辅助内容的原文笔记。" },
  });
  const invalid = await request.post(`/api/papers/${paperId}/notes`, {
    data: { anchor, annotation: "这条笔记稍后会模拟锚点失效。" },
  });
  const invalidBody = await invalid.json();
  await request.post(`/api/_test/break-anchor/${invalidBody.id}`);

  await page.goto("/");
  await expect(page.locator(".paper-title")).toContainText("BridgeNet");
  await page.getByRole("tab", { name: /笔记/ }).click();
  await expect(page.locator(".note-card")).toHaveCount(3);
  await expect(page.locator(".note-card .status-chip.warning")).toContainText("锚点失效");
  await page.getByRole("button", { name: "导出" }).click();
  await expect(page.locator(".dialog")).toContainText("笔记预览");
  await expect(page.locator(".preview-meta")).toContainText("3 条笔记");
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot("note-preview.png", {
    animations: "disabled",
    maxDiffPixelRatio: 0.01,
  });
  await page.getByRole("button", { name: "取消" }).click();

  await page.setViewportSize({ width: 640, height: 720 });
  await expect
    .poll(() =>
      page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      })),
    )
    .toEqual({ scroll: 640, client: 640 });
  const assistantToggle = page.getByRole("button", { name: /助手/ });
  if ((await assistantToggle.getAttribute("aria-expanded")) === "true") {
    await assistantToggle.click();
  }
  await expect(page.locator(".assistant")).toBeHidden();
  await assistantToggle.click();
  await expect(page.locator(".assistant")).toBeVisible();
  await page.locator(".drawer-scrim").click({ position: { x: 10, y: 10 } });
  const sidebarToggle = page.getByRole("button", { name: /目录栏/ });
  if ((await sidebarToggle.getAttribute("aria-expanded")) === "true") {
    await sidebarToggle.click();
  }
  await sidebarToggle.click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 720 });
  await expect
    .poll(() =>
      page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      })),
    )
    .toEqual({ scroll: 320, client: 320 });
  expect(noAssist.status()).toBe(201);
});

test("axe reports no serious or critical WCAG issues", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".paper-title")).toContainText("BridgeNet");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  const severe = results.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );
  expect(severe).toEqual([]);
});
