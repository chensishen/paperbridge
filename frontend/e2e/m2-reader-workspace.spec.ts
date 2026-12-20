import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APIRequestContext, expect, Page, test } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, "../../backend/tests/fixtures");
const dataDir = process.env.PB_DATA_DIR
  ? path.resolve(process.env.PB_DATA_DIR)
  : path.resolve(__dirname, "../../data/e2e-default");

async function importViaApi(request: APIRequestContext, fileName: string): Promise<string> {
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
  expect(resp.status()).toBe(202);
  const { job_id } = await resp.json();
  for (let i = 0; i < 60; i++) {
    const jr = await request.get(`/api/jobs/${job_id}`);
    const job = await jr.json();
    if (job.status === "succeeded") {
      return job.result.paper_id as string;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Import timed out");
}

async function selectSpanTextOnPage(page: Page, pageNum: number, substring: string) {
  const pageLoc = page.getByTestId(`pb-pdf-page-${pageNum}`);
  await expect(pageLoc.locator(".textLayer span").first()).toBeVisible({ timeout: 10000 });
  await page.evaluate(
    ({ pNum, sub }) => {
      const container = document.querySelector(`[data-testid="pb-pdf-page-${pNum}"] .textLayer`);
      if (!container) throw new Error("No textLayer");
      const spans = Array.from(container.querySelectorAll("span"));
      const target = spans.find((s) => (s.textContent || "").includes(sub)) ?? spans[0];
      if (!target || !target.firstChild) throw new Error("Target span not found");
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

test("T-10, T-11, T-12, T-73(TOC/Search/PageJump): TOC jump, page validation, zoom center, and return position", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  await importViaApi(request, "paper_outline.pdf");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("pb-toc-source")).toHaveText("PDF 目录");

  // T-10: click TOC entry "2.1 Encoder" -> scrolls to page 5 and shows "返回原位置"
  await page.getByRole("button", { name: /2\.1 Encoder/ }).click();
  await expect(page.getByTestId("pb-page-input")).toHaveValue("5");
  await expect(page.getByTestId("pb-return-pos-btn")).toBeVisible();

  // Consecutive jump via page input to page 9 -> keeps initial return position (page 1)!
  const pageInput = page.getByTestId("pb-page-input");
  await pageInput.fill("9");
  await pageInput.press("Enter");
  await expect(pageInput).toHaveValue("9");

  // T-73: click "返回原位置" -> returns to original page 1!
  await page.getByTestId("pb-return-pos-btn").click();
  await expect(pageInput).toHaveValue("1");
  await expect(page.getByTestId("pb-return-pos-btn")).toHaveCount(0);

  // T-11 & T-54: invalid page 0 and 999 -> shows alert and does NOT jump or PUT reading-session
  let putSessionCalls = 0;
  page.on("request", (req) => {
    if (req.method() === "PUT" && req.url().includes("/reading-session")) {
      putSessionCalls += 1;
    }
  });
  await pageInput.fill("0");
  await pageInput.press("Enter");
  await expect(page.getByTestId("pb-inline-nav-error")).toContainText("页码须在 1–12 之间");
  await pageInput.fill("999");
  await pageInput.press("Enter");
  await expect(page.getByTestId("pb-inline-nav-error")).toContainText("页码须在 1–12 之间");
  expect(putSessionCalls).toBe(0);

  // Jump to page 5, test T-12 zoom 50%, 100%, 300%, fit-width keeping page ~5
  await pageInput.fill("5");
  await pageInput.press("Enter");
  await expect(pageInput).toHaveValue("5");

  const zoomSelect = page.getByTestId("pb-zoom-select");
  for (const z of ["50", "100", "300", "fit"]) {
    await zoomSelect.selectOption(z);
    const curVal = Number(await pageInput.inputValue());
    expect(Math.abs(curVal - 5)).toBeLessThanOrEqual(1);
  }
});

test("T-13, T-14, T-15, T-62: full-text search, session restore on reload, selection anchor & formula warning", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  await importViaApi(request, "paper_outline.pdf");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("pb-pdf-page-1")).toBeVisible();

  // T-13: search known term "self-attention" -> hits match, click hit jumps & highlights, Alt+ArrowLeft returns
  const searchInput = page.getByTestId("pb-search-input");
  await searchInput.fill("self-attention");
  await page.getByTestId("pb-search-submit").click();
  await expect(page.getByTestId("pb-search-count")).toContainText("命中");
  await page.getByTestId("pb-search-hit-item").first().click();
  await expect(page.getByTestId("pb-page-input")).toHaveValue("5");
  await expect(page.getByTestId("pb-active-highlight")).toBeAttached();

  // Alt+ArrowLeft returns to page 1 without browser history going back
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.getByTestId("pb-page-input")).toHaveValue("1");

  // Search nonexistent term -> shows empty prompt
  await searchInput.fill("zzznonexistenttoken999");
  await page.getByTestId("pb-search-submit").click();
  await expect(page.getByTestId("pb-search-empty")).toHaveText("没有找到相关内容");

  // T-14: jump to page 7, zoom 150%, wait >600ms for debounced session save, reload -> restores page 7 & 150%
  const pageInput = page.getByTestId("pb-page-input");
  await pageInput.fill("7");
  await pageInput.press("Enter");
  await page.getByTestId("pb-zoom-select").selectOption("150");
  await page.waitForTimeout(750);

  await page.reload();
  await expect(page.getByTestId("pb-page-input")).toHaveValue("7");
  await expect(page.getByTestId("pb-zoom-select")).toHaveValue("150");

  // T-15: select text on page 6 (formula page) -> resolves anchor; selecting formula shows warning
  await page.getByTestId("pb-zoom-select").selectOption("100");
  await pageInput.fill("5");
  await pageInput.press("Enter");
  await selectSpanTextOnPage(page, 5, "twelve identical layers");
  await expect(page.getByTestId("pb-selection-toolbar")).toBeVisible();
  await expect(page.getByTestId("pb-selection-unresolved")).toHaveCount(0);

  // Formula paragraph on page 6 via keyboard or textLayer
  await pageInput.fill("6");
  await pageInput.press("Enter");
  await selectSpanTextOnPage(page, 6, "h(x) =");
  await expect(page.getByTestId("pb-selection-toolbar")).toBeVisible();
  await expect(page.getByTestId("pb-formula-warning")).toContainText("包含公式，AI 结果可能不准确");
});

