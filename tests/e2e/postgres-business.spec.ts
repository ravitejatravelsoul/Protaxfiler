// Phase 5A.5: business modules against PostgreSQL, with separate synthetic accounts.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { expect, test, type Browser } from "@playwright/test";
import {
  accept, address, api, configureSyntheticPaymentInstructions, connectDatabase, database, enroll, invite, mail, password, person,
  screenshot, signIn, syntheticPaymentReference, unlockFinancialActions, workflow, type Person, openTab,
} from "./postgres-helpers";
import { startApplication, stopApplication, testDataDirectory, type ApplicationServer } from "./postgres-server";

test.describe.configure({ mode: "serial" });

let server: ApplicationServer;
let superAdmin: Person;
let admin: Person;
let preparer: Person;
let reviewer: Person;
let customer: Person;
let referred: Person;
let filingId = "";

const pdf = (label: string) => `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Synthetic (${label}) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`;

async function upload(who: Person, fields: Record<string, string>, content: string) {
  return who.page.evaluate(async (input) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(input.fields)) form.set(key, value);
    form.set("file", new File([input.content], "synthetic.pdf", { type: "application/pdf" }));
    const response = await fetch("/api/documents", { method: "POST", body: form });
    return { status: response.status, body: await response.json() as { documentId?: string } };
  }, { fields, content });
}

async function register(who: Person, url = "/register") {
  await who.page.goto(url);
  await who.page.getByLabel("First name").fill(who.email.split("-")[0]);
  await who.page.getByLabel("Last name").fill("Synthetic");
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

const rows = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) =>
  (await database.query<T>(sql, values)).rows;
const userId = async (who: Person) => (await rows<{ id: string }>("SELECT id FROM users WHERE email=$1", [who.email]))[0].id;
const sum = async (sql: string, values: unknown[]) => Number((await rows<{ total: string }>(sql, values))[0].total ?? 0);
const creditOf = async (who: Person) => sum("SELECT COALESCE(sum(amount_cents),0) AS total FROM referral_ledger WHERE user_id=$1", [await userId(who)]);
const main = (who: Person) => who.page.locator("main");

async function newPerson(browser: Browser, name: string) {
  return person(browser, address(name));
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  server = await startApplication();
  await connectDatabase();
  await database.query("DELETE FROM auth_rate_limits WHERE key_hash LIKE 'lead:%'");
  await database.query("UPDATE identity_verification_policies SET retired_at=now() WHERE retired_at IS NULL");
  await database.query("UPDATE referral_campaigns SET enabled=false");

  superAdmin = await newPerson(browser, "superbiz");
  admin = await newPerson(browser, "adminbiz");
  preparer = await newPerson(browser, "preparerbiz");
  reviewer = await newPerson(browser, "reviewerbiz");
  customer = await newPerson(browser, "customerbiz");
  referred = await newPerson(browser, "referredbiz");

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
  await register(customer);
});

test.afterAll(async () => {
  await database?.query("UPDATE identity_verification_policies SET retired_at=now() WHERE retired_at IS NULL").catch(() => {});
  await database?.query("UPDATE referral_campaigns SET enabled=false").catch(() => {});
  await database?.end();
  if (server) await stopApplication(server);
});

