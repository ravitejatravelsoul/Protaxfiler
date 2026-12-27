// The complete customer → preparer → reviewer workflow against PostgreSQL, with real files
// in the running object-storage service, scanned by the ClamAV daemon.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  accept, address, api, assign, confirmInformation, connectDatabase, database, enroll, invite, openTab, password, person,
  screenshot, signIn, totp, workflow, type Person,
} from "./postgres-helpers";
import { testStorageEnvironment } from "../../lib/object-store.mjs";
import { deleteObject, objectUrl, overwriteObject, readObject, storedObjects } from "../support/object-inspect.mjs";
import { startApplication, stopApplication, testDataDirectory, type ApplicationServer } from "./postgres-server";

let server: ApplicationServer;

test.beforeAll(async () => {
  server = await startApplication();
  await connectDatabase();
});

test.afterAll(async () => {
  await database?.end();
  if (server) await stopApplication(server);
});

/**
 * Every open page is parked first: the development client reloads pages when a server
 * comes back, which would interrupt requests made from them. Sessions are cookies and survive.
 */
async function restart(browser: Browser, overrides: Record<string, string> = {}) {
  const pages = browser.contexts().flatMap((context) => context.pages());
  await Promise.all(pages.map((page) => page.goto("about:blank")));
  await stopApplication(server);
  server = await startApplication(overrides);
  for (const page of pages) await page.goto("/security");
}

const pdf = (label: string) => Buffer.from(
  `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Synthetic (${label}) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X8a4AAAAAElFTkSuQmCC", "base64");
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0synthetic"), Buffer.from([0xff, 0xd9])]);
const file = (name: string, buffer: Buffer, mimeType = "application/pdf") => ({ name, mimeType, buffer });

type DocumentRow = { id: string; category: string; safe_name: string; status: string; sha256: string; object_name: string };
const documents = async (filingId: string) => (await database.query<DocumentRow>(
  "SELECT id,category,safe_name,status,sha256,object_name FROM documents WHERE application_id=$1 ORDER BY created_at", [filingId])).rows;
const filingState = async (filingId: string) =>
  (await database.query<{ status: string }>("SELECT status FROM applications WHERE id=$1", [filingId])).rows[0].status;
const installation = async () => (await database.query<{ id: string }>("SELECT id FROM storage_installation")).rows[0].id;
/** Lists what the storage service itself holds for this database. */
const storedFiles = async (area: "documents" | "quarantine") => storedObjects(await installation(), area);
// The antivirus test string inside a PDF stream, assembled at run time so no source file contains it.
const eicarPdf = () => {
  const test = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD-ANTIVIRUS-TEST-FILE", "!$H+H*"].join("");
  return Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${test.length} >>\nstream\n${test}\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`);
};

/** Posts the same multipart request the browser UI sends, for cases the UI does not offer. */
async function upload(who: Person, fields: Record<string, string>, bytes: Buffer, type = "application/pdf") {
  return who.page.evaluate(async (input) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(input.fields)) form.set(key, value);
    const binary = Uint8Array.from(atob(input.base64), (character) => character.charCodeAt(0));
    form.set("file", new File([binary], "synthetic", { type: input.type }));
    const response = await fetch("/api/documents", { method: "POST", body: form });
    return { status: response.status, body: await response.json() as { documentId?: string; error?: string } };
  }, { fields, base64: bytes.toString("base64"), type });
}

async function download(who: Person, id: string) {
  const response = await who.page.request.get(`/api/documents/${id}`);
  return { status: response.status(), sha256: createHash("sha256").update(await response.body()).digest("hex"), headers: response.headers() };
}