test("T-50, T-51, T-52: responsive breakpoints (1440/1100/800), panel collapse persistence, and TOC fallback badges", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  await importViaApi(request, "paper_no_outline.pdf");

  // T-50: 1440 wide -> 3 columns side-by-side
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("pb-workspace-body")).toHaveAttribute("data-breakpoint", "wide");
  await expect(page.getByTestId("pb-toc-source")).toHaveText("按标题识别");
  await expect(page.getByTestId("pb-toc-fallback-hint")).toContainText("未找到 PDF 目录");
  await expect(page.getByTestId("pb-left-sidebar").getByText("识别").first()).toBeVisible();

  const leftBox1440 = await page.getByTestId("pb-left-column").boundingBox();
  const rightBox1440 = await page.getByTestId("pb-right-assistant").boundingBox();
  const centerBox1440 = await page.getByTestId("pb-center-column").boundingBox();
  expect(Math.round(leftBox1440?.width ?? 0)).toBe(260);
  expect(Math.round(rightBox1440?.width ?? 0)).toBe(360);
  expect((centerBox1440?.width ?? 0)).toBeGreaterThanOrEqual(480);

  // T-51: type draft in ask input, collapse & expand via Alt+[ and Alt+], reload restores pb:layout
  await page.getByTestId("pb-ask-input").fill("Draft question kept across collapse");
  await page.getByTestId("pb-toggle-right-btn").click();
  await expect(page.getByTestId("pb-toggle-right-btn")).toHaveAttribute("aria-expanded", "false");
  await page.getByTestId("pb-toggle-right-btn").click();
  await expect(page.getByTestId("pb-ask-input")).toHaveValue("Draft question kept across collapse");

  await page.getByRole("tab", { name: "笔记" }).click();
  await page.getByTestId("pb-toggle-left-btn").click();
  await expect(page.getByTestId("pb-toggle-left-btn")).toHaveAttribute("aria-expanded", "false");

  await page.reload();
  await expect(page.getByTestId("pb-toggle-left-btn")).toHaveAttribute("aria-expanded", "false");
  await page.getByTestId("pb-toggle-left-btn").click();
  await expect(page.getByRole("tab", { name: "笔记" })).toHaveAttribute("aria-selected", "true");

  // T-50: 1100 medium -> assistant collapses by default and overlays when expanded
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(page.getByTestId("pb-workspace-body")).toHaveAttribute("data-breakpoint", "medium");
  await expect(page.getByTestId("pb-toggle-right-btn")).toHaveAttribute("aria-expanded", "false");

  // T-50: 800 narrow -> both sides become drawers without altering center scroll position
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(page.getByTestId("pb-workspace-body")).toHaveAttribute("data-breakpoint", "narrow");
  await expect(page.getByTestId("pb-toggle-left-btn")).toHaveAttribute("aria-expanded", "false");

  // T-52: pagerange fallback on paper_flat.pdf
  await importViaApi(request, "paper_flat.pdf");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.getByRole("tab", { name: "目录" }).click();
  await expect(page.getByTestId("pb-toc-source")).toHaveText("按页范围划分");
  await expect(page.getByRole("button", { name: /第 1–5 页/ })).toBeVisible();
});

