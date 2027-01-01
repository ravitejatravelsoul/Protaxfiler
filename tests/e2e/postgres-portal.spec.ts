// The three portals with real synthetic records: what each dashboard shows, where its
// summaries lead, and how every screen behaves at five widths and from the keyboard.
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectNoSidewaysScroll } from "../support/accessibility";
import {
  accept, address, connectDatabase, database, enroll, invite, password, person, signIn, unlockFinancialActions, workflow, type Person,
} from "./postgres-helpers";
import { startApplication, stopApplication, type ApplicationServer } from "./postgres-server";

let server: ApplicationServer;
const widths = [360, 390, 768, 1024, 1440];
const shot = (name: string) => `docs/review/screenshots/final/${name}.jpg`;

test.beforeAll(async () => {
  server = await startApplication();
  await connectDatabase();
});

test.afterAll(async () => {
  await database?.query("UPDATE referral_campaigns SET enabled=false").catch(() => {});
  await database?.end();
  if (server) await stopApplication(server);
});

async function register(who: Person, name: [string, string], url = "/register") {
  await who.page.goto(url);
  await who.page.getByLabel("First name").fill(name[0]);
  await who.page.getByLabel("Last name").fill(name[1]);
  await who.page.getByLabel("Email address").fill(who.email);
  await who.page.getByLabel("Create password").fill(password);
  await who.page.getByLabel("Confirm password").fill(password);
  await who.page.getByRole("checkbox").check();
  await who.page.getByRole("button", { name: "Create account" }).click();
  await who.page.goto((await who.page.getByRole("link", { name: "Open local verification link" }).getAttribute("href"))!);
  await signIn(who);
  await expect(who.page).toHaveURL(/\/dashboard$/);
}

async function ok(who: Person, action: string, data: Record<string, unknown>) {
  const response = await workflow(who, action, data);
  expect(response.status, `${action}: ${JSON.stringify(response.body)}`).toBeLessThan(300);
  return response.body;
}

const userId = async (email: string) => (await database.query<{ id: string; referral_code: string }>("SELECT id,referral_code FROM users WHERE email=$1", [email])).rows[0];
const settle = async (page: Page) => {
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
};

