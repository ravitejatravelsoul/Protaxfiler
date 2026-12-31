import { defineConfig, devices } from "@playwright/test";

// Drives the running container stack. Start it from a fresh installation first:
//   docker compose -f infra/staging/compose.yml --profile recovery down -v   (erases an earlier one)
//   node infra/staging/configure.mjs && docker compose -f infra/staging/compose.yml up -d --build --wait
export default defineConfig({
  testDir: "./tests/staging",
  outputDir: "test-results/staging",
  fullyParallel: false,
  workers: 1,
  timeout: 1_800_000,
  expect: { timeout: 30_000 },
  reporter: [["list"], ["json", { outputFile: `test-results/${process.env.npm_lifecycle_event === "test:rehearsal" ? "rehearsal" : "staging"}-results.json` }]],
  use: {
    ...devices["Desktop Chrome"], baseURL: `http://localhost:${process.env.PTF_PORT ?? "3200"}`,
    actionTimeout: 30_000, trace: "retain-on-failure", screenshot: "only-on-failure",
  },
});
