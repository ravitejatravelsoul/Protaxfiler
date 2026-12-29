// Imported legacy records, seen through the browser after account activation. Their files are
// imported to local storage and then moved to object storage by the transfer command.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Browser } from "@playwright/test";
import { api, enroll, person, screenshot, signIn, type Person, openTab } from "./postgres-helpers";
import { startApplication, stopApplication, type ApplicationServer } from "./postgres-server";
import { buildLegacyDataset, datasetFingerprint, emails, password } from "../support/legacy-fixture.mjs";
import { createImportTarget } from "../support/import-target.mjs";
import { deleteObject, storedObjects } from "../support/object-inspect.mjs";
import { testStorageEnvironment } from "../../lib/object-store.mjs";

test.describe.configure({ mode: "serial" });

const bulk = 520;
let target: Awaited<ReturnType<typeof createImportTarget>>;
let fixture: ReturnType<typeof buildLegacyDataset>;
let address: ReturnType<typeof emails>;
let server: ApplicationServer;
let operator: Person;
const people = {} as Record<"maria" | "noah" | "preparer" | "reviewer" | "admin", Person>;
let fingerprint = "";
let movedSource = "";
let sourceHashes: string[] = [];
const hashes = (directory: string) => fs.readdirSync(path.join(directory, "objects")).sort()
  .map((name) => createHash("sha256").update(fs.readFileSync(path.join(directory, "objects", name))).digest("hex"));
const installation = async () => (await rows("SELECT id FROM storage_installation"))[0].id as string;

const start = () => startApplication({ DATABASE_URL: target.appUrl, PROTAXFILER_DATA_DIR: target.dataDirectory });
const rows = async (sql: string, values: unknown[] = []) => (await target.database.query(sql, values)).rows;
const filingOf = async (email: string, year: number) => (await rows(
  "SELECT a.id FROM applications a JOIN users u ON u.id=a.customer_id WHERE u.email=$1 AND a.tax_year=$2", [email, year]))[0].id as string;
const documentOf = async (email: string, safeName: string) => (await rows(
  "SELECT d.id FROM documents d JOIN users u ON u.id=d.customer_id WHERE u.email=$1 AND d.safe_name=$2", [email, safeName]))[0].id as string;
const download = (who: Person, id: string) => who.page.evaluate(async (documentId) => {
  const response = await fetch(`/api/documents/${documentId}`);
  return { status: response.status, text: await response.text() };
}, id);
const main = (who: Person) => who.page.locator("main");

/** The only way into an imported account: a captured recovery link, then MFA enrollment at first sign-in. */
async function activate(browser: Browser, email: string): Promise<Person> {
  const who = await person(browser, email);
  who.password = "Never-Carried-Over-2026!";
  await signIn(who);
  await expect(who.page.getByRole("alert").first()).toBeVisible();
  await who.page.goto("/forgot-password");
  await who.page.getByLabel("Email address").fill(email);
  await who.page.getByRole("button", { name: "Create local recovery link" }).click();
  // By its text: the development server's own "Compiling…" indicator is also a status element.
  await expect(who.page.getByText("a recovery message was added")).toBeVisible();
  const [mail] = await rows("SELECT body FROM email_capture WHERE recipient=$1 ORDER BY created_at DESC LIMIT 1", [email]);
  await who.page.goto(mail.body);
  who.password = password;
  await who.page.getByLabel("New password").fill(password);
  await who.page.getByLabel("Confirm password").fill(password);
  await who.page.getByRole("button", { name: "Update password" }).click();
  await expect(who.page.getByText("Password updated.")).toBeVisible();
  await signIn(who);
  await enroll(who);
  return who;
}