test("dashboards show each role its own records on every screen size", async ({ browser }) => {
  test.setTimeout(900_000);
  const superAdmin = await person(browser, address("super-portal"));
  const admin = await person(browser, address("admin-portal"));
  const preparer = await person(browser, address("preparer-portal"));
  const reviewer = await person(browser, address("reviewer-portal"));
  const customer = await person(browser, address("customer-portal"));
  const referred = await person(browser, address("referred-portal"));
  const visitor = await person(browser, address("visitor-portal"));
  const errors: string[] = [];
  let filingId = "";

  await test.step("staff enroll and a referred customer joins through the shared link", async () => {
    const output = execFileSync(process.execPath, ["scripts/provision-local-staff.mjs", "--email", superAdmin.email, "--role", "super_administrator", "--test"],
      { encoding: "utf8", env: { ...process.env, ENABLE_LOCAL_WORKFLOWS: "true" } });
    superAdmin.password = /password: (\S+)/.exec(output)![1];
    await signIn(superAdmin);
    await enroll(superAdmin);
    for (const [invitee, role] of [[admin, "administrator"], [preparer, "tax_preparer"], [reviewer, "tax_reviewer"]] as const) {
      await invite(superAdmin, invitee, role);
      await accept(invitee);
      await enroll(invitee);
    }
    await database.query("UPDATE referral_campaigns SET enabled=false");
    await ok(admin, "referral.campaign.create", { name: "Synthetic campaign", terms: "Synthetic terms for automated testing only.", rewardType: "fixed", rewardValue: "10", qualifyingEvent: "account_verified", enabled: true });
    await register(customer, ["Avery", "Sample"]);
    await register(referred, ["Jordan", "Privateperson"], `/register?ref=${(await userId(customer.email)).referral_code}`);
  });

  await test.step("a filing with a request, a message, a task, a support case and an invoice", async () => {
    await ok(customer, "profile.update", { city: "Testville" });
    filingId = (await ok(customer, "filing.create", { taxYear: 2025, filingType: "Original return", filingScope: "Federal" })).filingId as string;
    await ok(customer, "questionnaire.save", { filingId, answers: { filingStatus: "Single", incomeSources: ["W-2 wages"] } });
    await customer.page.goto("/documents");
    await customer.page.locator('select[name="category"]').selectOption("W-2");
    await customer.page.locator('input[name="file"]').setInputFiles({ name: "synthetic-w2.pdf", mimeType: "application/pdf",
      buffer: Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Synthetic (${filingId}) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`) });
    await customer.page.getByRole("button", { name: "Upload and scan" }).click();
    await expect.poll(async () => (await database.query("SELECT 1 FROM documents WHERE application_id=$1", [filingId])).rowCount).toBe(1);
    await ok(customer, "filing.confirm-information", { filingId, information: { firstName: "Synthetic", lastName: "Customer" }, expectedRevision: 0 });
    await ok(customer, "filing.submit", { filingId });
    await ok(admin, "filing.assign", { filingId, preparerEmail: preparer.email, reviewerEmail: reviewer.email });
    await ok(preparer, "filing.status", { filingId, status: "In Preparation" });
    await ok(preparer, "document.request", { filingId, category: "1099", instructions: "Synthetic interest statement, please." });
    await ok(preparer, "task.create", { filingId, title: "Synthetic reconciliation task", details: "" });
    await ok(preparer, "message.create", { filingId, message: "Synthetic hello from your preparer." });
    await ok(customer, "support.create", { subject: "Synthetic question", message: "Synthetic support body." });
    await unlockFinancialActions(admin);
    await ok(admin, "invoice.create", { requestId: crypto.randomUUID(), customerId: (await userId(customer.email)).id, filingId, description: "Synthetic preparation", amountCents: 12500 });
  });

  await test.step("the customer overview reflects those records", async () => {
    const page = customer.page;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome back, Avery Sample");
    const region = (name: string) => page.getByRole("region", { name, exact: true });
    await expect(region("Next recommended action")).toContainText("Send the requested documents");
    await expect(region("Filing progress")).toContainText("In Preparation");
    await expect(region("Outstanding requests")).toContainText("Synthetic interest statement");
    await expect(region("Your tax professional")).toContainText(preparer.email.split("-")[0]);
    await expect(region("Recent messages")).toContainText("Synthetic hello");
    await expect(page.getByRole("link", { name: "Invoice balance" })).toContainText("$125.00");
    // Staff-only screens stay closed to customers.
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/dashboard$/);
    expect((await page.request.get("/api/workflows?resource=admin-overview")).status()).toBe(403);
    expect((await page.request.get("/api/workflows?resource=staff-summary")).status()).toBe(403);
  });

  await test.step("the referral page shows conditions and hides the other person's details", async () => {
    const page = customer.page;
    await page.goto("/referrals");
    await settle(page);
    const main = page.locator("main");
    await expect(main).toContainText("Synthetic terms for automated testing only.");
    await expect(main).toContainText("Jordan P.");
    await expect(main).not.toContainText("Privateperson");
    await expect(main).not.toContainText(referred.email);
    await expect(main).not.toContainText("$10.00");
    await page.getByRole("button", { name: "Copy link" }).click();
    await expect(page.getByRole("status").filter({ hasText: /copied|blocked/ })).toBeVisible();
  });

  await test.step("staff summaries link to the filtered records", async () => {
    const page = preparer.page;
    await page.goto("/workspace");
    await settle(page);
    await expect(page.getByRole("link", { name: "Documents to review" })).toContainText("1");
    await page.getByRole("region", { name: "Pending document reviews" }).getByRole("link", { name: /W-2/ }).click();
    await expect(page).toHaveURL(new RegExp(`/queue\\?applicationId=${filingId}`));
    // The previous page stays in the document, hidden, after a client-side navigation.
    await expect(page.getByText(filingId, { exact: true }).locator("visible=true")).toBeVisible();
    await page.goto(`/queue?applicationId=${filingId}`);
    await settle(page);
    await page.getByLabel("Stage filter").selectOption("Completed");
    await expect(page.getByText("No applications are at this stage.")).toBeVisible();
    await page.getByLabel("Stage filter").selectOption("In Preparation");
    await expect(page.getByRole("combobox", { name: "Application", exact: true })).toContainText("Avery Sample");
    expect((await page.request.get("/api/workflows?resource=admin-overview")).status()).toBe(403);
  });

  await test.step("the administrator overview uses stored totals", async () => {
    const page = admin.page;
    await page.goto("/admin");
    await settle(page);
    const customers = (await database.query<{ count: string }>("SELECT count(*) AS count FROM users WHERE role='customer'")).rows[0].count;
    await expect(page.locator("main").getByRole("link", { name: /^Customers/ })).toContainText(customers);
    for (const name of ["Customer registrations, last six months", "Applications by tax year and status", "Staff workload", "Leads and conversions", "Support activity", "Recent audit activity"]) {
      await expect(page.getByRole("region", { name, exact: true }), name).toBeVisible();
    }
    // A confirmation that is declined changes nothing.
    await page.goto("/staff");
    const row = page.getByRole("listitem").filter({ hasText: reviewer.email });
    page.context().removeAllListeners("dialog");
    page.once("dialog", (dialog) => void dialog.dismiss());
    await row.getByRole("button", { name: "Suspend" }).click();
    await expect(row.getByRole("button", { name: "Suspend" })).toBeVisible();
    expect((await database.query<{ is_active: boolean }>("SELECT is_active FROM users WHERE email=$1", [reviewer.email])).rows[0].is_active).toBe(true);
  });

  await test.step("keyboard: skip link, navigation drawer and account menu", async () => {
    const page = customer.page;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    await settle(page);
    const toggle = page.getByRole("button", { name: "Open navigation" });
    await expect(toggle).toBeEnabled();
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("navigation", { name: "Customer navigation" }).locator("visible=true")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#portal-drawer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Account menu" })).toBeEnabled();
    await page.getByRole("button", { name: "Account menu" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("link", { name: "Sign-in security" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("link", { name: "Sign-in security" })).toHaveCount(0);
    expect(await page.getByRole("link", { name: "Skip to content" }).getAttribute("href")).toBe("#portal-content");
  });

  const screens: Array<[Person, string[]]> = [
    [customer, ["/dashboard", "/profile", "/filings", "/questionnaire", "/documents", "/filing-review", "/messages", "/payments", "/referrals", "/help", "/notifications", "/account-settings"]],
    [preparer, ["/workspace", "/queue", "/support-queue"]],
    [reviewer, ["/workspace"]],
    [admin, ["/admin", "/reports", "/customers", "/staff", "/leads", "/support", "/billing", "/referral-admin", "/audit", "/content"]],
  ];
  await test.step("every portal screen fits five widths and passes the accessibility scan", async () => {
    for (const [who, routes] of screens) {
      who.page.on("pageerror", (error) => errors.push(`${who.page.url()} ${error.message}`));
      for (const route of routes) {
        await who.page.goto(route);
        await settle(who.page);
        for (const width of widths) {
          await who.page.setViewportSize({ width, height: 900 });
          await expectNoSidewaysScroll(who.page, `${route} at ${width}`);
          if (width === 390 || width === 1440) await expectAccessible(who.page, `${route} at ${width}`);
        }
      }
    }
    expect(errors).toEqual([]);
  });

  await test.step("final screenshots of the dashboards and public pages", async () => {
    const capture = async (who: Person, route: string, name: string) => {
      for (const [size, width] of [["desktop", 1440], ["mobile", 390]] as const) {
        await who.page.setViewportSize({ width, height: 900 });
        await who.page.emulateMedia({ reducedMotion: "reduce" });
        await who.page.goto(route);
        await who.page.waitForLoadState("networkidle");
        await who.page.evaluate(async () => {
          for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo({ top: y, behavior: "instant" }); await new Promise((resolve) => setTimeout(resolve, 60)); }
          window.scrollTo({ top: 0, behavior: "instant" });
          // WebKit can leave decode() unsettled for a lazy image, so the wait is bounded.
          const decoded = [...document.images].filter((image) => image.offsetParent && !image.complete).map((image) => image.decode().catch(() => undefined));
          await Promise.race([Promise.all(decoded), new Promise((resolve) => setTimeout(resolve, 5_000))]);
        });
        await who.page.addStyleTag({ content: "nextjs-portal{display:none}" });
        await who.page.screenshot({ path: shot(`${size}-${name}`), fullPage: true, type: "jpeg", quality: 70 });
      }
    };
    await capture(customer, "/dashboard", "customer-dashboard");
    await capture(preparer, "/workspace", "staff-workspace");
    await capture(admin, "/admin", "admin-overview");
    await capture(customer, "/referrals", "customer-referrals");
    for (const route of ["/", "/about", "/services", "/how-it-works", "/checklist", "/faq", "/contact", "/refer-a-friend", "/login", "/register"]) {
      await capture(visitor, route, route === "/" ? "home" : route.slice(1));
    }
  });
});
