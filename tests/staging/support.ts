// Drives a staging installation through its screens and reads mail from the capture service.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { api, assign, confirmInformation, enroll, invite, openTab, password, person, signIn, totp, workflow, type Person } from "../e2e/postgres-helpers";

/** The installation under test. The rehearsal points this at its own, one after another. */
export const stack = {
  base: `http://localhost:${process.env.PTF_PORT ?? "3200"}`,
  mailApi: `http://127.0.0.1:${process.env.PTF_MAIL_PORT ?? "8225"}/api/v1`,
  secrets: process.env.PTF_SECRETS ?? "infra/staging/secrets",
  files: ["infra/staging/compose.yml"],
  // Another project name leaves an existing staging installation's data alone.
  project: process.env.PTF_PROJECT ?? "protaxfiler-staging",
  database: "protaxfiler",
  env: {} as Record<string, string>,
};
export const run = `${Date.now()}`.slice(-7);
export const address = (name: string) => `${name}@synthetic.protaxfiler.test`;
export const shot = (name: string) => `docs/review/screenshots/staging-${name}.png`;

/** Secrets are read from the generated files and never printed. */
export const secretsFile = (name: string) => Object.fromEntries(fs.readFileSync(`${stack.secrets}/${name}`, "utf8").split("\n").filter(Boolean)
  .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));

