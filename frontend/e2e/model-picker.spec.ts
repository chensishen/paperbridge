import { createReadStream } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

test("selects full model IDs at 320px in dark mode and locks only via the lock action", async ({
  page,
  request,
}) => {
  const current = "group/auto-dfmodel";
  const alternate = `auto/deepseek-v4.1-flash-${"long-model-id".repeat(8)}`;
  const admin = { username: "test-admin", password: "e2e-only-admin-password" };
  expect((await request.post("/api/_test/reset-db")).ok()).toBeTruthy();
  expect((await request.post("/api/_test/set-provider", {
    data: {
      provider: "openai_compat",
      api_format: "chat_completions",
      openai_base_url: "http://127.0.0.1:1/v1",
      openai_api_key: "test-gateway-key",
      openai_model: current,
      llm_password: "test-access-password",
      admin_username: admin.username,
      admin_password: admin.password,
    },
  })).ok()).toBeTruthy();
  const login = await request.post("/api/admin/login", { data: admin });
  expect(login.ok()).toBeTruthy();
  const adminSession = await login.json();
  const issued = await request.post("/api/admin/tokens", {
    headers: { Authorization: `Bearer ${adminSession.token}` },
    data: { name: "Model picker fixture", ttl_seconds: 120 },
  });
  expect(issued.ok()).toBeTruthy();
  const { token: issuedCredential } = await issued.json();
  const modelAuthorization = `Bearer ${issuedCredential}`;

  await page.route("**/api/settings/unlock", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ token: issuedCredential });
    await route.continue();
  });
  let showCatalogError = true;
  await page.route("**/api/settings/models", async (route) => {
    expect(route.request().headers().authorization).toBe(modelAuthorization);
    if (showCatalogError) {
      await route.fulfill({ status: 502, json: { error: { code: "TEST", message: "目录暂不可用" } } });
      return;
    }
    await route.fulfill({ json: { current, models: [current, alternate] } });
  });
  const lockRequests: string[] = [];
  await page.route("**/api/settings/lock", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["x-pb-model"]).toBeUndefined();
    lockRequests.push(route.request().headers().authorization);
    await route.continue();
  });

  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const badge = page.getByTestId("pb-topbar-model-badge");
  const lock = page.getByTestId("pb-topbar-lock-btn");
  const picker = page.getByTestId("pb-model-picker-popover");
  const unlock = async () => {
    await lock.click();
    await page.getByTestId("pb-unlock-password-input").fill(issuedCredential);
    await expect(page.getByTestId("pb-unlock-token-hint")).toBeVisible();
    await page.getByTestId("pb-unlock-submit-btn").click();
    await expect(badge).toContainText(current);
  };

  await unlock();
  await badge.click();
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("alert")).toContainText("目录暂不可用");
  showCatalogError = false;
  await picker.getByRole("button", { name: "重试" }).click();
  await expect(picker.getByRole("option", { selected: true })).toContainText(current);
  await picker.getByRole("searchbox").fill("deepseek");
  await expect(picker.getByRole("option")).toHaveCount(1);
  await picker.getByRole("option").click();
  await expect(badge).toContainText(alternate);
  expect(await badge.evaluate((el) => {
    const label = el.querySelector(".pb-model-badge-name")!;
    const bounds = el.getBoundingClientRect();
    return bounds.right <= window.innerWidth &&
      label.scrollWidth <= label.clientWidth && getComputedStyle(el).textOverflow !== "ellipsis";
  })).toBe(true);
  expect(lockRequests).toEqual([]);

  await page.getByTestId("pb-settings-btn").click();
  const settingsPicker = page.getByTestId("pb-settings-model-section");
  await expect(settingsPicker.getByRole("option", { selected: true })).toContainText(alternate);
  await settingsPicker.getByRole("button", { name: "恢复默认" }).click();
  await expect(badge).toContainText(current);

  const imported = await request.post("/api/papers/import", {
    multipart: { file: createReadStream(path.resolve("../backend/tests/fixtures/paper_outline.pdf")) },
  });
  expect(imported.ok()).toBeTruthy();
  const { job_id } = await imported.json();
  await expect.poll(async () => (await (await request.get(`/api/jobs/${job_id}`)).json()).status)
    .toBe("succeeded");

  await page.reload();
  await expect(page.getByTestId("pb-current-paper-title")).toBeVisible();
  await unlock();
  await expect(lock).toHaveCount(0);
  await badge.click();
  await expect(picker.getByRole("option", { selected: true })).toContainText(current);
  expect(await picker.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
  })).toBe(true);
  expect(lockRequests).toEqual([]);
  const lockResponse = page.waitForResponse((res) => res.url().endsWith("/api/settings/lock"));
  await picker.getByRole("button", { name: /锁定模型访问/ }).click();
  await expect(badge).toContainText("未解锁");
  expect((await lockResponse).status()).toBe(204);
  expect(lockRequests).toEqual([modelAuthorization]);
  const revoked = await request.get("/api/settings/models", {
    headers: { Authorization: modelAuthorization },
  });
  expect(revoked.status()).toBe(401);

  await page.getByTestId("pb-settings-btn").click();
  await expect(page.getByTestId("pb-settings-password-link")).toHaveCount(0);
  await page.getByRole("link", { name: "进入管理后台" }).click();
  await expect(page).toHaveURL(/#\/admin$/);
  await expect(page.getByTestId("pb-settings-dialog")).toHaveCount(0);
});
