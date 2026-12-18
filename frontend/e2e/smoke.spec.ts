import { expect, test } from "@playwright/test";

test("M0 smoke: home shows import region and health endpoint is ok", async ({ page, request }) => {
  await request.post("/api/_test/reset-db");
  const health = await request.get("/api/health");
  expect(health.ok()).toBeTruthy();
  const body = await health.json();
  expect(body.ok).toBe(true);
  expect(body.fts5).toBe(true);

  await page.goto("/");
  await expect(page.getByText("导入英文论文 PDF")).toBeVisible();
});
