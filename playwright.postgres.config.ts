import { defineConfig, devices } from "@playwright/test";

// Chromium by default; set PLAYWRIGHT_BROWSER to "firefox" or "webkit" to check the other engines.
const browser = ({ firefox: "Desktop Firefox", webkit: "Desktop Safari" } as Record<string, string>)[process.env.PLAYWRIGHT_BROWSER ?? ""] ?? "Desktop Chrome";
const baseURL = "http://localhost:3101";
const reportFile = process.env.PLAYWRIGHT_REPORT_FILE ?? "test-results/postgres-e2e-results.json";

if (!process.env.DATABASE_TEST_URL) {
  throw new Error("DATABASE_TEST_URL must be set to the isolated PostgreSQL test database.");
}

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "postgres-*.spec.ts",
  outputDir: "test-results/postgres",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["json", { outputFile: reportFile }]],
  use: { ...devices[browser], baseURL, actionTimeout: 30_000, trace: "retain-on-failure", screenshot: "only-on-failure" },
});