test("A: a mistaken request is cancelled and an acknowledged return is corrected", async () => {
  test.setTimeout(600_000);
  filingId = (await ok(customer, "filing.create", { taxYear: 2025, filingType: "Original return", filingScope: "Federal" })).filingId as string;
  await ok(customer, "questionnaire.save", { filingId, answers: { filingStatus: "Single", incomeSources: ["W-2 wages"] } });
  const w2 = (await upload(customer, { applicationId: filingId, category: "W-2" }, pdf(`w2 ${filingId}`))).body.documentId!;
  await ok(customer, "filing.confirm-information", { filingId, information: { firstName: "Synthetic", lastName: "Customer" }, expectedRevision: 0 });
  await ok(customer, "filing.submit", { filingId });
  await ok(admin, "filing.assign", { filingId, preparerEmail: preparer.email, reviewerEmail: reviewer.email });
  await ok(preparer, "filing.status", { filingId, status: "In Preparation" });
  await ok(preparer, "document.review", { documentId: w2, decision: "approved" });
  await ok(preparer, "document.request", { filingId, category: "1099", instructions: "Requested by mistake." });

  await preparer.page.goto("/workspace");
  await preparer.page.getByRole("combobox", { name: "Application", exact: true }).selectOption(filingId);
  await openTab(preparer.page, "Requests");
  const requests = preparer.page.getByRole("region", { name: "Document requests" });
  await requests.getByRole("button", { name: "Cancel request" }).click();
  await expect(preparer.page.getByRole("alert").filter({ hasText: "Check the values" })).toBeVisible();
  await requests.getByLabel(/^Cancellation reason/).fill("No 1099 income was reported.");
  await requests.getByRole("button", { name: "Cancel request" }).click();
  await expect(requests.getByRole("listitem")).toContainText("cancelled");
  await preparer.page.screenshot({ path: screenshot("request-cancelled"), fullPage: true });

  const acknowledge = async (label: string) => {
    const returned = (await upload(preparer, { applicationId: filingId, category: "Prepared return" }, pdf(`return ${label} ${filingId}`))).body.documentId!;
    await ok(preparer, "filing.status", { filingId, status: "Ready for Quality Review" });
    await ok(reviewer, "filing.status", { filingId, status: "In Quality Review" });
    await ok(reviewer, "document.review", { documentId: returned, decision: "approved", checklistVerified: true });
    await customer.page.goto("/filing-review");
    await customer.page.getByRole("button", { name: "Acknowledge receipt of review copy" }).click();
    await expect(customer.page.getByText("This is not a signature or filing authorization.").first()).toBeVisible();
    return returned;
  };
  const first = await acknowledge("v1");
  const receipts = () => rows("SELECT * FROM return_reviews WHERE document_id=$1 ORDER BY created_at", [first]);
  const original = await receipts();

  expect((await workflow(preparer, "filing.reopen", { filingId, reason: "not allowed" })).status).toBe(403);
  await admin.page.goto(`/admin?applicationId=${filingId}&tab=return`);
  await admin.page.getByLabel("Reason for reopening").fill("Synthetic wage correction received.");
  await admin.page.getByRole("button", { name: "Reopen return" }).click();
  await expect(admin.page.getByText("no filed return was amended")).toBeVisible();
  await admin.page.screenshot({ path: screenshot("return-reopened"), fullPage: true });

  const correction = await upload(customer, { applicationId: filingId, category: "Other supporting document" }, pdf(`correction ${filingId}`));
  expect(correction.status).toBe(201);
  await ok(preparer, "document.review", { documentId: correction.body.documentId, decision: "approved" });
  const second = await acknowledge("v2");

  expect(await receipts()).toEqual(original);
  expect((await customer.page.request.get(`/api/documents/${first}`)).status()).toBe(200);
  expect((await customer.page.request.get(`/api/documents/${second}`)).status()).toBe(200);
  await expect(customer.page.getByRole("link", { name: "Download Prepared return v1 (replaced)" })).toBeVisible();
  await expect(customer.page.getByText("Version 1 · Review receipt recorded")).toBeVisible();
  await expect(customer.page.getByText("Version 2 · Review receipt recorded")).toBeVisible();
  await customer.page.screenshot({ path: screenshot("corrected-return-history"), fullPage: true });
});

