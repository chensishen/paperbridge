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

test("T-17, T-18, T-19, T-20, T-63: save note from selection, read-only quote, locate & return, broken anchor", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  const paperId = await importOutlinePaper(request);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("pb-pdf-page-1")).toBeVisible();

  // Jump to page 5 and select sentence -> mark & save note via consolidated Mark button in SelectionToolbar
  const pageInput = page.getByTestId("pb-page-input");
  await pageInput.fill("5");
  await pageInput.press("Enter");
  await selectSpanOnPage(page, 5, "twelve identical layers");
  await expect(page.getByTestId("pb-selection-toolbar")).toBeVisible();
  await page.getByTestId("pb-toolbar-mark-btn").click();
  await page.getByTestId("pb-mark-submit-btn").click();

  // Switch to left Notes tab and expand newly created mark/note card (§9.8)
  await page.getByRole("tab", { name: "笔记" }).click();
  const notesPanel = page.getByTestId("pb-notes-panel");
  await expect(notesPanel).toBeVisible();

  const noteCard = notesPanel.locator("article").first();
  const noteId = await noteCard.getAttribute("data-note-id");
  expect(noteId).toBeTruthy();

  // Double-click note card opens editor; no separate "定位" button; delete is a compact icon button
  await expect(page.getByTestId(`pb-note-locate-${noteId}`)).toHaveCount(0);
  await page.getByTestId(`pb-note-toggle-${noteId}`).dblclick();
  await expect(page.getByTestId("pb-note-quote-readonly")).toContainText("原文引文，不可编辑");
  // Quote must NOT be an input/textarea
  await expect(page.getByTestId("pb-note-quote-readonly").locator("input, textarea")).toHaveCount(0);

  const annotInput = page.getByTestId(`pb-note-annotation-input-${noteId}`);
  await annotInput.fill("这是第 5 页编码器核心批注");
  await page.getByTestId(`pb-note-save-${noteId}`).click();
  await expect(page.getByTestId("pb-live-region")).toContainText("批注已保存");

  // Jump to page 1, then single-click note card to locate -> jumps back to page 5 with highlight & return button (T-19)
  await pageInput.fill("1");
  await pageInput.press("Enter");
  await expect(pageInput).toHaveValue("1");
  await page.getByTestId(`pb-note-toggle-${noteId}`).click();
  await expect(pageInput).toHaveValue("5");
  await expect(page.getByTestId("pb-active-highlight")).toBeAttached();
  await page.getByTestId("pb-return-pos-btn").click();
  await expect(pageInput).toHaveValue("1");

  // T-20: break anchor on note via test hook -> reload -> displays "锚点失效", clicking note does not jump
  await request.post(`/api/_test/break-anchor/${noteId}`);
  await page.reload();
  await page.getByRole("tab", { name: "笔记" }).click();
  await expect(page.getByTestId(`pb-note-broken-badge-${noteId}`)).toContainText("锚点失效");
  await expect(page.getByTestId(`pb-note-toggle-${noteId}`)).toHaveAttribute("aria-disabled", "true");
  await page.getByTestId(`pb-note-toggle-${noteId}`).click({ force: true });
  await page.waitForTimeout(240);
  await expect(page.getByTestId("pb-page-input")).toHaveValue("1");

  // Open Export Preview dialog and verify rendered vs raw toggle & filename
  await page.getByTestId("pb-open-export-preview-btn").click();
  await expect(page.getByTestId("pb-export-preview-dialog")).toBeVisible();
  await expect(page.getByTestId("pb-export-notes-count")).toContainText("1 条笔记");
  await expect(page.getByTestId("pb-export-filename")).toContainText("-notes.md");
  await page.getByTestId("pb-export-tab-raw").click();
  const rawMd = await page.getByTestId("pb-export-raw-body").textContent();
  expect(rawMd).toContain("第 5 页（锚点失效）");
  expect(rawMd).toContain("这是第 5 页编码器核心批注");

  // Verify downloaded bytes equal preview text (byte-identical check)
  const apiMd = await (await request.get(`/api/papers/${paperId}/notes/export.md`)).text();
  expect(rawMd).toBe(apiMd);
  await page.getByTestId("pb-export-cancel-btn").click();
});

