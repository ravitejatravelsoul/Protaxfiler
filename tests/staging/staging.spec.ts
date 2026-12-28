// The whole staging stack, through the real browser UI, with mail read from the capture
// service. Synthetic identities and files only. Needs a fresh installation.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible } from "../support/accessibility";
import { api, assign, confirmInformation, enroll, invite, openTab, password, person, signIn, totp, workflow, type Person } from "../e2e/postgres-helpers";

const base = "http://localhost:3200";
const mailApi = "http://127.0.0.1:8225/api/v1";
const run = `${Date.now()}`.slice(-7);
const address = (name: string) => `${name}-${run}@synthetic.protaxfiler.test`;
const shot = (name: string) => `docs/review/screenshots/staging-${name}.png`;
const composeFile = "infra/staging/compose.yml";

/** Secrets are read from the generated files and never printed. */
const secretsFile = (name: string) => Object.fromEntries(fs.readFileSync(`infra/staging/secrets/${name}`, "utf8").split("\n").filter(Boolean)
  .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));

function compose(args: string[], env: Record<string, string> = {}): string {
  return execFileSync("docker", ["compose", "-f", composeFile, ...args], { encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
}
const sql = (query: string) => compose(["exec", "-T", "postgres", "psql", "-U", "postgres", "-d", "protaxfiler", "-Atc", query]).trim();
const count = (query: string) => Number(sql(query));
const up = () => compose(["up", "-d", "--wait"]);

/** Kills the supervised child inside a service, leaving its supervisor to notice. */
function signalChild(service: string, script: string, signal: "KILL" | "STOP") {
  compose(["exec", "-T", service, "sh", "-c",
    `for p in /proc/[0-9]*; do c=$(tr '\\0' ' ' < $p/cmdline 2>/dev/null); case "$c" in *supervise*) ;; *"${script}"*) kill -${signal} \${p#/proc/}; exit 0;; esac; done; exit 1`]);
}

type Mail = { ID: string; Subject: string };
/** A connection kept from before a restart is reset by the new container; ask again. */
async function mailFetch(url: string): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch(url);
    } catch (error) {
      if (attempt === 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
async function inbox(to: string, subject = ""): Promise<Mail[]> {
  const response = await mailFetch(`${mailApi}/search?query=${encodeURIComponent(`to:"${to}"`)}&limit=200`);
  return ((await response.json()).messages as Mail[]).filter((message) => message.Subject.includes(subject));
}
async function message(id: string) {
  return (await (await mailFetch(`${mailApi}/message/${id}`)).json()) as { Text: string; HTML: string; Subject: string };
}
async function emailLink(to: string, subject: string): Promise<string> {
  await expect.poll(async () => (await inbox(to, subject)).length, { timeout: 60_000, message: `${subject} email` }).toBeGreaterThan(0);
  const body = await message((await inbox(to, subject))[0].ID);
  return /: (http\S+)/.exec(body.Text)![1];
}

const marker = "PROTAXFILER-SYNTHETIC";
const pdf = (label: string, synthetic = true) => Buffer.from(
  `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Note (${synthetic ? marker : "unmarked"} ${label}) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`);
const file = (name: string, buffer: Buffer) => ({ name, mimeType: "application/pdf", buffer });

async function upload(who: Person, applicationId: string, category: string, bytes: Buffer) {
  return who.page.evaluate(async (input) => {
    const form = new FormData();
    form.set("applicationId", input.applicationId);
    form.set("category", input.category);
    form.set("file", new File([Uint8Array.from(atob(input.base64), (c) => c.charCodeAt(0))], "synthetic.pdf", { type: "application/pdf" }));
    const response = await fetch("/api/documents", { method: "POST", body: form });
    return { status: response.status, body: await response.json() as { documentId?: string; error?: string } };
  }, { applicationId, category, base64: bytes.toString("base64") });
}

const documentItem = (page: Page, id: string) => page.getByRole("listitem").filter({ has: page.locator(`a[href="/api/documents/${id}"]`) });
const conversation = (page: Page) => page.getByRole("region", { name: "Secure messages" });
const state = (id: string) => sql(`SELECT status FROM applications WHERE id='${id}'`);
const userId = (email: string) => sql(`SELECT id FROM users WHERE email='${email}'`);
const latestDocument = (filing: string) => sql(`SELECT id FROM documents WHERE application_id='${filing}' ORDER BY created_at DESC LIMIT 1`);

async function openFiling(who: Person, filingId: string) {
  await who.page.goto("/workspace");
  await who.page.getByRole("combobox", { name: "Application", exact: true }).selectOption(filingId);
  await expect(who.page.getByText(filingId, { exact: true })).toBeVisible();
}

async function setStatus(who: Person, filingId: string, status: string, reason = "") {
  if (reason) await who.page.getByLabel(/^Reason/).fill(reason);
  await who.page.getByRole("button", { name: status, exact: true }).click();
  await expect.poll(() => state(filingId)).toBe(status);
  await expect(who.page.getByRole("combobox", { name: "Application", exact: true }).locator("option:checked")).toContainText(status);
}

async function register(who: Person, first: string, url = "/register") {
  await who.page.goto(url);
  await who.page.getByLabel("First name").fill(first);
  await who.page.getByLabel("Last name").fill("Synthetic");
  await who.page.getByLabel("Email address").fill(who.email);
  await who.page.getByLabel("Create password").fill(password);
  await who.page.getByLabel("Confirm password").fill(password);
  await who.page.getByRole("checkbox").check();
  await who.page.getByRole("button", { name: "Create account" }).click();
  await expect(who.page.getByText("We sent you a verification email.")).toBeVisible();
  // The link is only in the email.
  await expect(who.page.getByRole("link", { name: /verification link/ })).toHaveCount(0);
}

async function enrollCustomer(who: Person) {
  await who.page.goto("/account-settings");
  await who.page.getByRole("button", { name: "Set up authenticator MFA" }).click();
  who.secret = (await who.page.locator("code").innerText()).trim();
  who.lastStep = 0;
  await who.page.getByLabel("Current authenticator code").fill(await totp(who));
  await who.page.getByRole("button", { name: "Confirm MFA setup" }).click();
  await expect(who.page.getByRole("region", { name: "Recovery codes" })).toBeVisible();
  await signIn(who, "totp");
  await expect(who.page).toHaveURL(/\/dashboard$/);
}

/** Profile, filing, questionnaire and confirmed filing information, all on screen. */
async function prepareFiling(who: Person, first: string): Promise<string> {
  const page = who.page;
  await page.goto("/profile");
  await page.getByLabel("First name").fill(first);
  await page.getByLabel("Last name").fill("Synthetic");
  await page.getByLabel("Email address").fill(who.email);
  await page.getByLabel("City").fill("Testville");
  await page.getByRole("button", { name: "Save local profile" }).click();
  await expect(page.getByText("Profile saved.")).toBeVisible();
  await page.goto("/new-filing");
  await page.locator('select[name="taxYear"]').selectOption("2025");
  await page.locator('select[name="filingType"]').selectOption("Original return");
  await page.locator('select[name="filingScope"]').selectOption("Federal");
  await page.getByRole("button", { name: "Create local filing" }).click();
  await expect(page.getByText("Filing workspace created.")).toBeVisible();
  const filingId = sql(`SELECT id FROM applications WHERE customer_id='${userId(who.email)}'`);
  await page.goto("/questionnaire");
  await page.getByLabel("Filing status").selectOption("Single");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByLabel("W-2 wages").check();
  await page.getByRole("button", { name: "Save and resume later" }).click();
  await expect(page.getByText("Questionnaire answers saved.")).toBeVisible();
  await confirmInformation(who);
  return filingId;
}

async function uploadInDocumentCentre(who: Person, category: string, name: string, bytes: Buffer) {
  await who.page.goto("/documents");
  await who.page.locator('select[name="category"]').selectOption(category);
  await who.page.locator('input[name="file"]').setInputFiles(file(name, bytes));
  const saved = who.page.waitForResponse((response) => response.url().endsWith("/api/documents") && response.request().method() === "POST");
  await who.page.getByRole("button", { name: "Upload and scan" }).click();
  expect((await saved).status()).toBe(201);
}

const alertsOpen = () => sql("SELECT string_agg(alert_key,',' ORDER BY alert_key) FROM operational_alerts WHERE resolved_at IS NULL");
const waitForAlert = (key: string, present: boolean) => expect.poll(() => alertsOpen().split(",").includes(key), { timeout: 120_000, message: `${key} ${present ? "raised" : "cleared"}` }).toBe(present);

test("staging: registration to reviewed return, then restarts and failures", async ({ browser }) => {
  const bootstrap = secretsFile("init.env");
  const owner = await person(browser, bootstrap.BOOTSTRAP_ADMIN_EMAIL);
  owner.password = bootstrap.BOOTSTRAP_ADMIN_PASSWORD;
  const preparer = await person(browser, address("preparer"));
  const reviewer = await person(browser, address("reviewer"));
  const casey = await person(browser, address("casey"));
  const robin = await person(browser, address("robin"));
  let filing = "";
  let robinFiling = "";

  await test.step("the stack is healthy and closed to production", async () => {
    expect(count("SELECT count(*) FROM users"), "run this against a fresh installation").toBe(1);
    const health = await (await fetch(`${base}/api/health?readiness=1`)).json();
    expect(health.productionReady).toBe(false);
    expect(health.checks).toMatchObject({ databaseConnectivity: true, migrationsCurrent: true, documentStorage: true, malwareScanner: true });
  });

  await test.step("staff are invited by email and enroll MFA", async () => {
    await owner.page.goto("/login");
    // Nothing is offered or filled in: the demo accounts do not exist here.
    await expect(owner.page.getByLabel("Email address")).toHaveValue("");
    await expect(owner.page.getByText("Local demo accounts")).toHaveCount(0);
    await signIn(owner);
    await enroll(owner);
    for (const [invitee, role] of [[preparer, "tax_preparer"], [reviewer, "tax_reviewer"]] as const) {
      await invite(owner, invitee, role);
      const link = await emailLink(invitee.email, "invited");
      await invitee.page.goto(link);
      await invitee.page.getByLabel("Your name").fill(role === "tax_preparer" ? "Perry Synthetic" : "Riley Synthetic");
      await invitee.page.getByLabel("New password").fill(password);
      await invitee.page.getByLabel("Confirm password").fill(password);
      await invitee.page.getByRole("button", { name: "Create staff account" }).click();
      await enroll(invitee);
    }
  });

  await test.step("data that looks real is refused", async () => {
    const probe = await person(browser, "someone@gmail.com");
    await probe.page.goto("/register");
    const refused = await api(probe, "/api/register", { firstName: "A", lastName: "B", email: probe.email, password });
    expect(refused.status).toBe(422);
    expect(refused.body.error).toContain("synthetic data only");
    await probe.page.context().close();
  });

  await test.step("two customers register, one by referral, and activate from their email", async () => {
    await owner.page.goto("/referral-admin");
    await owner.page.getByLabel("Campaign name").fill("Synthetic welcome");
    await owner.page.locator('input[name="rewardValue"]').fill("25.00");
    await owner.page.locator('select[name="qualifyingEvent"]').selectOption("invoice_paid");
    await owner.page.locator('textarea[name="terms"]').fill("Synthetic staging terms.");
    await owner.page.getByRole("checkbox", { name: "Enable this local campaign" }).check();
    await owner.page.getByRole("button", { name: "Create campaign" }).click();
    await expect(owner.page.getByText("Referral campaign created.")).toBeVisible();

    await register(casey, "Casey");
    const verification = await emailLink(casey.email, "Verify your email");
    await casey.page.goto(verification);
    // Single use.
    expect((await casey.page.request.get(verification)).status()).toBe(400);
    await signIn(casey);
    await expect(casey.page).toHaveURL(/\/dashboard$/);
    await enrollCustomer(casey);

    await casey.page.goto("/referrals");
    const code = await casey.page.getByTestId("referral-code").innerText();
    await register(robin, "Robin", `/register?ref=${code}`);
    await robin.page.goto(await emailLink(robin.email, "Verify your email"));
    await signIn(robin);
    await expect(robin.page).toHaveURL(/\/dashboard$/);
    await enrollCustomer(robin);
  });

  await test.step("both complete profile, filing information and synthetic uploads", async () => {
    filing = await prepareFiling(casey, "Casey");
    robinFiling = await prepareFiling(robin, "Robin");
    expect((await workflow(casey, "filing.confirm-information", { filingId: filing, expectedRevision: 1, information: { firstName: "Casey", lastName: "Synthetic", phone: "212-867-5309" } })).status).toBe(422);
    const unmarked = await upload(casey, filing, "W-2", pdf("real looking", false));
    expect(unmarked.status).toBe(422);
    expect(unmarked.body.error).toContain(marker);
    await uploadInDocumentCentre(casey, "W-2", "synthetic-w2.pdf", pdf(`casey w2 ${run}`));
    await uploadInDocumentCentre(robin, "W-2", "synthetic-w2.pdf", pdf(`robin w2 ${run}`));
    for (const who of [casey, robin]) {
      await who.page.goto("/questionnaire");
      await who.page.getByRole("button", { name: "Submit for professional review" }).click();
      await expect(who.page.getByText("Filing submitted for staff review.")).toBeVisible();
    }
  });

  await test.step("the administrator assigns a preparer and an independent reviewer", async () => {
    await assign(owner, filing, preparer, reviewer);
    await assign(owner, robinFiling, preparer, reviewer);
  });

  await test.step("the preparer asks for another document and the customer answers", async () => {
    await signIn(preparer, "totp");
    await expect(preparer.page).toHaveURL(/\/workspace$/);
    await openFiling(preparer, filing);
    await setStatus(preparer, filing, "In Preparation");
    await openTab(preparer.page, "Requests");
    const request = preparer.page.locator("section").filter({ has: preparer.page.getByRole("heading", { name: "Request additional document", exact: true }) }).locator("form");
    await request.locator("select").selectOption("1099");
    await request.getByLabel("Instructions").fill("Upload a synthetic 1099.");
    await request.getByRole("button", { name: "Save document request" }).click();
    await expect(preparer.page.getByText("Additional document request saved.")).toBeVisible();
    await setStatus(preparer, filing, "Awaiting Customer Documents", "Waiting for a synthetic 1099.");
    const requested = await message((await (async () => {
      await expect.poll(async () => (await inbox(casey.email, "Document requested")).length, { timeout: 60_000 }).toBe(1);
      return (await inbox(casey.email, "Document requested"))[0].ID;
    })()));
    // The email carries a title and a link, not the instructions or filing details.
    expect(requested.Text + requested.HTML).not.toContain("1099");
    await casey.page.goto(/: (http\S+)/.exec(requested.Text)![1]);
    await expect(casey.page.getByText("Upload a synthetic 1099.")).toBeVisible();
    await casey.page.locator('select[name="category"]').selectOption("1099");
    await casey.page.getByRole("combobox", { name: /Requested document/ }).selectOption({ index: 1 });
    await casey.page.locator('input[name="file"]').setInputFiles(file("synthetic-1099.pdf", pdf(`casey 1099 ${run}`)));
    await casey.page.getByRole("button", { name: "Upload and scan" }).click();
    await expect.poll(() => count(`SELECT count(*) FROM documents WHERE application_id='${filing}'`)).toBe(2);
  });

  await test.step("messages, preparation, independent review and the customer's own review", async () => {
    await openFiling(preparer, filing);
    await setStatus(preparer, filing, "In Preparation");
    await openTab(preparer.page, "Documents");
    for (const id of sql(`SELECT id FROM documents WHERE application_id='${filing}' AND status='pending_review'`).split("\n")) {
      await documentItem(preparer.page, id).getByRole("button", { name: "Approve" }).click();
      await expect(documentItem(preparer.page, id).getByRole("button", { name: "Approve" })).toHaveCount(0);
    }
    await openTab(preparer.page, "Messages");
    await conversation(preparer.page).getByRole("textbox", { name: "Message" }).fill("Synthetic note from your preparer.");
    await conversation(preparer.page).getByRole("button", { name: "Send message" }).click();
    await expect.poll(async () => (await inbox(casey.email, "New secure message")).length, { timeout: 60_000 }).toBe(1);

    await openTab(preparer.page, "Return");
    const form = preparer.page.locator("section").filter({ has: preparer.page.getByRole("heading", { name: "Upload prepared customer copy", exact: true }) }).locator("form");
    await form.locator('input[name="file"]').setInputFiles(file("synthetic-return.pdf", pdf(`return ${run}`)));
    await form.getByRole("button", { name: "Upload prepared return" }).click();
    await expect(preparer.page.getByText("Prepared return scanned and queued")).toBeVisible();
    const returned = latestDocument(filing);
    await setStatus(preparer, filing, "Ready for Quality Review");

    await signIn(reviewer, "totp");
    await expect(reviewer.page).toHaveURL(/\/workspace$/);
    await openFiling(reviewer, filing);
    await setStatus(reviewer, filing, "In Quality Review");
    await openTab(reviewer.page, "Return");
    await reviewer.page.getByRole("checkbox", { name: /^I verified/ }).check();
    await documentItem(reviewer.page, returned).getByRole("button", { name: "Approve" }).click();
    await expect.poll(() => state(filing)).toBe("Ready for Customer Review");

    await casey.page.goto(await emailLink(casey.email, "Filing status updated"));
    await casey.page.goto("/filing-review");
    await casey.page.getByRole("button", { name: "Acknowledge receipt of review copy" }).click();
    await expect(casey.page.getByText("Version 1 · Review receipt recorded")).toBeVisible();
    await casey.page.screenshot({ path: shot("return-review"), fullPage: true });
  });

  const invoiceRequest = randomUUID();
  let invoiceId = "";
  await test.step("invoices, a test payment, referral credit and support", async () => {
    const invoice = async (who: Person, description: string, amountCents: number, requestId = randomUUID() as string) => {
      expect((await workflow(owner, "invoice.create", { requestId, customerId: userId(who.email), description, amountCents })).status).toBeLessThan(300);
      return requestId;
    };
    const qualifying = await invoice(robin, "Referred service", 10000);
    expect((await workflow(owner, "invoice.payment", { requestId: randomUUID(), invoiceId: qualifying, amountCents: 10000 })).status).toBeLessThan(300);
    await owner.page.goto("/referral-admin");
    const referral = owner.page.getByRole("listitem", { name: "Referral of Robin Synthetic" }).first();
    await referral.getByRole("button", { name: "Qualify" }).click();
    await referral.getByRole("button", { name: "Approve local credit" }).click();
    await expect(referral).toContainText("approved");
    await expect.poll(async () => (await inbox(casey.email, "Referral credit approved")).length, { timeout: 60_000 }).toBe(1);

    await invoice(casey, "Preparation service", 20000, invoiceRequest);
    invoiceId = sql(`SELECT id FROM invoices WHERE customer_id='${userId(casey.email)}'`);
    await casey.page.goto("/payments");
    const own = casey.page.getByRole("listitem", { name: "Invoice Preparation service" });
    await own.getByRole("button", { name: "Apply referral credit" }).click();
    await expect(own).toContainText("Balance $175.00");
    await expect.poll(async () => (await inbox(casey.email, "New invoice")).length, { timeout: 60_000 }).toBe(1);
    // No amount travels by email.
    expect((await message((await inbox(casey.email, "New invoice"))[0].ID)).Text.replace(/http\S+/g, "")).not.toMatch(/\$|200|175/);

    await casey.page.goto("/help");
    await casey.page.getByLabel("Subject").fill(`Synthetic question ${run}`);
    await casey.page.getByLabel("How can we help?").fill("Where is my synthetic receipt?");
    await casey.page.getByRole("button", { name: "Save support case" }).click();
    await expect(casey.page.getByText("Support case saved.")).toBeVisible();
    await owner.page.goto("/support");
    await owner.page.getByRole("button", { name: new RegExp(`Synthetic question ${run}`) }).first().click();
    await owner.page.getByLabel("Reply", { exact: true }).fill("It is under Payments.");
    await owner.page.getByRole("button", { name: "Save reply" }).click();
    await expect.poll(async () => (await inbox(casey.email, "Support replied")).length, { timeout: 60_000 }).toBe(1);
  });

  await test.step("password recovery sends a single-use link", async () => {
    await robin.page.context().clearCookies();
    await robin.page.goto("/forgot-password");
    await robin.page.getByLabel(/email/i).fill(robin.email);
    await robin.page.getByRole("button", { name: /recovery|reset|send/i }).click();
    const link = await emailLink(robin.email, "Reset your password");
    const token = new URL(link).searchParams.get("token")!;
    const reset = () => api(robin, "/api/password-reset", { action: "complete", token, password });
    await robin.page.goto(link);
    expect((await reset()).status).toBe(200);
    expect((await reset()).status).toBe(400);
  });

  await test.step("operations screen shows alerts, delivery history and backups", async () => {
    // The reload is not immediate.
    compose(["exec", "-T", "scanner", "clamdscan", "--reload"]);
    await expect.poll(async () => (await (await fetch(`${base}/api/health?readiness=1`)).json()).checks.scannerSignaturesFresh, { timeout: 120_000 }).toBe(true);
    await waitForAlert("scanner-signatures-outdated", false);
    compose(["exec", "-T", "scheduler", "node", "scripts/reconcile-documents.mjs"]);
    expect((await (await fetch(`${base}/api/health?readiness=1`)).json()).status).toBe("ready");
    await owner.page.goto("/operations");
    await expect(owner.page.getByRole("list", { name: "Delivery history" })).toBeVisible();
    await expect(owner.page.getByRole("list", { name: "Backup history" }).getByRole("listitem").first()).toContainText("Succeeded");
    await expectAccessible(owner.page, "staging operations");
    await owner.page.screenshot({ path: shot("operations"), fullPage: true });
  });

  const totals = () => ({
    users: count("SELECT count(*) FROM users"),
    documents: count("SELECT count(*) FROM documents"),
    invoiceEntries: count("SELECT count(*) FROM invoice_entries"),
    balance: count("SELECT COALESCE(sum(amount_cents),0) FROM invoice_entries"),
    referralCredit: count("SELECT COALESCE(sum(amount_cents),0) FROM referral_ledger"),
    // The monitor's own notices may arrive at any time, so they are not part of the comparison.
    outbox: count("SELECT count(*) FROM email_outbox WHERE template<>'notification.security'"),
  });
  /** Every captured message has its own Message-ID, so a repeat would show as a duplicate. */
  const noDuplicates = async () => {
    const all = (await (await mailFetch(`${mailApi}/messages?limit=1000`)).json()) as { messages: Array<{ MessageID: string }>; total: number };
    expect(all.messages.length).toBe(all.total);
    expect(new Set(all.messages.map((item) => item.MessageID)).size).toBe(all.total);
  };

  await test.step("the whole environment restarts with database, documents and outbox intact", async () => {
    // Leave a message queued across the restart.
    compose(["stop", "worker"]);
    expect((await workflow(owner, "invoice.create", { requestId: randomUUID(), customerId: userId(robin.email), description: "Queued across restart", amountCents: 500 })).status).toBeLessThan(300);
    const before = totals();
    const delivered = (await inbox(robin.email, "New invoice")).length;
    const documentId = latestDocument(filing);
    const digest = sql(`SELECT sha256 FROM documents WHERE id='${documentId}'`);
    for (const context of browser.contexts()) for (const page of context.pages()) await page.goto("about:blank");

    compose(["down"]);
    up();

    expect(totals()).toEqual(before);
    await expect.poll(async () => (await inbox(robin.email, "New invoice")).length, { timeout: 60_000 }).toBe(delivered + 1);
    await noDuplicates();
    await casey.page.goto("/dashboard");
    await expect(casey.page).toHaveURL(/\/dashboard$/);
    const response = await casey.page.request.get(`/api/documents/${documentId}`);
    expect(response.status()).toBe(200);
    expect((await import("node:crypto")).createHash("sha256").update(await response.body()).digest("hex")).toBe(digest);

    // A retried payment request is recorded once, before and after a restart.
    const requestId = randomUUID();
    await owner.page.goto("/admin");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect((await workflow(owner, "invoice.payment", { requestId, invoiceId, amountCents: 1000 })).status).toBeLessThan(300);
    }
    compose(["restart", "app"]);
    up();
    expect((await workflow(owner, "invoice.payment", { requestId, invoiceId, amountCents: 1000 })).status).toBeLessThan(300);
    expect(count(`SELECT count(*) FROM invoice_entries WHERE invoice_id='${invoiceId}' AND amount_cents=-1000`)).toBe(1);
  });

  const trigger = async (who: Person, description: string) => expect((await workflow(owner, "invoice.create",
    { requestId: randomUUID(), customerId: userId(who.email), description, amountCents: 100 })).status).toBeLessThan(300);
  const newest = (email: string) => sql(`SELECT id||'|'||status||'|'||attempts FROM email_outbox WHERE recipient='${email}' ORDER BY created_at DESC LIMIT 1`).split("|");

  await test.step("mail outage: retries, an alert, then one delivery", async () => {
    const already = (await inbox(casey.email, "New invoice")).length;
    compose(["stop", "mail"]);
    await trigger(casey, "Sent during an outage");
    await expect.poll(() => Number(newest(casey.email)[2]), { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
    expect(newest(casey.email)[1]).not.toBe("sent");
    await waitForAlert("email-delivery-failing", true);
    up();
    await expect.poll(() => newest(casey.email)[1], { timeout: 120_000 }).toBe("sent");
    expect((await inbox(casey.email, "New invoice")).length).toBe(already + 1);
    await waitForAlert("email-delivery-failing", false);
  });

  await test.step("worker dies after sending: the message is confirmed, not sent again", async () => {
    const already = (await inbox(casey.email, "New invoice")).length;
    compose(["exec", "-T", "worker", "sh", "-c", "touch /var/ptf/faults/crash-after-send"]);
    await trigger(casey, "Sent as the worker died");
    await expect.poll(() => newest(casey.email)[1], { timeout: 120_000 }).toBe("sent");
    const [id, , attempts] = newest(casey.email);
    expect(Number(attempts)).toBe(2);
    expect(sql(`SELECT outcome FROM email_attempts WHERE outbox_id='${id}'`)).toBe("confirmed");
    expect((await inbox(casey.email, "New invoice")).length).toBe(already + 1);
    expect(compose(["logs", "worker"])).toContain('"fault":"crash-after-send"');
  });

  await test.step("a hung worker and a killed scheduler are restarted by their supervisors", async () => {
    const restarts = (service: string, event: string) => compose(["logs", service]).split(`"event":"${event}"`).length - 1;
    const lost = restarts("worker", "heartbeat-lost");
    signalChild("worker", "scripts/worker.mjs run", "STOP");
    await expect.poll(() => restarts("worker", "heartbeat-lost"), { timeout: 150_000 }).toBe(lost + 1);
    await trigger(casey, "After the hang");
    await expect.poll(() => newest(casey.email)[1], { timeout: 60_000 }).toBe("sent");

    const started = restarts("scheduler", "started");
    signalChild("scheduler", "scripts/backup-scheduler.mjs run", "KILL");
    await expect.poll(() => restarts("scheduler", "started"), { timeout: 60_000 }).toBe(started + 1);
  });

  await test.step("the independent monitor notices a stopped scheduler and worker", async () => {
    compose(["stop", "scheduler", "worker"]);
    await waitForAlert("scheduler-stopped", true);
    await waitForAlert("worker-stopped", true);
    up();
    await waitForAlert("scheduler-stopped", false);
    await waitForAlert("worker-stopped", false);
  });

  await test.step("scanner outage: uploads refused, alert raised, then recovery", async () => {
    const before = count("SELECT count(*) FROM documents");
    compose(["stop", "scanner"]);
    expect((await upload(casey, filing, "Other supporting document", pdf(`outage ${run}`))).status).toBeGreaterThanOrEqual(400);
    expect(count("SELECT count(*) FROM documents")).toBe(before);
    await waitForAlert("scanner-unavailable", true);
    up();
    await waitForAlert("scanner-unavailable", false);
    compose(["exec", "-T", "scanner", "clamdscan", "--reload"]);
  });

  const force = () => {
    try {
      return compose(["exec", "-T", "scheduler", "node", "scripts/backup-scheduler.mjs", "once", "--force", "--config", "/app/infra/staging/schedule.json"]);
    } catch (error) {
      // A refused backup is reported through the exit code.
      return String((error as { stdout?: string }).stdout ?? "");
    }
  };

  await test.step("low disk capacity: the backup is refused, warned about, then succeeds", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-staging-"));
    const tight = path.join(directory, "schedule.json");
    fs.writeFileSync(tight, JSON.stringify({ ...JSON.parse(fs.readFileSync("infra/staging/schedule.json", "utf8")), maxBackupBytes: 1024 }));
    fs.chmodSync(tight, 0o644);
    compose(["up", "-d", "--wait", "scheduler", "monitor"], { PTF_SCHEDULE: tight });
    const stored = () => compose(["exec", "-T", "scheduler", "sh", "-c", "ls /var/ptf/backups | wc -l"]).trim();
    const before = stored();
    expect(force()).toContain("the backup storage limit is reached");
    expect(stored()).toBe(before);
    await waitForAlert("backup-storage-low", true);
    await waitForAlert("backup-failed", true);
    compose(["up", "-d", "--wait", "scheduler", "monitor"]);
    expect(force()).toContain('"outcome":"succeeded"');
    await waitForAlert("backup-storage-low", false);
    await waitForAlert("backup-failed", false);
    fs.rmSync(directory, { recursive: true, force: true });

    const report = JSON.parse(compose(["exec", "-T", "scheduler", "node", "scripts/cleanup-report.mjs",
      "--config", "/app/infra/staging/schedule.json", "--policy", "/app/infra/retention/policy.example.json"]));
    expect(report).toMatchObject({ mode: "dry-run", deleted: 0, approved: false });
    expect(stored()).toBe(String(Number(before) + 1));
  });

  await test.step("the newest backup restores into a separate database and buckets", async () => {
    const recovery = (args: string[]) => compose(["--profile", "recovery", "run", "--rm", "-T", "--no-deps", "recovery", ...args]);
    const latest = compose(["exec", "-T", "scheduler", "sh", "-c", "ls -d /var/ptf/backups/backup-* | grep -v partial | sort | tail -1"]).trim();
    recovery(["node", "scripts/backup.mjs", "keys", "--out", "/var/ptf/keys/recovery.key"]);
    recovery(["node", "scripts/backup.mjs", "key-bundle", "--out", "/var/ptf/keys/bundle.sealed", "--recovery-key-file", "/var/ptf/keys/recovery.key"]);
    const output = recovery(["node", "scripts/restore.mjs", "--backup", latest, "--keyring", "/var/ptf/keys/keyring.json",
      "--key-bundle", "/var/ptf/keys/bundle.sealed", "--recovery-key-file", "/var/ptf/keys/recovery.key",
      "--data-dir", "/var/ptf/data/restored", "--record-database", "protaxfiler"]);
    const report = JSON.parse(output.slice(output.indexOf("{")));
    expect(report).toMatchObject({ result: "restored", reconciliation: { differences: 0 } });
    test.info().annotations.push({ type: "restore", description: JSON.stringify({ rows: report.reconciliation.rows, documents: report.documentsVerified, seconds: report.seconds.total }) });
  });

  await test.step("no secret appears in logs, health or the browser bundle", async () => {
    await noDuplicates();
    const secrets = ["app.env", "worker.env", "operations.env", "init.env", "storage.env", "postgres.env", "recovery.env"]
      .flatMap((name) => Object.entries(secretsFile(name)).filter(([key]) => /PASSWORD|SECRET|KEY|KEK/.test(key)).map(([, value]) => value));
    const logs = compose(["logs", "--no-color"]);
    const health = await (await fetch(`${base}/api/health?readiness=1`)).text();
    const bundle = compose(["exec", "-T", "app", "sh", "-c", "cat $(find .next/static -type f -name '*.js')"]);
    for (const value of secrets) {
      expect(logs.includes(value), "a secret in the logs").toBe(false);
      expect(health.includes(value), "a secret in health output").toBe(false);
      expect(bundle.includes(value), "a secret in the client bundle").toBe(false);
    }
  });
});
