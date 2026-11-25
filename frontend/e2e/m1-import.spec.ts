import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, "../../backend/tests/fixtures");

test("T-09 E2E: importing invalid PDF displays Chinese reason and still allows valid PDF import", async ({
  page,
  request,
}) => {
  await request.post("/api/_test/reset-db");
  await page.goto("/");
  await expect(page.getByText("导入英文论文 PDF")).toBeVisible();

  const fileInput = page.getByTestId("pb-file-input");

  // 1. Upload fake.pdf -> shows Chinese error alert
  await fileInput.setInputFiles(path.join(fixturesDir, "fake.pdf"));
  const errAlert = page.getByTestId("pb-import-error");
  await expect(errAlert).toBeVisible();
  await expect(errAlert).toContainText("PDF");

  // 2. Immediately upload valid paper_outline.pdf -> succeeds and displays paper title & chapters
  await fileInput.setInputFiles(path.join(fixturesDir, "paper_outline.pdf"));
  await expect(page.getByTestId("pb-current-paper-title")).toContainText("BridgeNet");
  await expect(page.getByRole("button", { name: /2\.1 Encoder/ })).toBeVisible();
});
