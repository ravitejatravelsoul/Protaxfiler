import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type Page } from "@playwright/test";

const baseURL = "http://localhost:3101";
const serverEnvironment = {
  ...process.env,
  DATABASE_URL: process.env.DATABASE_TEST_URL,
  NEXT_DIST_DIR: ".next-e2e-postgres",
  ENABLE_DEMO_SEED: "false",
  ENABLE_LOCAL_WORKFLOWS: "true",
};
let appServer: ChildProcess | undefined;

async function startApplication(): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "localhost", "--port", "3101"], {
    cwd: process.cwd(),
    env: serverEnvironment,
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

async function stopApplication(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill();
  await Promise.race([exited, delay(10_000)]);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

test.beforeAll(async () => {
  appServer = await startApplication();
});

test.afterAll(async () => {
  if (appServer) await stopApplication(appServer);
});

test("PostgreSQL customer registration, profile, tax-year application and questionnaire persist after app restart", async ({ page }) => {
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const email = `pg-${stamp}@synthetic.protaxfiler.test`;
  const password = "Synthetic-Postgres-Password-2026!";
  await page.goto("/register");
  await page.getByLabel("First name").fill("Postgres");
  await page.getByLabel("Last name").fill("Synthetic");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Create password").fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  const verificationLink = page.getByRole("link", { name: "Open local verification link" });
  await expect(verificationLink).toBeVisible();
  const verificationUrl = await verificationLink.getAttribute("href");
  expect(verificationUrl).toBeTruthy();
  await page.goto(verificationUrl!);
  await expect(page).toHaveURL(/\/login\?verified=1/);

  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in securely" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goto("/profile");
  await page.getByLabel("First name").fill("Postgres");
  await page.getByLabel("Last name").fill("Synthetic");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Phone number").fill("555-0100");
  await page.getByLabel("Occupation").fill("Synthetic Tester");
  await page.getByRole("button", { name: "Save local profile" }).click();
  await expect(page.getByText("Profile saved.")).toBeVisible();

  await page.goto("/new-filing");
  await page.getByLabel("Tax year").selectOption("2025");
  await page.getByLabel("Filing type").selectOption("Original return");
  await page.getByLabel("Federal or state").selectOption("Federal");
  await page.getByRole("button", { name: "Create local filing" }).click();
  await expect(page.getByText("Filing workspace created.")).toBeVisible();

  await page.goto("/questionnaire");
  await expect(page.getByText("Tax-year questionnaire")).toBeVisible();
  await page.getByLabel("Filing status").selectOption("Single");
  await page.getByLabel("W-2 wages").check();
  await page.getByLabel("Notes for your preparer").fill("PostgreSQL persistence check");
  await page.getByRole("button", { name: "Save and resume later" }).click();
  await expect(page.getByText("Questionnaire answers saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Filing status")).toHaveValue("Single");
  await expect(page.getByLabel("W-2 wages")).toBeChecked();
  await expect(page.getByLabel("Notes for your preparer")).toHaveValue("PostgreSQL persistence check");
  await expect(page.getByLabel("Filing workspace").locator("option").filter({ hasText: /2025.*Original return/ })).toHaveCount(1);
  await page.screenshot({ path: "docs/review/screenshots/postgres-customer-questionnaire.png", fullPage: true });

  await stopApplication(appServer!);
  appServer = await startApplication();
  await page.goto("/questionnaire");
  await expect(page.getByLabel("Filing status")).toHaveValue("Single");
  await expect(page.getByLabel("W-2 wages")).toBeChecked();
  await expect(page.getByLabel("Notes for your preparer")).toHaveValue("PostgreSQL persistence check");

  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in securely" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto("/questionnaire");
  await expect(page.getByLabel("Filing status")).toHaveValue("Single");
  const unsupportedStatuses = await page.evaluate(async () => {
    const responses = await Promise.all([
      fetch("/api/security"),
      fetch("/api/documents/not-a-real-id"),
      fetch("/api/password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "request", email: "unused@synthetic.protaxfiler.test" }),
      }),
      fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    ]);
    return responses.map((response) => response.status);
  });
  expect(unsupportedStatuses).toEqual([501, 501, 501, 501]);
  const sessionStatuses = await page.evaluate(async () => {
    const logout = await fetch("/api/auth", { method: "DELETE" });
    const privateData = await fetch("/api/workflows?resource=filings");
    return [logout.status, privateData.status];
  });
  expect(sessionStatuses).toEqual([200, 401]);
});

test("a second PostgreSQL customer cannot read another customer's application", async ({ page, browser }) => {
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const firstEmail = `pg-owner-${stamp}@synthetic.protaxfiler.test`;
  const secondEmail = `pg-other-${stamp}@synthetic.protaxfiler.test`;
  const password = "Synthetic-Postgres-Password-2026!";
  async function createCustomer(target: Page, email: string, firstName: string) {
    await target.goto("/register");
    await target.getByLabel("First name").fill(firstName);
    await target.getByLabel("Last name").fill("Synthetic");
    await target.getByLabel("Email address").fill(email);
    await target.getByLabel("Create password").fill(password);
    await target.getByLabel("Confirm password").fill(password);
    await target.getByRole("checkbox").check();
    await target.getByRole("button", { name: "Create account" }).click();
    const link = await target.getByRole("link", { name: "Open local verification link" }).getAttribute("href");
    expect(link).toBeTruthy();
    await target.goto(link!);
    await target.goto("/login");
    await target.getByLabel("Email address").fill(email);
    await target.getByLabel("Password", { exact: true }).fill(password);
    await target.getByRole("button", { name: "Sign in securely" }).click();
    await expect(target).toHaveURL(/\/dashboard$/);
    await target.goto("/new-filing");
    await target.getByLabel("Tax year").selectOption("2026");
    await target.getByLabel("Filing type").selectOption("Original return");
    await target.getByLabel("Federal or state").selectOption("Federal");
    await target.getByRole("button", { name: "Create local filing" }).click();
    await expect(target.getByText("Filing workspace created.")).toBeVisible();
    const filings = await target.evaluate(async () => {
      const response = await fetch("/api/workflows?resource=filings");
      return response.json() as Promise<{ filings: Array<{ id: string }> }>;
    });
    expect(filings.filings.length).toBe(1);
    return filings.filings[0].id;
  }

  const ownedApplication = await createCustomer(page, firstEmail, "Owner");
  const otherContext = await browser.newContext();
  const otherPage = await otherContext.newPage();
  await createCustomer(otherPage, secondEmail, "Other");
  const response = await otherPage.evaluate(async (applicationId) => {
    const result = await fetch(`/api/workflows?resource=application&applicationId=${encodeURIComponent(applicationId)}`);
    return result.status;
  }, ownedApplication);
  expect([403, 404]).toContain(response);
  await otherContext.close();
});