export function compose(args: string[], env: Record<string, string> = {}): string {
  return execFileSync("docker", ["compose", "-p", stack.project, ...stack.files.flatMap((name) => ["-f", name]), ...args], { encoding: "utf8", env: { ...process.env, ...stack.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
}
export const sql = (query: string) => compose(["exec", "-T", "postgres", "psql", "-U", "postgres", "-d", stack.database, "-Atc", query]).trim();
export const count = (query: string) => Number(sql(query));
export const up = () => compose(["up", "-d", "--wait"]);

/** Kills the supervised child inside a service, leaving its supervisor to notice. */
export function signalChild(service: string, script: string, signal: "CONT" | "KILL" | "STOP") {
  compose(["exec", "-T", service, "sh", "-c",
    `for p in /proc/[0-9]*; do c=$(tr '\\0' ' ' < $p/cmdline 2>/dev/null); case "$c" in *supervise*) ;; *"${script}"*) kill -${signal} \${p#/proc/}; exit 0;; esac; done; exit 1`]);
}

type Mail = { ID: string; Subject: string };
/** A connection kept from before a restart is reset by the new container; ask again. */
export async function mailFetch(url: string): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch(url);
    } catch (error) {
      if (attempt === 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
export async function inbox(to: string, subject = ""): Promise<Mail[]> {
  const response = await mailFetch(`${stack.mailApi}/search?query=${encodeURIComponent(`to:"${to}"`)}&limit=200`);
  return ((await response.json()).messages as Mail[]).filter((message) => message.Subject.includes(subject));
}
export async function message(id: string) {
  return (await (await mailFetch(`${stack.mailApi}/message/${id}`)).json()) as { Text: string; HTML: string; Subject: string };
}
export async function emailLink(to: string, subject: string): Promise<string> {
  await expect.poll(async () => (await inbox(to, subject)).length, { timeout: 60_000, message: `${subject} email` }).toBeGreaterThan(0);
  const body = await message((await inbox(to, subject))[0].ID);
  return /: (http\S+)/.exec(body.Text)![1];
}

export const marker = "PROTAXFILER-SYNTHETIC";
export const pdf = (label: string, synthetic = true) => Buffer.from(
  `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Note (${synthetic ? marker : "unmarked"} ${label}) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`);
export const file = (name: string, buffer: Buffer) => ({ name, mimeType: "application/pdf", buffer });

export async function upload(who: Person, applicationId: string, category: string, bytes: Buffer) {
  return who.page.evaluate(async (input) => {
    const form = new FormData();
    form.set("applicationId", input.applicationId);
    form.set("category", input.category);
    form.set("file", new File([Uint8Array.from(atob(input.base64), (c) => c.charCodeAt(0))], "synthetic.pdf", { type: "application/pdf" }));
    const response = await fetch("/api/documents", { method: "POST", body: form });
    return { status: response.status, body: await response.json() as { documentId?: string; error?: string } };
  }, { applicationId, category, base64: bytes.toString("base64") });
}

export const documentItem = (page: Page, id: string) => page.getByRole("listitem").filter({ has: page.locator(`a[href="/api/documents/${id}"]`) });
export const conversation = (page: Page) => page.getByRole("region", { name: "Secure messages" });
export const state = (id: string) => sql(`SELECT status FROM applications WHERE id='${id}'`);
export const userId = (email: string) => sql(`SELECT id FROM users WHERE email='${email}'`);
export const latestDocument = (filing: string) => sql(`SELECT id FROM documents WHERE application_id='${filing}' ORDER BY created_at DESC LIMIT 1`);

export async function openFiling(who: Person, filingId: string) {
  await who.page.goto("/workspace");
  await who.page.getByRole("combobox", { name: "Application", exact: true }).selectOption(filingId);
  await expect(who.page.getByText(filingId, { exact: true })).toBeVisible();
}

export async function setStatus(who: Person, filingId: string, status: string, reason = "") {
  if (reason) await who.page.getByLabel(/^Reason/).fill(reason);
  await who.page.getByRole("button", { name: status, exact: true }).click();
  await expect.poll(() => state(filingId)).toBe(status);
  await expect(who.page.getByRole("combobox", { name: "Application", exact: true }).locator("option:checked")).toContainText(status);
}

export async function register(who: Person, first: string, url = "/register") {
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

export async function enrollCustomer(who: Person) {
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
export async function prepareFiling(who: Person, first: string): Promise<string> {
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

export async function uploadInDocumentCentre(who: Person, category: string, name: string, bytes: Buffer) {
  await who.page.goto("/documents");
  await who.page.locator('select[name="category"]').selectOption(category);
  await who.page.locator('input[name="file"]').setInputFiles(file(name, bytes));
  const saved = who.page.waitForResponse((response) => response.url().endsWith("/api/documents") && response.request().method() === "POST");
  await who.page.getByRole("button", { name: "Upload and scan" }).click();
  expect((await saved).status()).toBe(201);
}

export const alertsOpen = () => sql("SELECT string_agg(alert_key,',' ORDER BY alert_key) FROM operational_alerts WHERE resolved_at IS NULL");
export const waitForAlert = (key: string, present: boolean) => expect.poll(() => alertsOpen().split(",").includes(key), { timeout: 120_000, message: `${key} ${present ? "raised" : "cleared"}` }).toBe(present);


/** Two customers, a preparer and a reviewer, from first sign-in to a reviewed return, all on screen. */
export async function journey(browser: Browser, options: { legacyRelease?: boolean } = {}) {
  const bootstrap = secretsFile("init.env");
  const owner = await person(browser, bootstrap.BOOTSTRAP_ADMIN_EMAIL);
  owner.password = bootstrap.BOOTSTRAP_ADMIN_PASSWORD;
  const preparer = await person(browser, address("preparer"));
  const reviewer = await person(browser, address("reviewer"));
  const casey = await person(browser, address("casey"));
  const robin = await person(browser, address("robin"));
  let filing = "";
  let robinFiling = "";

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

  await test.step("a non-allowlisted email is refused before account creation", async () => {
    const probe = await person(browser, "someone@gmail.com");
    await probe.page.goto("/register");
    const refused = await api(probe, "/api/register", { firstName: "A", lastName: "B", email: probe.email, password });
    if (options.legacyRelease) {
      expect([403, 422]).toContain(refused.status);
    } else {
      expect(refused.status).toBe(403);
      expect(refused.body.error).toBe("This staging account is not authorized.");
    }
    expect(userId(probe.email)).toBe("");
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
    if (count("SELECT max(version) FROM schema_migrations") >= 22) await unlockFinancialActions(owner);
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

  return { owner, preparer, reviewer, casey, robin, filing, robinFiling, invoiceId };
}

export async function unlockFinancialActions(owner: Person) {
  await owner.page.goto("/billing");
  await owner.page.getByLabel("Administrator authenticator code").fill(await totp(owner));
  await owner.page.getByRole("button", { name: "Verify financial action" }).click();
  await expect(owner.page.getByText("Financial actions unlocked for this session for five minutes.")).toBeVisible();
}