test("B and D: referral reward, invoice credit, reported payment, cancellation and reversal reconcile", async () => {
  test.setTimeout(600_000);
  await configureSyntheticPaymentInstructions(admin, "Synthetic business-test instructions only. No transfer can be made.");
  await admin.page.goto("/referral-admin");
  await admin.page.getByLabel("Campaign name").fill("Synthetic welcome");
  await admin.page.locator('input[name="rewardValue"]').fill("25.00");
  await admin.page.locator('select[name="qualifyingEvent"]').selectOption("invoice_paid");
  await admin.page.locator('textarea[name="terms"]').fill("Synthetic local terms.");
  await admin.page.getByRole("checkbox", { name: "Enable this local campaign" }).check();
  await admin.page.getByRole("button", { name: "Create campaign" }).click();
  await expect(admin.page.getByText("Referral campaign created.")).toBeVisible();

  await customer.page.goto("/referrals");
  const code = await customer.page.getByTestId("referral-code").innerText();
  await referred.page.goto(`/register?ref=${code}`);
  await expect(referred.page.getByLabel("Referral code (optional)")).toHaveValue(code);
  await register(referred, `/register?ref=${code}`);

  // Duplicate attribution and self-referral are refused by the registration endpoint.
  const signup = (email: string) => api(referred, "/api/register", { firstName: "Dup", lastName: "Synthetic", email, password, referralCode: code });
  expect((await signup(referred.email)).status).toBe(409);
  expect((await signup(customer.email.replace("@", "+again@"))).status).toBe(400);

  await admin.page.goto("/referral-admin");
  const row = admin.page.getByRole("listitem", { name: `Referral of ${referred.email.split("-")[0]} Synthetic` }).first();
  await row.getByRole("button", { name: "Qualify" }).click();
  await expect(admin.page.getByRole("alert").filter({ hasText: "has not happened" })).toBeVisible();

  const invoice = async (who: Person, description: string, amountCents: number) => {
    const requestId = randomUUID();
    await unlockFinancialActions(admin);
    await ok(admin, "invoice.create", { requestId, customerId: await userId(who), description, amountCents });
    return requestId;
  };
  const qualifying = await invoice(referred, "Referred service", 10000);
  await ok(admin, "invoice.payment", { requestId: randomUUID(), invoiceId: qualifying, amountCents: 10000 });
  await row.getByRole("button", { name: "Qualify" }).click();
  await row.getByRole("button", { name: "Approve local credit" }).click();
  await expect(row).toContainText("approved");
  const referralId = (await rows<{ id: string }>("SELECT id FROM referrals WHERE referred_id=$1", [await userId(referred)]))[0].id;
  expect((await workflow(admin, "referral.approve", { id: referralId })).status).toBe(409);
  expect(await creditOf(customer)).toBe(2500);
  await admin.page.screenshot({ path: screenshot("referral-admin"), fullPage: true });

  // Admin creates an invoice and applies a discount in the UI.
  await admin.page.goto("/billing");
  await unlockFinancialActions(admin);
  await admin.page.locator('select[name="customerId"]').selectOption(await userId(customer));
  await admin.page.locator('input[name="description"]').first().fill("Preparation service");
  await admin.page.locator('input[name="amount"]').first().fill("200.00");
  await admin.page.getByRole("button", { name: "Create invoice" }).click();
  await expect(admin.page.getByText("Invoice saved.")).toBeVisible();
  const adminInvoice = admin.page.getByRole("listitem", { name: "Invoice Preparation service" }).first();
  await adminInvoice.locator('select[name="kind"]').selectOption("discount");
  await adminInvoice.getByLabel("Entry amount").fill("20.00");
  await adminInvoice.getByLabel("Entry description").fill("Synthetic discount");
  await adminInvoice.getByRole("button", { name: "Add entry" }).click();
  await expect(adminInvoice).toContainText("Balance $180.00");

  await customer.page.goto("/payments");
  const own = customer.page.getByRole("listitem", { name: "Invoice Preparation service" });
  await own.getByRole("button", { name: "Apply referral credit" }).click();
  await expect(customer.page.getByText("Referral credit applied to the invoice.")).toBeVisible();
  await expect(own).toContainText("Balance $155.00");
  expect(await creditOf(customer)).toBe(0);
  await customer.page.screenshot({ path: screenshot("customer-invoices"), fullPage: true });

  await customer.page.goto("/payments");
  const paymentInvoice = customer.page.getByRole("listitem", { name: "Invoice Preparation service" });
  await paymentInvoice.getByLabel("Method").selectOption("ach");
  await paymentInvoice.getByLabel("Amount sent (USD)").fill("55.00");
  await paymentInvoice.getByLabel("Date sent").fill(new Date().toISOString().slice(0, 10));
  await paymentInvoice.getByLabel("Non-sensitive transaction reference").fill(syntheticPaymentReference());
  await paymentInvoice.getByRole("button", { name: "Report external payment" }).click();
  await expect(customer.page.getByText("Payment report saved for staff verification. The invoice is not marked paid yet.")).toBeVisible();
  await expect(paymentInvoice).toContainText("Balance $155.00");

  await admin.page.goto("/billing");
  await unlockFinancialActions(admin);
  const pendingPaymentInvoice = admin.page.getByRole("listitem", { name: "Invoice Preparation service" }).first();
  await pendingPaymentInvoice.getByRole("button", { name: "Verify payment" }).click();
  await expect(pendingPaymentInvoice).toContainText("Balance $100.00");
  await expect(pendingPaymentInvoice).toContainText("partially paid");
  await admin.page.screenshot({ path: screenshot("billing-admin"), fullPage: true });

  const invoiceId = (await rows<{ id: string }>("SELECT id FROM invoices WHERE customer_id=$1 AND description='Preparation service'", [await userId(customer)]))[0].id;
  expect((await workflow(customer, "invoice.payment", { requestId: randomUUID(), invoiceId, amountCents: 100 })).status).toBe(403);
  expect((await workflow(customer, "invoice.cancel", { invoiceId, reason: "no" })).status).toBe(403);
  expect((await workflow(referred, "invoice.redeem-credit", { requestId: randomUUID(), invoiceId, amountCents: 100 })).status).toBe(404);
  expect((await workflow(customer, "payment.checkout", {})).status).toBe(503);
  // A retried request is recorded once.
  const requestId = randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) await ok(admin, "invoice.payment", { requestId, invoiceId, amountCents: 1000 });
  const balance = () => sum("SELECT sum(amount_cents) AS total FROM invoice_entries WHERE invoice_id=$1", [invoiceId]);
  expect(await balance()).toBe(9000);

  await unlockFinancialActions(admin);
  const currentInvoice = admin.page.getByRole("listitem", { name: "Invoice Preparation service" }).first();
  await currentInvoice.getByLabel("Cancellation reason").fill("Synthetic correction of the invoice.");
  await currentInvoice.getByRole("button", { name: "Cancel invoice" }).click();
  await expect(currentInvoice).toContainText("Balance $0.00");
  expect(await balance()).toBe(0);
  expect(await creditOf(customer)).toBe(2500);

  // Concurrent redemption of the same credit: only one succeeds.
  const targets = [await invoice(customer, "Concurrent one", 5000), await invoice(customer, "Concurrent two", 5000)];
  const results = await Promise.all(targets.map((id) => workflow(customer, "invoice.redeem-credit", { requestId: randomUUID(), invoiceId: id, amountCents: 2500 })));
  expect(results.map((item) => item.status).sort()).toEqual([200, 409]);
  expect(await creditOf(customer)).toBe(0);
  expect((await workflow(admin, "referral.reverse", { id: referralId, reason: "too early" })).status).toBe(409);
  for (const id of targets) {
    await unlockFinancialActions(admin);
    await ok(admin, "invoice.cancel", { invoiceId: id, reason: "Synthetic cleanup" });
  }
  await ok(admin, "referral.reverse", { id: referralId, reason: "Synthetic reversal" });
  expect(await creditOf(customer)).toBe(0);
  expect(await sum("SELECT sum(e.amount_cents) AS total FROM invoice_entries e JOIN invoices i ON i.id=e.invoice_id WHERE i.customer_id=$1", [await userId(customer)])).toBe(0);
  await customer.page.goto("/referrals");
  await expect(customer.page.getByTestId("credit-balance")).toHaveText("$0.00");
  await expect(main(customer).getByText(/award reversal/)).toBeVisible();
  await customer.page.screenshot({ path: screenshot("referral-ledger"), fullPage: true });
});