/** Walks every page and proves the list is complete, without repeats, and bounded. */
async function walk(who: Person, resource: string, key: string, extra = "") {
  const ids = new Set<string>();
  let pages = 1;
  let total = 0;
  for (let page = 1; page <= pages; page += 1) {
    const response = await api(who, `/api/workflows?resource=${resource}&page=${page}&pageSize=100${extra}`);
    expect(response.status, resource).toBe(200);
    const items = response.body[key] as Array<{ id: string }>;
    expect(items.length).toBeLessThanOrEqual(100);
    items.forEach((item) => ids.add(String(item.id)));
    ({ pages, total } = response.body.pagination);
  }
  expect(ids.size, resource).toBe(total);
  return total;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(900_000);
  target = await createImportTarget();
  Object.assign(target.env, testStorageEnvironment(process.env), { PROTAXFILER_CLAMD_ADDRESS: process.env.CLAMD_TEST_ADDRESS });
  address = emails(target.run);
  fixture = buildLegacyDataset({ directory: target.directory, run: target.run, operatorEmail: target.operatorEmail, bulk });
  fingerprint = datasetFingerprint(fixture);
  Object.assign(target.env, { DOCUMENT_STORAGE: "filesystem" });
  const imported = target.importData("browser", fixture, ["--accept-legacy-paid-status"]);
  expect(imported.status, imported.stderr).toBe(0);
  Object.assign(target.env, { DOCUMENT_STORAGE: "s3" });
  execFileSync(process.execPath, ["scripts/transfer-documents.mjs", "--test"], { env: target.env, stdio: "pipe" });
  // The source files are moved out of the application's reach, so downloads can only come from object storage.
  const source = path.join(target.dataDirectory, "private-documents-postgres");
  movedSource = path.join(target.directory, "transferred-source");
  sourceHashes = hashes(source);
  fs.renameSync(source, movedSource);
  server = await start();
  operator = await person(browser, target.operatorEmail);
  operator.password = target.operatorPassword;
  await signIn(operator);
  await enroll(operator);
});

test.afterAll(async () => {
  if (server) await stopApplication(server);
  if (target) for (const key of await storedObjects(await installation())) await deleteObject(key);
  await target?.drop();
});

test("imported staff are reactivated by a super administrator and activate their own accounts", async ({ browser }) => {
  test.setTimeout(600_000);
  await operator.page.goto("/staff");
  for (const email of [address.admin, address.preparer, address.reviewer]) {
    await operator.page.getByLabel("Search staff").fill(email);
    await operator.page.getByRole("button", { name: "Search", exact: true }).click();
    const row = operator.page.getByRole("listitem").filter({ hasText: email });
    await expect(row.getByText("Suspended")).toBeVisible();
    await row.getByRole("button", { name: "Reactivate" }).click();
    await expect(row.getByText("Active", { exact: true })).toBeVisible();
  }
  for (const name of ["admin", "preparer", "reviewer", "maria", "noah"] as const) people[name] = await activate(browser, address[name]);
  const [account] = await rows("SELECT activation_required,email_verified_at FROM users WHERE email=$1", [address.maria]);
  expect(account.activation_required).toBe(false);
  expect(account.email_verified_at).not.toBeNull();
});

test("an imported customer sees their profile, filings, documents, messages, referrals, invoices and support history", async () => {
  test.setTimeout(400_000);
  const { maria } = people;
  await maria.page.goto("/profile");
  await expect(maria.page.getByLabel("Occupation")).toHaveValue("Synthetic designer");
  // Regression: editing one field of an imported profile keeps everything else.
  const profile = async () => JSON.parse((await rows(
    "SELECT p.data_json::text AS data_json FROM profiles p JOIN users u ON u.id=p.user_id WHERE u.email=$1", [address.maria]))[0].data_json);
  const imported = await profile();
  await maria.page.getByLabel("City").fill("Sampleton");
  await maria.page.getByRole("button", { name: "Save local profile" }).click();
  await expect(maria.page.getByText("Profile saved.")).toBeVisible();
  // The first save also records the account's own email address, which the source profile lacked.
  expect(await profile()).toEqual({ email: address.maria, ...imported, city: "Sampleton" });

  await maria.page.goto("/dashboard");
  await expect(main(maria)).toContainText("2025");
  await expect(main(maria)).toContainText("2024");

  await maria.page.goto("/documents");
  await expect(main(maria).getByRole("heading", { name: "W-2 v2", exact: true })).toBeVisible();
  await expect(main(maria).getByRole("heading", { name: "Prepared return v1" })).toBeVisible();
  await maria.page.screenshot({ path: screenshot("import-documents"), fullPage: true });
  const file = await download(maria, await documentOf(address.maria, "W-2 v2"));
  expect(file.status).toBe(200);
  expect(file.text).toContain(`${target.run} w2-v2`);

  await maria.page.goto("/messages");
  await expect(main(maria)).toContainText("Legacy question about the synthetic W-2.");
  await expect(main(maria)).toContainText("Legacy answer from the preparer.");
  await expect(main(maria)).not.toContainText("Legacy internal staff remark.");

  await maria.page.goto("/referrals");
  // Referrers see only a first name and last initial.
  await expect(main(maria)).toContainText("Noah L.");
  await expect(main(maria)).toContainText("Liam L.");
  await expect(main(maria)).not.toContainText("Noah Legacy");
  await expect(main(maria)).not.toContainText("Liam Legacy");
  await expect(maria.page.getByTestId("credit-balance")).toHaveText("$25.00");

  await maria.page.goto("/payments");
  await expect(maria.page.getByRole("listitem", { name: "Invoice Legacy preparation fee" })).toContainText("Balance $200.00");
  await expect(maria.page.getByRole("listitem", { name: "Invoice Legacy voided fee" })).toContainText("VOID", { ignoreCase: true });
  await expect(maria.page.getByTestId("outstanding-total")).toHaveText("$200.00");
  await maria.page.screenshot({ path: screenshot("import-invoices"), fullPage: true });

  await maria.page.goto("/help");
  await expect(main(maria).getByRole("heading", { name: "Legacy support subject" })).toBeVisible();
  await expect(main(maria)).toContainText("Legacy support reply.");
  await expect(main(maria)).not.toContainText("Legacy internal support note.");

  await maria.page.goto("/notifications");
  await expect(maria.page.getByText(`of ${bulk + 1} · page 1`)).toBeVisible();
});

