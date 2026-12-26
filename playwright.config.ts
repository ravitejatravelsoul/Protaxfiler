import { defineConfig, devices } from "@playwright/test";
import os from "node:os";
import path from "node:path";

const baseURL = "http://localhost:3100";
const dataDirectory = path.join(os.tmpdir(), `protaxfiler-playwright-${process.pid}-${Date.now()}`);

export default defineConfig({
  testDir: "./tests/e2e",
  testIgnore: "**/postgres-*.spec.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["json", { outputFile: "test-results/e2e-results.json" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    trace: "on",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run dev -- --hostname localhost --port 3100",
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DATABASE_URL: "",
      PROTAXFILER_DATA_DIR: dataDirectory,
      PROTAXFILER_DB_PATH: path.join(dataDirectory, "e2e.sqlite"),
      ENABLE_DEMO_SEED: "true",
      ENABLE_LOCAL_WORKFLOWS: "true",
      NEXT_DIST_DIR: ".next-e2e",
    },
  },
});