test("C: website inquiry to customer, and a support case from opening to reopening", async ({ browser }) => {
  test.setTimeout(600_000);
  const visitor = await newPerson(browser, "visitorbiz");
  const inquire = async (message: string) => {
    await visitor.page.goto("/contact");
    await visitor.page.getByLabel("Your name").fill("Visitor Synthetic");
    await visitor.page.getByLabel("Email address").fill(visitor.email);
    await visitor.page.getByRole("textbox", { name: "How can we help?" }).fill(message);
    await visitor.page.getByRole("button", { name: "Save local inquiry" }).click();
  };
  await inquire("My number is 123-45-6789.");
  await expect(visitor.page.getByText("Remove Social Security")).toBeVisible();
  await inquire("I would like a consultation about a synthetic filing.");
  await expect(visitor.page.getByText("Your inquiry was saved locally for this demo.")).toBeVisible();
  expect(await rows("SELECT id FROM leads WHERE email=$1", [visitor.email])).toHaveLength(1);

  await admin.page.goto("/leads");
  const lead = admin.page.getByRole("region", { name: `Lead ${visitor.email}` });
  await lead.getByLabel("Assign staff email").fill(preparer.email);
  await lead.locator('select[name="status"]').selectOption("Contacted");
  await lead.getByLabel("Internal note").fill("Synthetic first call planned.");
  await lead.getByRole("button", { name: "Save lead" }).click();
  await expect(lead.getByText(`Assigned: ${preparer.email.split("-")[0]}`)).toBeVisible();
  await lead.getByLabel("Date and time").fill("2031-06-03T10:00");
  await lead.getByRole("button", { name: "Schedule appointment" }).click();
  await expect(lead.getByTestId("appointment")).toContainText("2031-06-03 10:00 America/New_York");
  await lead.getByLabel("Date and time").fill("2031-06-04T11:30");
  await lead.getByRole("button", { name: "Reschedule" }).click();
  await expect(lead.getByTestId("appointment")).toContainText("2031-06-04 11:30 America/New_York");
  await lead.getByLabel("Cancellation reason").fill("Synthetic calendar change.");
  await lead.getByRole("button", { name: "Cancel appointment" }).click();
  await expect(lead.getByTestId("appointment")).toContainText("Not scheduled");
  await lead.getByRole("button", { name: "Schedule appointment" }).waitFor();
  await lead.getByLabel("Date and time").fill("2031-06-05T09:00");
  await lead.getByRole("button", { name: "Schedule appointment" }).click();
  await expect(lead.getByTestId("appointment")).toContainText("2031-06-05 09:00");
  await lead.getByRole("button", { name: "Convert to customer" }).click();
  await expect(admin.page.getByRole("alert").filter({ hasText: "register first" })).toBeVisible();
  await register(visitor);
  await lead.getByRole("button", { name: "Convert to customer" }).click();
  await expect(admin.page.getByText("Lead linked to the customer account.")).toBeVisible();
  await lead.getByText("History and internal notes").click();
  await admin.page.screenshot({ path: screenshot("crm-lead"), fullPage: true });

  // Unique per run: a reused local test database still holds earlier cases.
  const subject = `Synthetic document question ${Date.now()}`;
  await customer.page.goto("/help");
  await customer.page.getByLabel("Subject").fill(subject);
  await customer.page.getByLabel("How can we help?").fill("Where do I upload a synthetic form?");
  await customer.page.getByRole("button", { name: "Save support case" }).click();
  await expect(customer.page.getByText("Support case saved.")).toBeVisible();
  const caseId = (await rows<{ id: string }>("SELECT id FROM support_requests WHERE customer_id=$1", [await userId(customer)]))[0].id;
  expect((await workflow(preparer, "support.reply", { id: caseId, message: "unassigned" })).status).toBe(404);

  await admin.page.goto("/support");
  await admin.page.getByLabel("Search cases").fill(subject);
  await admin.page.getByRole("button", { name: "Search", exact: true }).click();
  await admin.page.getByRole("button", { name: new RegExp(subject) }).first().click();
  await admin.page.getByLabel("Assign staff").fill(preparer.email);
  await admin.page.getByRole("button", { name: "Save case routing" }).click();
  await expect(admin.page.getByText("Support case updated.")).toBeVisible();

  const openCase = async (who: Person, url: string) => {
    await who.page.goto(url);
    await who.page.getByRole("button", { name: new RegExp(subject) }).first().click();
  };
  const reply = async (who: Person, text: string, internal = false) => {
    if (internal) await who.page.getByRole("checkbox", { name: "Internal note (staff only)" }).check();
    await who.page.getByLabel("Reply", { exact: true }).fill(text);
    await who.page.getByRole("button", { name: "Save reply" }).click();
    await expect(who.page.getByRole("listitem").filter({ hasText: text })).toBeVisible();
  };
  await openCase(preparer, "/support-queue");
  await reply(preparer, "Internal synthetic triage note.", true);
  await reply(preparer, "Use the documents page.");
  await preparer.page.screenshot({ path: screenshot("support-staff"), fullPage: true });
  await openCase(customer, "/help");
  await expect(customer.page.getByText("Internal synthetic triage note.")).toHaveCount(0);
  expect(JSON.stringify((await api(customer, "/api/workflows?resource=support")).body)).not.toContain("triage");
  await reply(customer, "Thank you, one more question.");
  await openCase(preparer, "/support-queue");
  await preparer.page.getByLabel("Status").selectOption("resolved");
  await preparer.page.getByRole("button", { name: "Save case routing" }).click();
  await expect(preparer.page.getByText("Support case updated.")).toBeVisible();
  await expect(preparer.page.getByText("Resolved; a customer reply reopens it.")).toBeVisible();
  await openCase(customer, "/help");
  await reply(customer, "It is still not working.");
  await expect(customer.page.getByText("Waiting for our team to respond.")).toBeVisible();
  expect((await rows<{ status: string }>("SELECT status FROM support_requests WHERE id=$1", [caseId]))[0].status).toBe("open");
  await openCase(customer, "/help");
  await customer.page.screenshot({ path: screenshot("support-customer"), fullPage: true });

  // Reassignment removes the previous assignee's access.
  await admin.page.goto("/support");
  await admin.page.getByLabel("Search cases").fill(subject);
  await admin.page.getByRole("button", { name: "Search", exact: true }).click();
  await admin.page.getByRole("button", { name: new RegExp(subject) }).first().click();
  await admin.page.getByLabel("Assign staff").fill(reviewer.email);
  await admin.page.getByRole("button", { name: "Save case routing" }).click();
  await expect(admin.page.getByText("Support case updated.")).toBeVisible();
  await preparer.page.goto("/support-queue");
  await expect(preparer.page.getByRole("button", { name: new RegExp(subject) })).toHaveCount(0);
  expect((await workflow(preparer, "support.reply", { id: caseId, message: "old assignee" })).status).toBe(404);
  expect(JSON.stringify((await api(preparer, "/api/workflows?resource=support")).body)).not.toContain(subject);
});

