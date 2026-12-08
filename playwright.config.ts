import { defineConfig } from "@playwright/test";

// Runs against an already running stack: backend on :5000 and the Vite app (proxying /api) on :5173.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  timeout: 240_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.CLIPFLOW_E2E_URL ?? "http://127.0.0.1:5173",
    // Uses the system Edge so no browser download is required; set CLIPFLOW_E2E_CHANNEL="" for bundled Chromium.
    channel: process.env.CLIPFLOW_E2E_CHANNEL ?? "msedge",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
