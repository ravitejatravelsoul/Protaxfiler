import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const baseURL = "http://localhost:3101";
export const testDataDirectory = path.join(os.tmpdir(), "protaxfiler-playwright-postgres");
const serverEnvironment = {
  ...process.env,
  DATABASE_URL: process.env.DATABASE_TEST_URL,
  NEXT_DIST_DIR: ".next-e2e-postgres",
  ENABLE_DEMO_SEED: "false",
  ENABLE_LOCAL_WORKFLOWS: "true",
  PROTAXFILER_DATA_DIR: testDataDirectory,
};
export type ApplicationServer = ChildProcess;

export async function startApplication(overrides: Record<string, string> = {}): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "localhost", "--port", "3101"], {
    cwd: process.cwd(),
    env: { ...serverEnvironment, ...overrides },
    stdio: "ignore",
  });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`PostgreSQL test application exited with code ${child.exitCode}.`);
    try {
      const response = await fetch(`${baseURL}/api/health`);
      if (response.ok) return child;
    } catch {
      await delay(500);
    }
  }
  await stopApplication(child);
  throw new Error("PostgreSQL test application did not become ready.");
}

export async function stopApplication(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill();
  await Promise.race([exited, delay(10_000)]);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}