test("E: notifications, preferences, reports, audit, directories and published content", async ({ browser }) => {
  test.setTimeout(600_000);
  const unread = async () => (await api(customer, "/api/workflows?resource=notifications")).body.unreadCount as number;
  await customer.page.goto("/notifications");
  await expect(main(customer).getByText("Support replied").first()).toBeVisible();
  await expect(main(customer).getByText("New invoice").first()).toBeVisible();
  await customer.page.screenshot({ path: screenshot("notifications"), fullPage: true });
  await customer.page.getByRole("button", { name: "Mark all read" }).click();
  await expect.poll(unread).toBe(0);
  // The box changes once the server has saved the preference, so wait for that.
  await customer.page.getByRole("checkbox", { name: "billing updates" }).click();
  await expect(customer.page.getByRole("checkbox", { name: "billing updates" })).not.toBeChecked();
  await expect(customer.page.getByText("Notification preference saved.")).toBeVisible();
  const requestId = randomUUID();
  await unlockFinancialActions(admin);
  await ok(admin, "invoice.create", { requestId, customerId: await userId(customer), description: "Muted invoice", amountCents: 1500 });
  expect(await unread()).toBe(0);
  await ok(customer, "notification.preferences", { category: "billing", enabled: true });
  await preparer.page.goto("/notifications");
  await expect(main(preparer).getByText("Appointment scheduled").first()).toBeVisible();

  await admin.page.goto("/reports");
  await expect(admin.page.getByRole("link", { name: "Accounts receivable" })).toContainText("$");
  const expected = await sum("SELECT sum(amount_cents) AS total FROM invoice_entries", []);
  await expect(admin.page.getByRole("link", { name: "Accounts receivable" })).toContainText(`$${(expected / 100).toFixed(2)}`);
  await admin.page.getByLabel("Tax year").selectOption("2025");
  const reportPager = admin.page.getByRole("navigation", { name: "Filing report pages" });
  const customerFiling = admin.page.getByRole("link", { name: new RegExp(`${customer.email.split("-")[0]} Synthetic · 2025`) }).first();
  await expect(reportPager).toBeVisible();
  let reportPage = 1;
  while (await customerFiling.count() === 0) {
    const nextPage = reportPager.getByRole("button", { name: "Next" });
    if (await nextPage.isDisabled()) break;
    await nextPage.click();
    reportPage += 1;
    await expect(reportPager).toContainText(`page ${reportPage} of`);
  }
  await expect(customerFiling).toBeVisible();
  await admin.page.screenshot({ path: screenshot("admin-reports") });

  await admin.page.goto("/audit");
  await admin.page.getByLabel("Event starts with").fill("invoice.");
  await admin.page.getByRole("button", { name: "Apply filters" }).click();
  await expect(admin.page.getByRole("cell", { name: "invoice.created" }).first()).toBeVisible();
  await expect(admin.page.getByRole("cell", { name: "support.replied" })).toHaveCount(0);
  const audit = await api(admin, "/api/workflows?resource=audit");
  expect(JSON.stringify(audit.body)).not.toContain("details_json");
  await admin.page.screenshot({ path: screenshot("audit-viewer"), fullPage: true });

  await admin.page.goto("/customers");
  await admin.page.getByLabel("Search customers").fill(customer.email);
  await admin.page.getByRole("button", { name: `${customer.email.split("-")[0]} Synthetic` }).click();
  await expect(admin.page.getByRole("region", { name: "Customer detail" })).toContainText("Original return");
  await admin.page.screenshot({ path: screenshot("customer-directory"), fullPage: true });

  const question = `Synthetic published question ${Date.now()}`;
  await admin.page.goto("/content");
  const form = admin.page.getByRole("form", { name: "New content" });
  await form.locator('select[name="kind"]').selectOption("faq");
  await form.getByLabel("Title").fill(question);
  await form.getByLabel("Text").fill("Synthetic published answer.");
  await form.getByRole("button", { name: "Add content" }).click();
  await expect(admin.page.getByText("Draft saved; it is not public.")).toBeVisible();
  const visitor = await newPerson(browser, "readerbiz");
  await visitor.page.goto("/faq");
  await expect(visitor.page.getByRole("heading", { name: "Frequently asked questions" })).toBeVisible();
  await expect(visitor.page.getByText("Does this calculate my refund?")).toHaveCount(0);
  await expect(visitor.page.getByText(question)).toHaveCount(0);
  const itemId = (await rows<{ id: string }>("SELECT id FROM content_items WHERE title=$1", [question]))[0].id;
  const publish = (published: boolean) => ok(admin, "content.save", { id: itemId, kind: "faq", title: question, body: "Synthetic published answer.", position: 900, published });
  await publish(true);
  await visitor.page.reload();
  await expect(visitor.page.getByText(question)).toBeVisible();
  await admin.page.goto("/content");
  await admin.page.screenshot({ path: screenshot("content-admin"), fullPage: true });
  await publish(false);

  await visitor.page.goto("/");
  await expect(visitor.page.getByText("Teja's Development")).toBeVisible();
});

