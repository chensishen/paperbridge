import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

const FIXTURES_DIR = path.resolve(process.cwd(), "../backend/tests/fixtures");

async function importViaApi(
  request: import("@playwright/test").APIRequestContext,
  filename: string
): Promise<string> {
  const buf = fs.readFileSync(path.join(FIXTURES_DIR, filename));
  const res = await request.post("/api/papers/import", {
    multipart: {
      file: { name: filename, mimeType: "application/pdf", buffer: buf },
    },
  });
  const { job_id } = (await res.json()) as { job_id: string };
  for (let i = 0; i < 120; i++) {
    const j = await (await request.get(`/api/jobs/${job_id}`)).json();
    if (j.status === "succeeded") return j.result.paper_id as string;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Import timeout for ${filename}`);
}

async function selectPartialTextOnPage(
  page: import("@playwright/test").Page,
  pageNumber: number,
  substring: string
): Promise<void> {
  const pageLocator = page.getByTestId(`pb-pdf-page-${pageNumber}`);
  await pageLocator.locator(".textLayer span").first().waitFor({ timeout: 10000 });
  const ok = await pageLocator.evaluate((el, needle) => {
    const spans = Array.from(el.querySelectorAll<HTMLElement>(".textLayer span"));
    for (const sp of spans) {
      const txt = sp.textContent || "";
      const idx = txt.toLowerCase().indexOf(needle.toLowerCase());
      if (idx !== -1 && sp.firstChild) {
        const range = document.createRange();
        range.setStart(sp.firstChild, idx);
        range.setEnd(sp.firstChild, Math.min(txt.length, idx + needle.length));
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        sp.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return true;
      }
    }
    return false;
  }, substring);
  expect(ok).toBe(true);
}

test("Clean paper (zero unsolicited badges), smart word/sentence/paragraph selection, and interactive highlight marks", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  const paperId = await importViaApi(request, "paper_outline.pdf");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("pb-pdf-page-1")).toBeVisible();

  // 1. Navigate to formula page 6 -> ZERO unsolicited formula badges or annotations on paper!
  const pageInput = page.getByTestId("pb-page-input");
  await pageInput.fill("6");
  await pageInput.press("Enter");
  await expect(page.getByTestId("pb-pdf-page-6").locator(".textLayer span").first()).toBeVisible();
  await expect(page.getByTestId("pb-page-formula-badge")).toHaveCount(0);
  await expect(page.locator(".pb-mark-highlight")).toHaveCount(0);

  // 2a. Top toolbar contains the `选区 [词] [句] [段]` switcher! Normal drag preserves exact text.
  await expect(page.getByRole("banner").getByTestId("pb-topbar-selection-unit")).toBeVisible();
  await pageInput.fill("5");
  await pageInput.press("Enter");
  await selectPartialTextOnPage(page, 5, "twelve identical");
  await expect(page.getByTestId("pb-selection-toolbar")).toBeVisible();
  await expect(page.getByTestId("pb-selection-toolbar")).toHaveAttribute(
    "data-selected-text",
    "twelve identical"
  );
  // Selection toolbar is a compact floating dropdown with NO right-side text preview and NO duplicate Save!
  await expect(page.getByTestId("pb-selection-preview-text")).toHaveCount(0);
  await expect(page.getByTestId("pb-selection-toolbar").getByRole("button", { name: "保存" })).toHaveCount(0);
  const tbBox = await page.getByTestId("pb-selection-toolbar").boundingBox();
  expect((tbBox?.y ?? 0)).toBeGreaterThan(80);
  expect((tbBox?.width ?? 999)).toBeLessThan(360);

  // 2b. Double-click triggers smart word/sentence/paragraph snapping ("identic" -> "identical")!
  const page5 = page.getByTestId("pb-pdf-page-5");
  await page5.evaluate(() => {
    const spans = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="pb-pdf-page-5"] .textLayer span'));
    for (const sp of spans) {
      const txt = sp.textContent || "";
      const idx = txt.toLowerCase().indexOf("identic");
      if (idx !== -1 && sp.firstChild) {
        const range = document.createRange();
        range.setStart(sp.firstChild, idx);
        range.setEnd(sp.firstChild, idx + 7);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        const r = range.getBoundingClientRect();
        sp.dispatchEvent(
          new MouseEvent("dblclick", {
            bubbles: true,
            detail: 2,
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
          })
        );
        break;
      }
    }
  });
  await expect(page.getByTestId("pb-selection-toolbar")).toBeVisible();
  await expect(page.getByTestId("pb-unit-word")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("pb-selection-toolbar")).toHaveAttribute(
    "data-selected-text",
    /identical/
  );

  // Switch unit to Sentence ("句") and Paragraph ("段") in 1 click!
  await page.getByTestId("pb-unit-sentence").click();
  await expect(page.getByTestId("pb-unit-sentence")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("pb-selection-toolbar")).toHaveAttribute(
    "data-selected-text",
    /The encoder stacks twelve identical/
  );

  await page.getByTestId("pb-unit-paragraph").click();
  await expect(page.getByTestId("pb-unit-paragraph")).toHaveAttribute("aria-pressed", "true");

  // Switch back to Sentence and Mark it ("标记") with a custom note!
  await page.getByTestId("pb-unit-sentence").click();
  await page.getByTestId("pb-toolbar-mark-btn").click();
  await expect(page.getByTestId("pb-mark-composer")).toBeVisible();
  await page.getByTestId("pb-mark-note-input").fill("编码器共堆叠 12 层，重点关注");
  await page.getByTestId("pb-mark-submit-btn").click();

  // 3. After marking -> toolbar closes, yellow highlight appears on PDF, clicking highlight displays mark popover!
  await expect(page.getByTestId("pb-selection-toolbar")).toHaveCount(0);
  const notesRes = await (await request.get(`/api/papers/${paperId}/notes`)).json();
  expect(notesRes.notes.length).toBe(1);
  const markId = notesRes.notes[0].id as string;

  const markHighlight = page.getByTestId(`pb-mark-highlight-${markId}`);
  await expect(markHighlight).toBeVisible();
  await markHighlight.click();

  const popover = page.getByTestId("pb-mark-popover");
  await expect(popover).toBeVisible();
  await expect(page.getByTestId("pb-mark-popover-quote")).toContainText(
    "The encoder stacks twelve identical layers"
  );
  await expect(page.getByTestId("pb-mark-popover-textarea")).toHaveValue(
    "编码器共堆叠 12 层，重点关注"
  );

  // Edit mark annotation directly inside the popover & verify persistence across reload!
  await page.getByTestId("pb-mark-popover-textarea").fill("已更新的标记说明：12层相同结构");
  await page.getByTestId("pb-mark-save-btn").click();
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);

  await page.reload();
  const markAfterReload = page.getByTestId(`pb-mark-highlight-${markId}`);
  await expect(markAfterReload).toBeVisible();
  await markAfterReload.click();
  await expect(page.getByTestId("pb-mark-popover-textarea")).toHaveValue(
    "已更新的标记说明：12层相同结构"
  );
});