test("another customer and unassigned filings stay private", async () => {
  const { maria, noah } = people;
  expect((await download(noah, await documentOf(address.maria, "W-2 v2"))).status).toBe(404);
  for (const resource of ["application", "documents", "messages"]) {
    expect((await api(noah, `/api/workflows?resource=${resource}&applicationId=${await filingOf(address.maria, 2025)}`)).status, resource).toBe(404);
  }
  expect(JSON.stringify((await api(noah, "/api/workflows?resource=invoices")).body)).not.toContain("Legacy preparation fee");
  for (const resource of ["customers", "staff", "audit", "leads", "queue", "referral-admin"]) {
    expect((await api(maria, `/api/workflows?resource=${resource}`)).status, resource).toBe(403);
  }
});

test("imported staff keep their assignments and see imported work", async () => {
  test.setTimeout(400_000);
  const { preparer, reviewer } = people;
  const filing = await filingOf(address.maria, 2025);
  for (const who of [preparer, reviewer]) {
    const response = await api(who, "/api/workflows?resource=queue");
    expect((response.body.applications as Array<{ id: string }>).map((item) => item.id).sort())
      .toEqual([filing, await filingOf(address.maria, 2024), await filingOf(address.noah, 2025)].sort());
  }
  await preparer.page.goto(`/workspace?applicationId=${filing}`);
  await openTab(preparer.page, "Documents");
  await expect(preparer.page.getByRole("heading", { name: "W-2 v2", exact: true })).toBeVisible();
  await openTab(preparer.page, "Messages");
  await expect(main(preparer)).toContainText("Legacy internal staff remark.");
});

test("an imported administrator browses customers, CRM, support, billing, reports and audit history", async () => {
  test.setTimeout(400_000);
  const { admin } = people;
  await admin.page.goto("/customers");
  await admin.page.getByLabel("Search customers").fill(address.maria);
  await expect(admin.page.getByText("Showing 1–1 of 1 ·")).toBeVisible();
  await admin.page.getByRole("button", { name: "Maria Legacy" }).click();
  const detail = admin.page.getByRole("region", { name: "Customer detail" });
  await expect(detail).toContainText("2025 Original return");
  await expect(detail).toContainText("Legacy preparation fee");
  await expect(detail).toContainText("Legacy support subject");

  await admin.page.goto("/leads");
  await admin.page.getByLabel("Search leads").fill(`lead-booked-${target.run}`);
  await admin.page.getByRole("button", { name: "Search", exact: true }).click();
  const lead = admin.page.getByRole("region", { name: `Lead lead-booked-${target.run}@synthetic.protaxfiler.test` });
  await expect(lead.getByTestId("appointment")).toContainText("2031-04-01 10:00 America/New_York");

  await admin.page.goto("/support-queue");
  await admin.page.getByLabel("Search cases").fill("Legacy support subject");
  await admin.page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(main(admin)).toContainText("Legacy internal support note.");

  await admin.page.goto("/referral-admin");
  await expect(main(admin)).toContainText("Legacy completion campaign");
  await expect(main(admin)).toContainText("Imported legacy milestone");

  await admin.page.goto("/reports");
  await expect(main(admin).getByRole("link", { name: /^Customers/ }).filter({ hasText: "new in 30 days" })).toContainText(String(bulk + 6));
  await admin.page.screenshot({ path: screenshot("import-reports"), fullPage: true });

  await admin.page.goto("/audit");
  await admin.page.getByLabel("Event starts with").fill("bulk.");
  await admin.page.getByRole("button", { name: "Apply filters" }).click();
  await expect(admin.page.getByText(`of ${bulk} · page 1 of`)).toBeVisible();
});