test("F: isolation, restricted access, MFA recovery and persistence", async ({ browser }) => {
  test.setTimeout(600_000);
  for (const resource of ["leads", "reports", "audit", "content", "mfa-recovery", "referral-admin"]) {
    for (const who of [customer, preparer]) {
      expect((await api(who, `/api/workflows?resource=${resource}`)).status, resource).toBe(403);
    }
  }
  const otherView = JSON.stringify([
    (await api(referred, "/api/workflows?resource=invoices")).body,
    (await api(referred, "/api/workflows?resource=support")).body,
    (await api(referred, "/api/workflows?resource=notifications")).body,
  ]);
  expect(otherView).not.toContain("Preparation service");
  expect(otherView).not.toContain("Synthetic document question");
  expect((await api(referred, `/api/workflows?resource=documents&applicationId=${filingId}`)).status).toBe(404);

  // Public form: a filled honeypot saves nothing and repeated submissions are throttled.
  const visitor = await newPerson(browser, "abusebiz");
  await visitor.page.goto("/contact");
  const send = (extra: Record<string, unknown> = {}) => workflow(visitor, "lead.create", { name: "Abuse", email: visitor.email, message: "Synthetic", ...extra });
  expect((await send({ website: "http://spam.invalid" })).status).toBe(201);
  expect(await rows("SELECT id FROM leads WHERE email=$1", [visitor.email])).toHaveLength(0);
  const statuses = [];
  for (let attempt = 0; attempt < 4; attempt += 1) statuses.push((await send()).status);
  expect(statuses).toEqual([201, 201, 201, 429]);

  // MFA recovery is fail-closed until an identity-verification policy exists.
  await customer.page.goto("/account-settings");
  await customer.page.getByRole("button", { name: "Set up authenticator MFA" }).click();
  customer.secret = (await customer.page.locator("code").innerText()).trim();
  const { totp } = await import("./postgres-helpers");
  await customer.page.getByLabel("Current authenticator code").fill(await totp(customer));
  await customer.page.getByRole("button", { name: "Confirm MFA setup" }).click();
  await expect(customer.page.getByRole("region", { name: "Recovery codes" })).toBeVisible();
  await admin.page.goto("/mfa-recovery");
  await expect(admin.page.getByRole("note")).toContainText("Recovery is unavailable");
  expect((await workflow(admin, "mfa-recovery.request", { email: customer.email, method: "any", evidence: "SYN-1" })).status).toBe(503);
  await admin.page.screenshot({ path: screenshot("mfa-recovery-unavailable"), fullPage: true });

  await database.query("INSERT INTO identity_verification_policies(id,version,methods,approved_by) VALUES($1,'TEST-ONLY','{synthetic-video-check}','Automated test fixture, not a business approval')", [randomUUID()]);
  expect((await workflow(preparer, "mfa-recovery.request", { email: customer.email, method: "synthetic-video-check", evidence: "SYN-1" })).status).toBe(403);
  await admin.page.goto("/mfa-recovery");
  await admin.page.getByLabel("Customer email").fill(customer.email);
  await admin.page.getByLabel("Evidence reference").fill("SYNTHETIC-TICKET-1");
  await admin.page.getByRole("button", { name: "Record request" }).click();
  await expect(admin.page.getByText("A different super-administrator must approve it.")).toBeVisible();
  const requestId = (await rows<{ id: string }>("SELECT id FROM mfa_recovery_requests WHERE customer_id=$1", [await userId(customer)]))[0].id;
  expect((await workflow(admin, "mfa-recovery.decide", { id: requestId, approve: true })).status).toBe(403);
  await superAdmin.page.goto("/mfa-recovery");
  const request = superAdmin.page.getByRole("listitem").filter({ hasText: "SYNTHETIC-TICKET-1" }).first();
  await request.getByRole("button", { name: "Approve and remove old credentials" }).click();
  await expect(superAdmin.page.getByText("Recovery approved.")).toBeVisible();
  await superAdmin.page.screenshot({ path: screenshot("mfa-recovery-approved"), fullPage: true });
  expect((await api(customer, "/api/workflows?resource=filings")).status).toBe(401);

  const link = await mail(customer.email);
  await signIn(customer);
  await expect(customer.page.getByRole("alert").filter({ hasText: "Invalid" })).toBeVisible();
  customer.password = "Synthetic-Recovered-Password-2026!";
  await customer.page.goto(link);
  await customer.page.getByLabel("New password").fill(customer.password);
  await customer.page.getByLabel("Confirm password").fill(customer.password);
  await customer.page.getByRole("button", { name: "Update password" }).click();
  await expect(customer.page.getByText("Password updated.")).toBeVisible();
  await signIn(customer);
  await enroll(customer);
  await customer.page.goto("/dashboard");
  await expect(customer.page.getByText("Your tax-year applications")).toBeVisible();

  // Records survive a restart, and local-only money and public features switch off.
  const before = await rows("SELECT (SELECT count(*) FROM invoices) AS i,(SELECT count(*) FROM support_messages) AS s,(SELECT count(*) FROM leads) AS l");
  const pages = browser.contexts().flatMap((context) => context.pages());
  await Promise.all(pages.map((page) => page.goto("about:blank")));
  await stopApplication(server);
  server = await startApplication({ ENABLE_LOCAL_WORKFLOWS: "false" });
  await admin.page.goto("/security");
  await visitor.page.goto("/security");
  expect(await rows("SELECT (SELECT count(*) FROM invoices) AS i,(SELECT count(*) FROM support_messages) AS s,(SELECT count(*) FROM leads) AS l")).toEqual(before);
  const invoiceId = (await rows<{ id: string }>("SELECT id FROM invoices WHERE description='Muted invoice' ORDER BY created_at DESC LIMIT 1"))[0].id;
  expect((await workflow(admin, "invoice.payment", { requestId: randomUUID(), invoiceId, amountCents: 100 })).status).toBe(503);
  expect((await workflow(admin, "referral.approve", { id: randomUUID() })).status).toBe(503);
  expect((await workflow(visitor, "lead.create", { name: "x", email: visitor.email, message: "x" })).status).toBe(503);
  expect((await api(admin, "/api/workflows?resource=invoices")).body.invoices.length).toBeGreaterThan(0);

  const files = fs.existsSync(testDataDirectory) ? fs.readdirSync(testDataDirectory, { recursive: true }).map(String) : [];
  expect(files.filter((name) => /\.(sqlite|sqlite3|db)(-wal|-shm)?$/i.test(name))).toEqual([]);
});
