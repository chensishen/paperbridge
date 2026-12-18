import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const venvUvicorn = path.resolve(repoRoot, "backend", ".venv", "bin", "uvicorn");
const e2eDataDir = path.resolve(repoRoot, "data", "e2e-default");

export default defineConfig({
  testDir: "./e2e",
  snapshotPathTemplate: "{testDir}/__screenshots__/{arg}{ext}",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  use: {
    baseURL: "http://127.0.0.1:8766",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: `${venvUvicorn} app.main:app --app-dir ${path.resolve(repoRoot, "backend")} --host 127.0.0.1 --port 8766`,
    url: "http://127.0.0.1:8766/api/health",
    reuseExistingServer: false,
    env: {
      PB_DATA_DIR: e2eDataDir,
      PB_PROVIDER: "mock",
      PB_TEST_HOOKS: "1",
      PB_SERVE_STATIC: "1",
      PB_FIXED_NOW: "2026-11-24T10:00:00Z",
    },
  },
});