test("T-64 & T-65: unsaved annotation draft guard, reload recovery, and delete note confirmation", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  const paperId = await importOutlinePaper(request);

  // Seed 2 notes via API
  const anc1 = (
    await (
      await request.post(`/api/papers/${paperId}/anchors/resolve`, {
        data: { page: 1, text: "BridgeNet introduces a deterministic neural sequence architecture" },
      })
    ).json()
  ).anchor;
  const anc2 = (
    await (
      await request.post(`/api/papers/${paperId}/anchors/resolve`, {
        data: { page: 5, text: "The encoder stacks twelve identical layers in sequence" },
      })
    ).json()
  ).anchor;
  const n1 = (await (await request.post(`/api/papers/${paperId}/notes`, { data: { anchor: anc1, annotation: "旧批注1" } })).json()).note;
  const n2 = (await (await request.post(`/api/papers/${paperId}/notes`, { data: { anchor: anc2, annotation: "旧批注2" } })).json()).note;

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByRole("tab", { name: "笔记" }).click();

  // Double-click n1 to expand and type unsaved draft
  await page.getByTestId(`pb-note-toggle-${n1.id}`).dblclick();
  const input1 = page.getByTestId(`pb-note-annotation-input-${n1.id}`);
  await input1.fill("未保存的草稿修改内容");
  await page.waitForTimeout(380); // let 300ms debounce write localStorage

  // Attempting to switch left tab triggers 3-button unsaved guard with focus on "继续编辑"
  await page.getByRole("tab", { name: "目录" }).click();
  const guardDlg = page.getByTestId("pb-unsaved-draft-dialog");
  await expect(guardDlg).toBeVisible();
  await expect(page.getByTestId("pb-dialog-action-continue")).toBeFocused();
  await page.getByTestId("pb-dialog-action-continue").click();
  await expect(guardDlg).toHaveCount(0);
  await expect(input1).toHaveValue("未保存的草稿修改内容");

  // Reload triggers beforeunload, accepts reload, recovers draft from localStorage and shows recovery hint
  let sawBeforeUnload = false;
  page.once("dialog", async (dlg) => {
    if (dlg.type() === "beforeunload") {
      sawBeforeUnload = true;
    }
    await dlg.accept();
  });
  await page.reload();
  expect(sawBeforeUnload).toBe(true);
  await expect(page.getByTestId("pb-draft-restored-hint")).toContainText("已恢复上次未保存的批注");
  await expect(page.getByTestId(`pb-note-annotation-input-${n1.id}`)).toHaveValue("未保存的草稿修改内容");

  // Double-clicking n2 and choosing "保存并离开" saves n1 and clears localStorage draft
  await page.getByTestId(`pb-note-toggle-${n2.id}`).dblclick();
  await expect(page.getByTestId("pb-unsaved-draft-dialog")).toBeVisible();
  await page.getByTestId("pb-dialog-action-save-and-leave").click();
  await expect(page.getByTestId("pb-unsaved-draft-dialog")).toHaveCount(0);
  expect(await page.evaluate((id) => localStorage.getItem(`pb:draft:note:${id}`), n1.id)).toBeNull();

  // Type draft on n2, then trigger delete confirmation (T-65)
  await page.getByTestId(`pb-note-annotation-input-${n2.id}`).fill("待删除草稿");
  await page.waitForTimeout(350);
  await page.getByTestId(`pb-note-delete-${n2.id}`).click();
  const delDlg = page.getByTestId("pb-delete-note-dialog");
  await expect(delDlg).toBeVisible();
  await expect(delDlg).toContainText("删除后无法恢复");
  await expect(delDlg).toContainText("草稿也将一并清除");
  await expect(page.getByTestId("pb-dialog-action-cancel")).toBeFocused();

  // Cancel keeps note intact
  await page.getByTestId("pb-dialog-action-cancel").click();
  await expect(page.getByTestId(`pb-note-card-${n2.id}`)).toBeVisible();

  // Confirm delete removes n2, clears its draft, moves focus to n1, and announces via aria-live
  await page.getByTestId(`pb-note-delete-${n2.id}`).click();
  await page.getByTestId("pb-dialog-action-delete").click();
  await expect(page.getByTestId(`pb-note-card-${n2.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`pb-note-toggle-${n1.id}`)).toBeFocused();
  await expect(page.getByTestId("pb-live-region")).toContainText("已删除 1 条笔记");
  expect(await page.evaluate((id) => localStorage.getItem(`pb:draft:note:${id}`), n2.id)).toBeNull();
});