test("T-53(E), T-54, T-55(E), T-56: exception resilience (bad TOC, search failure, page render fail, missing file, offline)", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  const paperId = await importViaApi(request, "paper_outline.pdf");

  await page.setViewportSize({ width: 1440, height: 900 });
  // Open with test hooks: ?pb_fail_page=2&pb_toc_bad=1
  await page.goto("/?pb_fail_page=2&pb_toc_bad=1");
  await expect(page.getByTestId("pb-pdf-page-1")).toBeVisible();

  // T-55: page 2 shows render failure placeholder + retry, page 1 normal; clicking retry recovers page 2!
  await expect(page.getByTestId("pb-page-render-error-2")).toContainText("此页渲染失败");
  await page.getByTestId("pb-page-render-error-2").getByRole("button", { name: "重试" }).click();
  await expect(page.getByTestId("pb-page-render-error-2")).toHaveCount(0);

  // T-54: invalid TOC entry stays in place and alerts "无法定位该章节"
  await page.getByRole("button", { name: /异常章节条目/ }).click();
  await expect(page.getByTestId("pb-inline-nav-error")).toContainText("无法定位该章节");
  await expect(page.getByTestId("pb-page-input")).toHaveValue("1");

  // T-54: search success then intercepted search failure preserves previous results & offers retry
  await page.getByTestId("pb-search-input").fill("BridgeNet");
  await page.getByTestId("pb-search-submit").click();
  await expect(page.getByTestId("pb-search-hit-item").first()).toBeVisible();

  let failSearch = true;
  await page.route("**/api/papers/*/search*", async (route) => {
    if (failSearch) {
      await route.abort("failed");
    } else {
      await route.continue();
    }
  });
  await page.getByTestId("pb-search-input").fill("encoder");
  await page.getByTestId("pb-search-submit").click();
  await expect(page.getByTestId("pb-search-error")).toBeVisible();
  // Previous results preserved!
  await expect(page.getByTestId("pb-search-hit-item").first()).toBeVisible();
  failSearch = false;
  await page.getByTestId("pb-search-error").getByRole("button", { name: "重试" }).click();
  await expect(page.getByTestId("pb-search-error")).toHaveCount(0);

  // T-53(E): seed draft in localStorage, import invalid fake.pdf via modal -> paper & draft untouched
  await page.evaluate(() => localStorage.setItem("pb:draft:note:test1", "unsaved note draft"));
  await page.getByTestId("pb-topbar-import-btn").click();
  await page.getByTestId("pb-file-input").setInputFiles(path.join(fixturesDir, "fake.pdf"));
  await expect(page.getByTestId("pb-import-error")).toBeVisible();
  await page.getByRole("dialog", { name: "导入论文对话框" }).getByRole("button", { name: "关闭" }).click();
  await expect(page.getByTestId("pb-current-paper-title")).toContainText("BridgeNet");
  expect(await page.evaluate(() => localStorage.getItem("pb:draft:note:test1"))).toBe("unsaved note draft");

  // T-56: simulate backend disconnect -> shows offline banner while rendered page & localStorage draft stay intact
  let blockAllApi = true;
  await page.route("**/api/**", async (route) => {
    if (blockAllApi) {
      await route.abort("failed");
    } else {
      await route.continue();
    }
  });
  await page.getByTestId("pb-search-submit").click();
  await expect(page.getByTestId("pb-offline-banner")).toContainText("与本地服务失去连接，正在重试");
  expect(await page.evaluate(() => localStorage.getItem("pb:draft:note:test1"))).toBe("unsaved note draft");
  blockAllApi = false;
  await page.getByTestId("pb-offline-banner").getByRole("button", { name: "立即重试" }).click();
  await expect(page.getByTestId("pb-offline-banner")).toHaveCount(0);

  // T-55(E): delete original.pdf on disk -> reload shows missing file banner, re-importing restores!
  const pdfDiskPath = path.join(dataDir, "papers", paperId, "original.pdf");
  fs.unlinkSync(pdfDiskPath);
  await page.goto("/");
  await expect(page.getByTestId("pb-file-missing-banner")).toContainText("原始 PDF 文件已丢失");
  await page.getByRole("button", { name: "重新导入 PDF 文件" }).click();
  await page.getByTestId("pb-file-input").setInputFiles(path.join(fixturesDir, "paper_outline.pdf"));
  await expect(page.getByTestId("pb-file-missing-banner")).toHaveCount(0);
  await expect(page.getByTestId("pb-pdf-page-1")).toBeVisible();
});