async function register(who: Person) {
  await who.page.goto("/register");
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

async function openFiling(who: Person, filingId: string) {
  await who.page.goto("/workspace");
  await who.page.getByRole("combobox", { name: "Application", exact: true }).selectOption(filingId);
  await expect(who.page.getByText(filingId, { exact: true })).toBeVisible();
}

const documentItem = (page: Page, id: string) => page.getByRole("listitem").filter({ has: page.locator(`a[href="/api/documents/${id}"]`) });
const formWith = (page: Page, heading: string) => page.locator("section").filter({ has: page.getByRole("heading", { name: heading, exact: true }) }).locator("form");
const conversation = (page: Page) => page.getByRole("region", { name: "Secure messages" });

async function setStatus(who: Person, filingId: string, status: string, reason = "") {
  if (reason) await who.page.getByLabel(/^Reason/).fill(reason);
  await who.page.getByRole("button", { name: status, exact: true }).click();
  await expect.poll(() => filingState(filingId)).toBe(status);
  // Wait for the workspace to finish refreshing before the next action or screenshot.
  await expect(who.page.getByRole("combobox", { name: "Application", exact: true }).locator("option:checked")).toContainText(status);
}

async function reviewDocument(who: Person, id: string, decision: "Approve" | "Reject", note = "") {
  if (note) await who.page.getByRole("textbox", { name: "Review note (required to reject)" }).fill(note);
  await documentItem(who.page, id).getByRole("button", { name: decision }).click();
  await expect(who.page.getByText(`Document ${decision === "Approve" ? "approved" : "rejected"}.`)).toBeVisible();
  await expect(documentItem(who.page, id).getByRole("button", { name: decision })).toHaveCount(0);
}

async function uploadInDocumentCentre(page: Page, category: string, upload: ReturnType<typeof file>, button = "Upload and scan") {
  await page.locator('select[name="category"]').selectOption(category);
  await page.locator('input[name="file"]').setInputFiles(upload);
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/documents") && response.request().method() === "POST");
  await page.getByRole("button", { name: button }).click();
  expect((await saved).status()).toBe(201);
  await expect(page.getByRole("button", { name: "Upload and scan" })).toBeEnabled();
}

async function uploadReturn(who: Person, filingId: string, label: string): Promise<string> {
  await openTab(who.page, "Return");
  const before = (await documents(filingId)).length;
  const form = formWith(who.page, "Upload prepared customer copy");
  await form.locator('input[name="file"]').setInputFiles(file(`synthetic-return-${label}.pdf`, pdf(`return ${label} ${filingId}`)));
  await form.getByRole("button", { name: "Upload prepared return" }).click();
  await expect(who.page.getByText("Prepared return scanned and queued")).toBeVisible();
  await expect.poll(async () => (await documents(filingId)).length).toBe(before + 1);
  return (await documents(filingId)).at(-1)!.id;
}

async function approveReturn(reviewer: Person, filingId: string, id: string) {
  await openFiling(reviewer, filingId);
  await setStatus(reviewer, filingId, "In Quality Review");
  await openTab(reviewer.page, "Return");
  await reviewer.page.getByRole("checkbox", { name: /^I verified/ }).check();
  await documentItem(reviewer.page, id).getByRole("button", { name: "Approve" }).click();
  await expect.poll(() => filingState(filingId)).toBe("Ready for Customer Review");
}

test("PostgreSQL customer, preparer and reviewer complete a tax-year application", async ({ browser }) => {
  test.setTimeout(900_000);
  const superAdmin = await person(browser, address("wf-super"));
  const admin = await person(browser, address("wf-admin"));
  const preparer = await person(browser, address("wf-preparer"));
  const otherPreparer = await person(browser, address("wf-preparer2"));
  const reviewer = await person(browser, address("wf-reviewer"));
  const customer = await person(browser, address("wf-customer"));
  const otherCustomer = await person(browser, address("wf-customer2"));
  const anonymous = await person(browser, address("wf-anonymous"));
  let filingId = "";

  await test.step("independent staff accounts are created and enroll MFA", async () => {
    const output = execFileSync(process.execPath, ["scripts/provision-local-staff.mjs", "--email", superAdmin.email, "--role", "super_administrator", "--test"],
      { encoding: "utf8", env: { ...process.env, ENABLE_LOCAL_WORKFLOWS: "true" } });
    superAdmin.password = /password: (\S+)/.exec(output)![1];
    await signIn(superAdmin);
    await enroll(superAdmin);
    for (const [invitee, role] of [[admin, "administrator"], [preparer, "tax_preparer"], [otherPreparer, "tax_preparer"], [reviewer, "tax_reviewer"]] as const) {
      await invite(superAdmin, invitee, role);
      await accept(invitee);
      await enroll(invitee);
    }
  });

  await test.step("1. customer registers, verifies the account and configures MFA", async () => {
    await register(customer);
    await customer.page.goto("/account-settings");
    await customer.page.getByRole("button", { name: "Set up authenticator MFA" }).click();
    customer.secret = (await customer.page.locator("code").innerText()).trim();
    await customer.page.getByLabel("Current authenticator code").fill(await totp(customer));
    await customer.page.getByRole("button", { name: "Confirm MFA setup" }).click();
    await expect(customer.page.getByRole("region", { name: "Recovery codes" })).toBeVisible();
    await signIn(customer);
    await expect(customer.page.getByLabel("Authenticator code", { exact: true })).toBeVisible();
    expect((await api(customer, "/api/workflows?resource=filings")).status).toBe(401);
    await signIn(customer, "totp");
    await expect(customer.page).toHaveURL(/\/dashboard$/);
  });

  await test.step("2-4. profile, tax-year application, household and questionnaire", async () => {
    const page = customer.page;
    await page.goto("/profile");
    await page.getByLabel("First name").fill("Casey");
    await page.getByLabel("Last name").fill("Synthetic");
    await page.getByLabel("Email address").fill(customer.email);
    await page.getByLabel("City").fill("Testville");
    await page.getByRole("button", { name: "Save local profile" }).click();
    await expect(page.getByText("Profile saved.")).toBeVisible();
    // Regression: a later edit of one field keeps the rest.
    const profile = async () => JSON.parse((await database.query<{ data_json: string }>(
      "SELECT p.data_json::text AS data_json FROM profiles p JOIN users u ON u.id=p.user_id WHERE u.email=$1", [customer.email])).rows[0].data_json);
    const first = await profile();
    await page.reload();
    await expect(page.getByLabel("City")).toHaveValue("Testville");
    await page.getByLabel("Occupation").fill("Synthetic engineer");
    await page.getByRole("button", { name: "Save local profile" }).click();
    await expect(page.getByText("Profile saved.")).toBeVisible();
    expect(await profile()).toEqual({ ...first, occupation: "Synthetic engineer" });

    await page.goto("/new-filing");
    await page.locator('select[name="taxYear"]').selectOption("2025");
    await page.locator('select[name="filingType"]').selectOption("Original return");
    await page.locator('select[name="filingScope"]').selectOption("Federal");
    await page.getByRole("button", { name: "Create local filing" }).click();
    await expect(page.getByText("Filing workspace created.")).toBeVisible();
    filingId = (await database.query<{ id: string }>(
      "SELECT a.id FROM applications a JOIN users u ON u.id=a.customer_id WHERE u.email=$1", [customer.email])).rows[0].id;

    await page.goto("/questionnaire");
    await page.getByLabel("Filing status").selectOption("Married filing jointly");
    // Each step saves what was entered before moving on.
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByLabel("W-2 wages").check();
    await page.getByLabel("Interest/dividends").check();
    await page.getByRole("button", { name: "Save and continue" }).click();
    const spouse = page.locator("section").filter({ has: page.getByRole("heading", { name: "Spouse information" }) });
    await spouse.getByLabel("First name").fill("Sam");
    await spouse.getByLabel("Last name").fill("Synthetic");
    await page.getByRole("button", { name: "Add dependent" }).click();
    const dependents = page.locator("section").filter({ has: page.getByRole("heading", { name: "Dependents", exact: true }) }).last();
    await dependents.getByLabel("First name").fill("Drew");
    await dependents.getByLabel("Last name").fill("Synthetic");
    await page.getByRole("button", { name: "Save and resume later" }).click();
    await expect(page.getByText("Questionnaire answers saved.")).toBeVisible();

    // Submission is refused until the listed income documents exist.
    expect((await workflow(customer, "filing.submit", { filingId })).status).toBe(409);
  });

  let firstW2 = "";
  await test.step("5. customer uploads multiple synthetic W-2 and 1099 documents", async () => {
    const page = customer.page;
    await page.goto("/documents");
    await expect(page.getByRole("button", { name: "Upload and scan" })).toBeVisible();
    await uploadInDocumentCentre(page, "W-2", file("w2-employer-a.pdf", pdf(`w2 a ${filingId}`)));
    await uploadInDocumentCentre(page, "W-2", file("w2-employer-b.pdf", pdf(`w2 b ${filingId}`)));
    await uploadInDocumentCentre(page, "1099", file("1099-int.png", png, "image/png"));
    await uploadInDocumentCentre(page, "Other supporting document", file("receipt.jpg", jpeg, "image/jpeg"));
    const saved = await documents(filingId);
    expect(saved.map((item) => item.category)).toEqual(["W-2", "W-2", "1099", "Other supporting document"]);
    expect(await storedFiles("documents")).toEqual(expect.arrayContaining(saved.map((item) => item.object_name)));
    expect(await storedFiles("quarantine")).toEqual([]);
    for (const item of saved) expect(createHash("sha256").update(await readObject(item.object_name)).digest("hex")).toBe(item.sha256);
    // The storage service itself refuses anyone without a credential.
    expect((await fetch(objectUrl(saved[0].object_name))).status).toBe(403);
    expect(fs.existsSync(path.join(testDataDirectory, "private-documents-postgres"))).toBe(false);
    firstW2 = saved[0].id;
    const fetched = await download(customer, firstW2);
    expect(fetched).toMatchObject({ status: 200, sha256: saved[0].sha256 });
    expect(fetched.headers["cache-control"]).toBe("private, no-store");
    expect(fetched.headers["content-disposition"]).toContain("attachment");
    expect((await customer.page.request.get(`/api/documents/${saved[2].id}?preview=1`)).headers()["content-disposition"]).toContain("inline");
    await page.screenshot({ path: screenshot("document-vault"), fullPage: true });
  });

  await test.step("invalid, oversized and unauthenticated document requests are refused", async () => {
    const before = await storedFiles("documents");
    const fields = { applicationId: filingId, category: "W-2" };
    expect((await upload(customer, fields, Buffer.from("not a PDF"))).status).toBe(415);
    expect((await upload(customer, fields, Buffer.from("MZ synthetic"), "application/x-msdownload")).status).toBe(415);
    expect((await upload(customer, fields, pdf("mismatch"), "image/png")).status).toBe(415);
    expect((await upload(customer, fields, Buffer.alloc(10 * 1024 * 1024 + 1, 0x20))).status).toBe(413);
    expect((await upload(customer, { applicationId: filingId, category: "Prepared return" }, pdf("forged"))).status).toBe(403);
    expect(await storedFiles("documents")).toEqual(before);

    // Real ClamAV detection through the application, not a fixture.
    const infected = await upload(customer, fields, eicarPdf());
    expect(infected.status).toBe(422);
    expect(await storedFiles("documents")).toEqual(before);
    expect(await storedFiles("quarantine")).toEqual([]);
    expect((await database.query("SELECT 1 FROM audit_logs WHERE action='document.upload_rejected_infected' AND target_id=$1", [filingId])).rowCount).toBe(1);
    await anonymous.page.goto("/login");
    expect((await download(anonymous, firstW2)).status).toBe(401);
    expect((await upload(anonymous, fields, pdf("anonymous"))).status).toBe(401);
  });

  await test.step("6. customer submits the application", async () => {
    await confirmInformation(customer);
    await customer.page.getByRole("button", { name: "Submit for professional review" }).click();
    await expect(customer.page.getByText("Filing submitted for staff review.")).toBeVisible();
    expect(await filingState(filingId)).toBe("Submitted");
    expect((await workflow(customer, "filing.status", { filingId, status: "In Preparation" })).status).toBe(403);
    expect((await workflow(customer, "questionnaire.save", { filingId, answers: {} })).status).toBe(409);
  });

  await test.step("7. administrator assigns a preparer and a reviewer", async () => {
    expect((await download(preparer, firstW2)).status).toBe(404);
    await signIn(admin, "totp");
    await expect(admin.page).toHaveURL(/\/admin$/);
    await assign(admin, filingId, preparer, reviewer);
  });

  await test.step("8. preparer reviews documents and requests a replacement", async () => {
    await openFiling(preparer, filingId);
    await openTab(preparer.page, "Questionnaire");
    await expect(preparer.page.getByText("Married filing jointly")).toBeVisible();
    await openTab(preparer.page, "Personal");
    await expect(preparer.page.getByText("Sam Synthetic")).toBeVisible();
    await setStatus(preparer, filingId, "In Preparation");
    await openTab(preparer.page, "Documents");
    await reviewDocument(preparer, firstW2, "Reject", "The synthetic W-2 is illegible.");
    await openTab(preparer.page, "Requests");
    const request = formWith(preparer.page, "Request additional document");
    await request.locator("select").selectOption("W-2");
    await request.getByLabel("Instructions").fill("Upload a clear copy of the employer A W-2.");
    await request.getByRole("button", { name: "Save document request" }).click();
    await expect(preparer.page.getByText("Additional document request saved.")).toBeVisible();
    await setStatus(preparer, filingId, "Awaiting Customer Documents", "Waiting for a clear W-2.");
    await preparer.page.screenshot({ path: screenshot("staff-document-review"), fullPage: true });
  });

  let replacementW2 = "";
  await test.step("9. customer receives the request and uploads a replacement", async () => {
    const page = customer.page;
    await page.goto("/documents");
    await expect(page.getByText("Upload a clear copy of the employer A W-2.")).toBeVisible();
    await expect(documentItem(page, firstW2)).toContainText("The synthetic W-2 is illegible.");
    await documentItem(page, firstW2).getByRole("button", { name: "Replace" }).click();
    await page.getByRole("combobox", { name: /Requested document/ }).selectOption({ index: 1 });
    await uploadInDocumentCentre(page, "W-2", file("w2-employer-a-clear.pdf", pdf(`w2 a clear ${filingId}`)), "Upload replacement");
    const latest = (await documents(filingId)).at(-1)!;
    expect(latest).toMatchObject({ safe_name: "W-2 v2", status: "pending_review" });
    replacementW2 = latest.id;
    // The replaced version cannot be replaced a second time.
    expect((await upload(customer, { applicationId: filingId, category: "W-2", replaceDocumentId: firstW2 }, pdf("again"))).status).toBe(409);
  });

  await test.step("10. preparer accepts the replacement and the other documents", async () => {
    await openFiling(preparer, filingId);
    await setStatus(preparer, filingId, "In Preparation");
    await openTab(preparer.page, "Documents");
    for (const item of (await documents(filingId)).filter((row) => row.status === "pending_review")) {
      await reviewDocument(preparer, item.id, "Approve");
    }
    const states = new Map((await documents(filingId)).map((item) => [item.id, item.status]));
    expect(states.get(replacementW2)).toBe("approved");
    expect(states.get(firstW2)).toBe("superseded");
    expect((await database.query("SELECT status FROM document_requests WHERE application_id=$1", [filingId])).rows).toEqual([{ status: "fulfilled" }]);
  });

  await test.step("11. customer and preparer exchange secure messages", async () => {
    await customer.page.goto("/messages");
    await conversation(customer.page).getByRole("textbox", { name: "Message" }).fill("Synthetic question about my W-2.");
    await conversation(customer.page).getByRole("button", { name: "Send message" }).click();
    await expect(conversation(customer.page).getByText("Secure message saved.")).toBeVisible();

    await preparer.page.goto("/workspace");
    await expect(preparer.page.getByRole("combobox", { name: "Application", exact: true })).toContainText("1 unread");
    // Showing a conversation marks it read, so check the marker without loading the page a second time.
    await preparer.page.getByRole("combobox", { name: "Application", exact: true }).selectOption(filingId);
    await openTab(preparer.page, "Messages");
    const staffView = conversation(preparer.page);
    await expect(staffView.getByRole("listitem").filter({ hasText: "Synthetic question about my W-2." })).toContainText("New");
    await staffView.getByRole("textbox", { name: "Message" }).fill("Synthetic reply: the new copy is readable.");
    await staffView.getByRole("button", { name: "Send message" }).click();
    await expect(staffView.getByText("Secure message saved.")).toBeVisible();
    await staffView.getByRole("textbox", { name: "Message" }).fill("Internal: double-check wage totals.");
    await staffView.getByRole("checkbox").check();
    await staffView.getByRole("button", { name: "Save internal note" }).click();
    await expect(staffView.getByText("Internal note saved.")).toBeVisible();
    await preparer.page.screenshot({ path: screenshot("secure-messaging-staff"), fullPage: true });

    await customer.page.goto("/dashboard");
    await expect(customer.page.getByRole("link", { name: "Secure messages · 1 unread" })).toBeVisible();
    await customer.page.goto("/messages");
    await expect(conversation(customer.page).getByRole("listitem").filter({ hasText: "the new copy is readable" })).toContainText("New");
    await expect(customer.page.getByText("double-check wage totals")).toHaveCount(0);
    const thread = await api(customer, `/api/workflows?resource=messages&applicationId=${filingId}`);
    expect(JSON.stringify(thread.body)).not.toContain("double-check");
    expect((await workflow(customer, "message.create", { filingId, message: "forged note", internal: true })).status).toBe(403);
    await customer.page.screenshot({ path: screenshot("secure-messaging-customer"), fullPage: true });
    await customer.page.goto("/dashboard");
    await expect(customer.page.getByRole("link", { name: "Secure messages", exact: true })).toBeVisible();
  });

  await test.step("unassigned and previously assigned staff lose every route to the filing", async () => {
    const checks = async (who: Person) => [
      (await download(who, replacementW2)).status,
      (await api(who, `/api/workflows?resource=documents&applicationId=${filingId}`)).status,
      (await api(who, `/api/workflows?resource=messages&applicationId=${filingId}`)).status,
      (await workflow(who, "message.create", { filingId, message: "unauthorized" })).status,
      (await workflow(who, "task.create", { filingId, title: "unauthorized" })).status,
      (await upload(who, { applicationId: filingId, category: "Prepared return" }, pdf("unauthorized"))).status,
    ];
    await signIn(otherPreparer, "totp");
    await expect(otherPreparer.page).toHaveURL(/\/workspace$/);
    expect(await checks(otherPreparer)).toEqual([404, 404, 404, 404, 404, 404]);
    await assign(admin, filingId, otherPreparer, reviewer);
    expect(await checks(preparer)).toEqual([404, 404, 404, 404, 404, 404]);
    expect((await download(otherPreparer, replacementW2)).status).toBe(200);
    await assign(admin, filingId, preparer, reviewer);
    expect((await download(preparer, replacementW2)).status).toBe(200);
  });

  await test.step("12. preparer completes preparation tasks", async () => {
    await openFiling(preparer, filingId);
    await openTab(preparer.page, "Tasks");
    const form = formWith(preparer.page, "Preparation task");
    for (const title of ["Reconcile synthetic wages", "Check synthetic interest income"]) {
      await form.getByLabel("Task title").fill(title);
      await form.getByRole("button", { name: "Create task" }).click();
      await expect(preparer.page.getByRole("region", { name: "Preparation task list" }).getByText(title)).toBeVisible();
    }
    expect((await workflow(preparer, "filing.status", { filingId, status: "Ready for Quality Review" })).status).toBe(409);
    const list = preparer.page.getByRole("region", { name: "Preparation task list" });
    for (let remaining = 2; remaining > 0; remaining -= 1) {
      await list.getByRole("button", { name: "Mark complete" }).first().click();
      await expect(list.getByRole("button", { name: "Mark complete" })).toHaveCount(remaining - 1);
    }
    await preparer.page.screenshot({ path: screenshot("preparation-tasks"), fullPage: true });
  });

  let firstReturn = "";
  await test.step("13-14. preparer uploads the prepared return and submits it for quality review", async () => {
    firstReturn = await uploadReturn(preparer, filingId, "v1");
    expect((await download(customer, firstReturn)).status).toBe(404);
    for (const who of [preparer, admin]) {
      expect((await workflow(who, "document.review", { documentId: firstReturn, decision: "approved", checklistVerified: true })).status).toBe(403);
    }
    expect((await workflow(preparer, "filing.status", { filingId, status: "Ready for Customer Review" })).status).toBe(403);
    await setStatus(preparer, filingId, "Ready for Quality Review");
  });

  await test.step("15. reviewer requests a correction", async () => {
    await signIn(reviewer, "totp");
    await expect(reviewer.page).toHaveURL(/\/workspace$/);
    await openFiling(reviewer, filingId);
    expect((await workflow(reviewer, "filing.status", { filingId, status: "In Preparation" })).status).toBe(403);
    await setStatus(reviewer, filingId, "In Quality Review");
    await openTab(reviewer.page, "Return");
    await reviewDocument(reviewer, firstReturn, "Reject", "Synthetic wage total does not match the W-2 documents.");
    expect(await filingState(filingId)).toBe("Needs Preparation Changes");
    await expect(reviewer.page.getByText("Synthetic wage total does not match").first()).toBeVisible();
    await reviewer.page.screenshot({ path: screenshot("reviewer-correction"), fullPage: true });
  });

  let secondReturn = "";
  await test.step("16-17. preparer uploads a corrected return and the reviewer approves that version", async () => {
    await openFiling(preparer, filingId);
    await setStatus(preparer, filingId, "In Preparation");
    secondReturn = await uploadReturn(preparer, filingId, "v2");
    await setStatus(preparer, filingId, "Ready for Quality Review");
    expect((await workflow(reviewer, "document.review", { documentId: firstReturn, decision: "approved", checklistVerified: true })).status).toBe(409);
    await approveReturn(reviewer, filingId, secondReturn);
  });

  await test.step("18. customer reviews the return and requests another correction", async () => {
    const page = customer.page;
    expect((await download(customer, firstReturn)).status).toBe(404);
    await page.goto("/filing-review");
    await expect(page.getByRole("link", { name: "Download approved return copy" })).toHaveAttribute("href", `/api/documents/${secondReturn}`);
    expect((await download(customer, secondReturn)).status).toBe(200);
    await page.getByRole("textbox", { name: "What needs to be corrected?" }).fill("Please correct the synthetic mailing city.");
    await page.screenshot({ path: screenshot("customer-return-review"), fullPage: true });
    await page.getByRole("button", { name: "Request a correction" }).click();
    await expect(page.getByText("Correction request sent to your tax professional.")).toBeVisible();
    expect(await filingState(filingId)).toBe("Needs Preparation Changes");
    expect((await download(customer, secondReturn)).status).toBe(404);
    expect((await workflow(customer, "filing.customer-review", { filingId, documentId: secondReturn })).status).toBe(409);
  });

  let finalReturn = "";
  await test.step("19. the authorized review process repeats", async () => {
    await openFiling(preparer, filingId);
    await openTab(preparer.page, "Return");
    await expect(preparer.page.getByText("Please correct the synthetic mailing city.").first()).toBeVisible();
    await setStatus(preparer, filingId, "In Preparation");
    finalReturn = await uploadReturn(preparer, filingId, "v3");
    await setStatus(preparer, filingId, "Ready for Quality Review");
    expect((await download(customer, finalReturn)).status).toBe(404);
    await approveReturn(reviewer, filingId, finalReturn);
  });

  await test.step("20. customer acknowledges the final approved version", async () => {
    const page = customer.page;
    expect((await workflow(customer, "filing.customer-review", { filingId, documentId: secondReturn })).status).toBe(409);
    await page.goto("/filing-review");
    await page.getByRole("button", { name: "Acknowledge receipt of review copy" }).click();
    await expect(page.getByText("This is not a signature or filing authorization.").first()).toBeVisible();
    await expect(page.getByText("Version 3 · Review receipt recorded")).toBeVisible();
    expect(await filingState(filingId)).toBe("Customer Acknowledged Review");
    await page.screenshot({ path: screenshot("customer-review-receipt"), fullPage: true });
  });

  let correctedReturn = "";
  await test.step("21. the administrator reopens the return and the corrected version is reviewed again", async () => {
    await openFiling(admin, filingId);
    await openTab(admin.page, "Return");
    await admin.page.getByLabel("Reason for reopening").fill("Synthetic correction after acknowledgement.");
    await admin.page.getByRole("button", { name: "Reopen return" }).click();
    await expect.poll(() => filingState(filingId)).toBe("In Preparation");
    await openFiling(preparer, filingId);
    correctedReturn = await uploadReturn(preparer, filingId, "v4");
    await setStatus(preparer, filingId, "Ready for Quality Review");
    // The acknowledged version stays available; the new one is hidden until approved.
    expect((await download(customer, finalReturn)).status).toBe(200);
    expect((await download(customer, correctedReturn)).status).toBe(404);
    await approveReturn(reviewer, filingId, correctedReturn);
    await customer.page.goto("/filing-review");
    await customer.page.getByRole("button", { name: "Acknowledge receipt of review copy" }).click();
    await expect(customer.page.getByText("Version 4 · Review receipt recorded")).toBeVisible();
    await customer.page.screenshot({ path: screenshot("object-corrected-return"), fullPage: true });
  });

  await test.step("storage outage fails closed, and files survive application and storage restarts", async () => {
    const files = await storedFiles("documents");
    await restart(browser, { S3_ENDPOINT: "http://127.0.0.1:1" });
    expect((await download(customer, correctedReturn)).status).toBe(503);
    expect((await upload(preparer, { applicationId: filingId, category: "Prepared return" }, pdf("outage"))).status).not.toBe(201);
    const health = await (await fetch("http://localhost:3101/api/health")).json();
    expect(health.documentStorage).toEqual({ kind: "s3", available: false });
    expect((await fetch("http://localhost:3101/api/health?readiness=1")).status).toBe(503);
    expect(fs.existsSync(path.join(testDataDirectory, "private-documents-postgres"))).toBe(false);

    execFileSync("docker", ["restart", "protaxfiler-object-storage"], { stdio: "ignore" });
    await expect.poll(() => fetch(`${process.env.S3_ENDPOINT}/healthz`).then((response) => response.status, () => 0), { timeout: 90_000 }).toBe(200);
    await restart(browser);
    await expect.poll(async () => (await download(customer, correctedReturn)).status, { timeout: 60_000 }).toBe(200);
    expect(await storedFiles("documents")).toEqual(files);
    for (const item of (await documents(filingId)).filter((row) => row.id === correctedReturn || row.id === replacementW2)) {
      expect((await download(admin, item.id)).sha256).toBe(item.sha256);
    }
    const ready = await (await fetch("http://localhost:3101/api/health?readiness=1")).json();
    expect(ready.checks).toMatchObject({ documentStorage: true, objectStorageSelected: true, managedStorageApproval: false });
  });

  await test.step("another customer cannot reach these documents, even across their own tax years", async () => {
    await register(otherCustomer);
    const create = async (taxYear: number) => (await workflow(otherCustomer, "filing.create", { taxYear, filingType: "Original return", filingScope: "Federal" })).body.filingId as string;
    const current = await create(2025);
    const prior = await create(2024);
    expect((await download(otherCustomer, replacementW2)).status).toBe(404);
    expect((await download(otherCustomer, finalReturn)).status).toBe(404);
    expect((await api(otherCustomer, `/api/workflows?resource=documents&applicationId=${filingId}`)).status).toBe(404);
    expect((await api(otherCustomer, `/api/workflows?resource=messages&applicationId=${filingId}`)).status).toBe(404);
    expect((await upload(otherCustomer, { applicationId: filingId, category: "W-2" }, pdf("intruder"))).status).toBe(404);
    expect((await workflow(otherCustomer, "message.create", { filingId, message: "unauthorized" })).status).toBe(404);
    const own = (await upload(otherCustomer, { applicationId: current, category: "W-2" }, pdf("other current"))).body.documentId!;
    expect((await upload(otherCustomer, { applicationId: prior, category: "W-2", replaceDocumentId: own }, pdf("cross year"))).status).toBe(404);
    expect((await api(otherCustomer, `/api/workflows?resource=documents&applicationId=${prior}`)).body.documents).toEqual([]);

    // Concurrent replacement of the same version: one winner, no orphaned file.
    const before = (await storedFiles("documents")).length;
    const replace = { applicationId: current, category: "W-2", replaceDocumentId: own };
    const results = await Promise.all([upload(otherCustomer, replace, pdf("race one")), upload(otherCustomer, replace, pdf("race two"))]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect((await storedFiles("documents")).length).toBe(before + 1);

    await test.step("a database failure during upload leaves no file and no record", async () => {
      const files = await storedFiles("documents");
      const rows = (await documents(current)).length;
      await database.query("CREATE OR REPLACE FUNCTION e2e_fail_documents() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic database failure'; END $$");
      await database.query("CREATE TRIGGER e2e_fail_documents BEFORE INSERT ON documents FOR EACH ROW EXECUTE FUNCTION e2e_fail_documents()");
      try {
        expect((await upload(otherCustomer, { applicationId: current, category: "1099" }, pdf("db failure"))).status).toBe(503);
      } finally {
        await database.query("DROP TRIGGER e2e_fail_documents ON documents");
        await database.query("DROP FUNCTION e2e_fail_documents()");
      }
      expect(await storedFiles("documents")).toEqual(files);
      expect(await storedFiles("quarantine")).toEqual([]);
      expect((await documents(current)).length).toBe(rows);
    });

    await test.step("a connection lost during the database write keeps the object for reconciliation", async () => {
      const files = await storedFiles("documents");
      const rows = (await documents(current)).length;
      // Ends the application's own database session mid-insert, so it cannot know the outcome.
      await database.query("CREATE OR REPLACE FUNCTION e2e_drop_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NEW; END $$");
      await database.query("CREATE TRIGGER e2e_drop_session BEFORE INSERT ON documents FOR EACH ROW EXECUTE FUNCTION e2e_drop_session()");
      try {
        expect((await upload(otherCustomer, { applicationId: current, category: "1099" }, pdf("lost connection"))).status).toBe(503);
      } finally {
        await database.query("DROP TRIGGER e2e_drop_session ON documents");
        await database.query("DROP FUNCTION e2e_drop_session()");
      }
      expect((await documents(current)).length).toBe(rows);
      const kept = (await storedFiles("documents")).filter((name) => !files.includes(name));
      expect(kept).toHaveLength(1);
      // The application is still serving, and the dry-run report names the retained object.
      expect((await download(otherCustomer, own)).status).toBe(200);
      const report = JSON.parse(execFileSync(process.execPath, ["scripts/reconcile-documents.mjs", "--test", "--min-age-minutes", "0"], {
        encoding: "utf8", env: { ...process.env, ...testStorageEnvironment(process.env), ENABLE_LOCAL_WORKFLOWS: "true" },
      })) as { unreferenced: string[]; removed: string[] };
      expect(report.unreferenced).toContain(`documents/${kept[0]}`);
      expect(report.removed).toEqual([]);
      await deleteObject(kept[0]);
    });

    // Fixtures, not antivirus results: they stand in for a broken scanner and for a detection.
    await test.step("scanner failure and detection fixtures block the upload and discard the quarantined file", async () => {
      const files = await storedFiles("documents");
      const rows = (await documents(current)).length;
      for (const [scanner, status] of [
        [path.join(testDataDirectory, "missing-scanner"), 503],
        // Node cannot run a PDF and exits 1, which is ClamAV's "virus found" exit code.
        [process.execPath, 422],
      ] as const) {
        await restart(browser, { PROTAXFILER_CLAMD_ADDRESS: "", PROTAXFILER_CLAMSCAN_PATH: scanner });
        const blocked = await upload(otherCustomer, { applicationId: current, category: "1099" }, pdf(`scanner ${status}`));
        expect(blocked.status).toBe(status);
        expect(blocked.body.error).toContain("scanner");
        expect(await storedFiles("documents")).toEqual(files);
        expect(await storedFiles("quarantine")).toEqual([]);
        expect((await documents(current)).length).toBe(rows);
      }
      // A scanner daemon that cannot be reached is also a refusal.
      await restart(browser, { PROTAXFILER_CLAMD_ADDRESS: "127.0.0.1:1" });
      expect((await upload(otherCustomer, { applicationId: current, category: "1099" }, pdf("daemon down"))).status).toBe(503);
      expect(await storedFiles("documents")).toEqual(files);
      await restart(browser);
    });

    await test.step("a modified stored file fails integrity verification", async () => {
      const target = (await documents(current)).find((item) => item.id === own)!;
      const original = await readObject(target.object_name);
      await overwriteObject(target.object_name, pdf("tampered"), await installation());
      expect((await otherCustomer.page.request.get(`/api/documents/${own}`)).status()).toBe(409);
      await overwriteObject(target.object_name, original, await installation());
      expect((await download(otherCustomer, own)).status).toBe(200);
    });
  });

  await test.step("revoked and suspended sessions cannot download", async () => {
    const staff = (await api(superAdmin, "/api/workflows?resource=staff")).body.staff as Array<{ id: string; email: string }>;
    const id = staff.find((item) => item.email === reviewer.email)!.id;
    expect((await download(reviewer, finalReturn)).status).toBe(200);
    expect((await workflow(admin, "staff.revoke-sessions", { id })).status).toBe(200);
    expect((await download(reviewer, finalReturn)).status).toBe(401);
  });

  await test.step("22. after a restart every record is still served from PostgreSQL", async () => {
    await restart(browser);
    await customer.page.goto("/filing-review");
    await expect(customer.page.getByText("Review receipt recorded. No tax authority submission")).toBeVisible();
    expect((await download(customer, finalReturn)).status).toBe(200);
    await customer.page.goto("/messages");
    await expect(customer.page.getByText("the new copy is readable")).toBeVisible();
    await openFiling(preparer, filingId);
    await openTab(preparer.page, "Return");
    await expect(preparer.page.getByRole("heading", { name: "Return review history" })).toBeVisible();
    await openTab(preparer.page, "Tasks");
    await expect(preparer.page.getByRole("region", { name: "Preparation task list" }).getByText("Reconcile synthetic wages")).toBeVisible();

    const count = async (sql: string) => (await database.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${sql}`, [filingId])).rows[0].count;
    expect(await count("documents WHERE application_id=$1")).toBe(9);
    expect(await count("return_reviews WHERE application_id=$1")).toBe(7);
    expect(await count("application_messages WHERE application_id=$1")).toBe(3);
    expect(await count("preparation_tasks WHERE application_id=$1 AND status='completed'")).toBe(2);
    expect(await count("application_events WHERE application_id=$1 AND to_status='Customer Acknowledged Review'")).toBe(2);
    const audited = (await database.query<{ action: string }>(
      "SELECT DISTINCT action FROM audit_logs WHERE details_json->>'applicationId'=$1 OR target_id IN (SELECT id::text FROM documents WHERE application_id=$1::uuid)", [filingId])).rows.map((row) => row.action);
    expect(audited).toEqual(expect.arrayContaining(["document.uploaded", "document.downloaded", "document.reviewed", "filing.status_changed", "customer.review_acknowledged"]));
    // No SQLite database was created for the PostgreSQL application.
    expect(fs.readdirSync(testDataDirectory).filter((name) => name.includes("sqlite"))).toEqual([]);
  });
});