test("every administrative list is complete beyond the former 200 and 500 record limits", async () => {
  test.setTimeout(400_000);
  const { admin, maria } = people;
  expect(await walk(admin, "customers", "customers")).toBe(bulk + 6);
  expect(await walk(admin, "staff", "staff")).toBe(64);
  expect(await walk(admin, "queue", "applications")).toBe(bulk + 3);
  expect(await walk(admin, "leads", "leads")).toBe(bulk + 3);
  expect(await walk(admin, "invoices", "invoices")).toBe(bulk + 3);
  expect(await walk(admin, "referral-admin", "referrals")).toBe(bulk + 2);
  expect(await walk(admin, "support", "supportRequests")).toBe(bulk + 1);
  expect(await walk(admin, "reports", "filings", "&taxYear=2022")).toBe(bulk);
  expect(await walk(admin, "audit", "events", "&action=bulk.")).toBe(bulk);
  expect(await walk(maria, "notifications", "notifications")).toBe(bulk + 1);

  // Server-side filtering, sorting and bounds.
  const bounded = await api(admin, "/api/workflows?resource=invoices&pageSize=100000&sort=amount_cents);DROP&dir=sideways");
  expect(bounded.body.pagination).toMatchObject({ pageSize: 100, sort: "created", dir: "desc" });
  const ascending = await api(admin, "/api/workflows?resource=customers&sort=name&dir=asc&q=bulk person&pageSize=3");
  expect((ascending.body.customers as Array<{ name: string }>).map((item) => item.name)).toEqual(["Bulk Person 0000", "Bulk Person 0001", "Bulk Person 0002"]);
  const balances = await api(admin, "/api/workflows?resource=invoices&q=bulk invoice&status=outstanding&sort=balance&dir=desc&pageSize=1");
  expect(balances.body.invoices[0].description).toBe(`Bulk invoice 0${bulk - 1}`);
  expect(balances.body.outstandingCents).toBe(Array.from({ length: bulk }, (_, index) => 100 + index).reduce((sum, value) => sum + value, 0));
  const past = await api(admin, "/api/workflows?resource=audit&action=bulk.&page=999");
  expect(past.body).toMatchObject({ events: [], pagination: { total: bulk } });

  await admin.page.goto("/customers");
  await expect(admin.page.getByText(`Showing 1–50 of ${bulk + 6} ·`)).toBeVisible();
  await admin.page.getByRole("navigation", { name: "Customer pages" }).getByRole("button", { name: "Next" }).click();
  await expect(admin.page.getByText(`Showing 51–100 of ${bulk + 6} ·`)).toBeVisible();
  await admin.page.screenshot({ path: screenshot("import-pagination"), fullPage: true });
});

test("imported records persist across an application restart, and no SQLite database appears", async () => {
  test.setTimeout(400_000);
  const { maria } = people;
  await maria.page.goto("about:blank");
  await stopApplication(server);
  server = await start();
  await maria.page.goto("/payments");
  await expect(maria.page.getByTestId("outstanding-total")).toHaveText("$200.00");
  const file = await download(maria, await documentOf(address.maria, "W-2 v2"));
  expect(file.text).toContain(`${target.run} w2-v2`);

  const stored = fs.readdirSync(target.dataDirectory, { recursive: true }).map(String);
  expect(stored.filter((name) => /\.(sqlite|db)(-wal|-shm)?$/.test(name))).toEqual([]);
  expect(datasetFingerprint(fixture)).toBe(fingerprint);
  // The transferred files are served from object storage; the source files are unchanged.
  const documents = await rows("SELECT object_name,storage_backend FROM documents ORDER BY object_name");
  expect(documents.every((item) => item.storage_backend === "s3")).toBe(true);
  expect(await storedObjects(await installation())).toEqual(documents.map((item) => item.object_name));
  expect(stored.filter((name) => name.includes("private-documents"))).toEqual([]);
  expect(hashes(movedSource)).toEqual(sourceHashes);
});
