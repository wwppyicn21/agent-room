import { defineConfig } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// Keep the test-only database inside the workspace. It is gitignored and never
// points at the real profile or production data. Playwright loads this config
// again in every worker *after* the web servers are up, so deleting the
// directory here fails on Windows while SQLite holds the files; `pnpm e2e`
// clears it with scripts/clean-e2e.mjs before Playwright starts.
const E2E_DIR = join(process.cwd(), "data", "agent-room-e2e");
mkdirSync(E2E_DIR, { recursive: true });

// Playwright 1.65 pins chromium-1255; allow a locally installed Chrome/Edge or
// an explicit executable when the matching browser bundle is unavailable.
const channel = process.env.PW_CHANNEL;
const executablePath = process.env.PW_CHROMIUM_EXECUTABLE;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:5173",
    headless: true,
    trace: "retain-on-failure",
    ...(channel ? { channel } : {}),
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  webServer: [
    {
      command: `"${process.execPath}" apps/server/dist/main.js`,
      url: "http://127.0.0.1:8787/healthz",
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        ...(process.env as Record<string, string>),
        AUTH_MODE: "dev",
        HOST: "127.0.0.1",
        PORT: "8787",
        DATABASE_PATH: `${E2E_DIR}/room.db`,
        BOOTSTRAP_OWNER_EMAIL: "owner@example.com",
      },
    },
    {
      // Run Vite directly: pnpm 12 can crash while spawning script shims on
      // Windows, and this path is identical on CI.
      command: `"${process.execPath}" "${join(process.cwd(), "node_modules", "vite", "bin", "vite.js")}" --host 127.0.0.1 --port 5173`,
      cwd: join(process.cwd(), "apps", "web"),
      url: "http://127.0.0.1:5173",
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
