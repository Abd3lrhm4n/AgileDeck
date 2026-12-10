import { defineConfig, devices } from "@playwright/test";
import {
  REALTIME_PORT,
  REALTIME_STATE_DIR,
  REALTIME_URL,
  REMOTE_WEB_URL,
  WEB_PORT,
  WEB_URL,
} from "./e2e/support/environment";

const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./e2e",
  // Every test shares one Realtime Worker, whose rate limits and persisted state are global.
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: isCI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // A deployed target (E2E_BASE_URL) already has its own web app and Realtime Worker.
  webServer: REMOTE_WEB_URL ? undefined : [
    {
      name: "realtime",
      command: "node e2e/start-realtime.mjs",
      url: `${REALTIME_URL}/health`,
      env: {
        E2E_REALTIME_STATE_DIR: REALTIME_STATE_DIR,
        E2E_REALTIME_PORT: String(REALTIME_PORT),
        E2E_ALLOWED_ORIGINS: WEB_URL,
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      name: "web",
      // A production build, so the suite exercises the real CSP and the build-time realtime URL.
      command: `pnpm --filter @scrum-poker/web build && pnpm --filter @scrum-poker/web exec next start --port ${WEB_PORT}`,
      url: WEB_URL,
      env: {
        NEXT_PUBLIC_REALTIME_URL: REALTIME_URL,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      reuseExistingServer: false,
      timeout: 300_000,
    },
  ],
});
