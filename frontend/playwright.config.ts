import { defineConfig, devices } from "@playwright/test";

const chrome =
  process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : undefined;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: "http://127.0.0.1:8766",
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: "light",
    reducedMotion: "reduce",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: chrome ? { executablePath: chrome } : {},
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command:
      "cd .. && PB_DATA_DIR=$(mktemp -d /tmp/paperbridge-e2e.XXXXXX) " +
      "PB_PROVIDER=mock PB_TEST_HOOKS=1 PB_FIXED_NOW=2026-11-24T10:00:00Z " +
      ".venv/bin/uvicorn backend.app.main:app --host 127.0.0.1 --port 8766",
    url: "http://127.0.0.1:8766/api/health",
    reuseExistingServer: true,
    timeout: 120_000,
  },
  snapshotPathTemplate:
    "{testDir}/__screenshots__/{testFilePath}/{arg}{ext}",
});
