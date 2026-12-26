import { expect, test, type Page } from "@playwright/test";
import { startApplication, stopApplication, type ApplicationServer } from "./postgres-server";

let appServer: ApplicationServer | undefined;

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
  await expect(page.getByRole("navigation", { name: "Questionnaire steps" })).toBeVisible();
  await page.getByLabel("Filing status").selectOption("Single");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByLabel("W-2 wages").check();
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByLabel("Notes for your preparer").fill("PostgreSQL persistence check");
  await page.getByRole("button", { name: "Save and resume later" }).click();
  await expect(page.getByText("Questionnaire answers saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Filing status")).toHaveValue("Single");
  await expect(page.getByLabel("W-2 wages")).toBeChecked();
  await expect(page.getByLabel("Notes for your preparer")).toHaveValue("PostgreSQL persistence check");
  await expect(page.getByLabel("Filing workspace").locator("option").filter({ hasText: /2025.*Original return/ })).toHaveCount(1);
  await page.screenshot({ path: "docs/review/screenshots/postgres-customer-questionnaire.png", fullPage: true });

  // An open page would reload itself when the development server returns and abort the next navigation.
  await page.goto("about:blank");
  await stopApplication(appServer!);
  appServer = await startApplication();
  await page.goto("/security");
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
  // Recovery requests are limited per address, so every run uses its own.
  const migratedStatuses = await page.evaluate(async (resetEmail) => {
    const responses = await Promise.all([
      fetch("/api/security"),
      fetch("/api/documents/not-a-real-id"),
      fetch("/api/password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "request", email: resetEmail }),
      }),
      fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    ]);
    return responses.map((response) => response.status);
  }, `unused-${Date.now()}@synthetic.protaxfiler.test`);
  // MFA, recovery and document routes are all PostgreSQL-backed: an unknown id and a non-form upload are refused.
  expect(migratedStatuses).toEqual([200, 404, 200, 400]);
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
