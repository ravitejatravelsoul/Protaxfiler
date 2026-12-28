// Phase 5C: tax-year filing information, sensitive field delivery, the operational health
// view and dependency outages, in the browser against PostgreSQL, object storage and ClamAV.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Browser } from "@playwright/test";
import { expectAccessible } from "../support/accessibility";
import {
  accept, address, api, connectDatabase, database, enroll, invite, openTab, password, person, screenshot, signIn, totp, workflow, type Person,
} from "./postgres-helpers";
import { startApplication, stopApplication, type ApplicationServer } from "./postgres-server";

test.describe.configure({ mode: "serial" });

let server: ApplicationServer;
let superAdmin: Person;
let admin: Person;
let preparer: Person;
let other: Person;
let reviewer: Person;
let first: Person;
let second: Person;
const filings: Record<string, string> = {};
let documentId = "";

const details = {
  first2024: { phone: "+1 555 010 2401", address: "24 Earlier Road" },
  first2025: { phone: "+1 555 010 2502", address: "25 Later Avenue" },
  second2025: { phone: "+1 555 010 9903", address: "99 Separate Street" },
  moved: { phone: "+1 555 010 7777", address: "77 Moved Lane" },
};
/** Values that must never appear in a response unless that field was revealed. */
const secrets = Object.values(details).flatMap((item) => [item.phone, item.address]);
const information = (item: { phone: string; address: string }) =>
  ({ firstName: "Synthetic", lastName: "Customer", city: "Testville", state: "CA", postalCode: "90000", ...item });
const pdf = (label: string) => `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Synthetic (${label}) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`;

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

async function upload(who: Person, fields: Record<string, string>, content: string) {
  return who.page.evaluate(async (input) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(input.fields)) form.set(key, value);
    form.set("file", new File([input.content], "synthetic.pdf", { type: "application/pdf" }));
    const response = await fetch("/api/documents", { method: "POST", body: form });
    return { status: response.status, body: await response.json() as { documentId?: string } };
  }, { fields, content });
}

async function ok(who: Person, action: string, data: Record<string, unknown>) {
  const response = await workflow(who, action, data);
  expect(response.status, `${action}: ${JSON.stringify(response.body)}`).toBeLessThan(300);
  return response.body;
}

const read = (who: Person, id: string) => api(who, `/api/workflows?resource=filing-information&applicationId=${id}`);
const reveal = (who: Person, applicationId: string, field: string, revision: number) =>
  api(who, "/api/filing-information/reveal", { applicationId, field, revision });
const download = (who: Person, id: string) => who.page.evaluate(async (url) => (await fetch(url)).status, `/api/documents/${id}`);
const stepUp = async (who: Person, code?: string) => api(who, "/api/filing-information/step-up", { code: code ?? await totp(who) });
const userId = async (who: Person) => (await database.query<{ id: string }>("SELECT id FROM users WHERE email=$1", [who.email])).rows[0].id;

function hasNoSecrets(value: unknown, label: string) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of secrets) expect(text.includes(secret), `${label} discloses ${secret}`).toBe(false);
}

async function newPerson(browser: Browser, name: string) {
  return person(browser, address(name));
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  server = await startApplication();
  await connectDatabase();
  superAdmin = await newPerson(browser, "superinfo");
  admin = await newPerson(browser, "admininfo");
  preparer = await newPerson(browser, "preparerinfo");
  other = await newPerson(browser, "otherinfo");
  reviewer = await newPerson(browser, "reviewerinfo");
  first = await newPerson(browser, "firstinfo");
  second = await newPerson(browser, "secondinfo");

  const output = execFileSync(process.execPath, ["scripts/provision-local-staff.mjs", "--email", superAdmin.email, "--role", "super_administrator", "--test"],
    { encoding: "utf8", env: { ...process.env, ENABLE_LOCAL_WORKFLOWS: "true" } });
  superAdmin.password = /password: (\S+)/.exec(output)![1];
  await signIn(superAdmin);
  await enroll(superAdmin);
  for (const [invitee, role] of [[admin, "administrator"], [preparer, "tax_preparer"], [other, "tax_preparer"], [reviewer, "tax_reviewer"]] as const) {
    await invite(superAdmin, invitee, role);
    await accept(invitee);
    await enroll(invitee);
  }
  await register(first);
  await register(second);
});

test.afterAll(async () => {
  await database?.end();
  if (server) await stopApplication(server);
});

test("each tax year keeps what its own customer confirmed", async () => {
  test.setTimeout(600_000);
  for (const [who, key, year] of [[first, "first2024", 2024], [first, "first2025", 2025], [second, "second2025", 2025]] as const) {
    filings[key] = (await ok(who, "filing.create", { taxYear: year, filingType: "Original return", filingScope: "Federal" })).filingId as string;
    await ok(who, "questionnaire.save", { filingId: filings[key], answers: { filingStatus: "Single", incomeSources: ["W-2 wages"] } });
    if (key !== "second2025") {
      await ok(who, "filing.confirm-information", { filingId: filings[key], information: information(details[key]), expectedRevision: 0 });
    }
  }

  // The second customer confirms on screen.
  await second.page.goto("/questionnaire");
  const card = second.page.getByRole("region", { name: "Filing information" });
  await expect(card.getByText("Needs your confirmation")).toBeVisible();
  await card.getByLabel("Phone").fill(details.second2025.phone);
  await card.getByLabel("Street address").fill(details.second2025.address);
  await card.getByRole("checkbox", { name: /^I reviewed these details/ }).check();
  await card.getByRole("button", { name: "Confirm filing information" }).click();
  await expect(card.getByText("Confirmed · revision 1")).toBeVisible();
  await expectAccessible(second.page, "customer filing information");
  await card.screenshot({ path: screenshot("filing-information-customer") });

  for (const [who, key] of [[first, "first2024"], [first, "first2025"], [second, "second2025"]] as const) {
    const uploaded = await upload(who, { applicationId: filings[key], category: "W-2" }, pdf(`w2 ${filings[key]}`));
    expect(uploaded.status).toBe(201);
    if (key === "first2025") documentId = uploaded.body.documentId!;
  }
  for (const [who, key] of [[first, "first2024"], [first, "first2025"], [second, "second2025"]] as const) await ok(who, "filing.submit", { filingId: filings[key] });
  for (const key of ["first2024", "first2025"]) await ok(admin, "filing.assign", { filingId: filings[key], preparerEmail: preparer.email, reviewerEmail: reviewer.email });
  await ok(admin, "filing.assign", { filingId: filings.second2025, preparerEmail: other.email, reviewerEmail: reviewer.email });

  // A later profile change alters no filing.
  await ok(first, "profile.update", { firstName: "Synthetic", lastName: "Customer", ...details.moved, city: "Elsewhere", state: "NY", postalCode: "10001" });
  for (const key of ["first2024", "first2025"] as const) {
    const info = (await read(first, filings[key])).body.information;
    expect(info.revision).toBe(1);
    expect(info.data.address).toBe(details[key].address);
  }
});

test("staff receive masked values and reveal one field at a time", async () => {
  test.setTimeout(600_000);
  for (const who of [preparer, reviewer, admin]) {
    hasNoSecrets((await read(who, filings.first2025)).body, "filing information");
    hasNoSecrets((await api(who, `/api/workflows?resource=application&applicationId=${filings.first2025}`)).body, "case");
    hasNoSecrets((await api(who, "/api/workflows?resource=queue")).body, "queue");
  }
  expect((await read(preparer, filings.first2025)).body.information.data.phone).toBe("•••• 2502");

  await preparer.page.goto("/workspace");
  await preparer.page.getByRole("combobox", { name: "Application", exact: true }).selectOption(filings.first2025);
  await openTab(preparer.page, "Personal & household");
  const card = preparer.page.getByRole("region", { name: "Filing information" });
  await expect(card.getByText("Hidden street address")).toBeVisible();
  hasNoSecrets(await preparer.page.content(), "staff page before reveal");
  await expectAccessible(preparer.page, "staff filing information");
  await preparer.page.screenshot({ path: screenshot("filing-information-staff"), fullPage: true });
  // A signed-in session is not enough: the server asks for a current authenticator code.
  expect((await reveal(preparer, filings.first2025, "phone", 1)).status).toBe(428);
  await card.getByRole("button", { name: "Show phone" }).click();
  const prompt = card.getByLabel(/^Enter your current authenticator code/);
  await expect(prompt).toBeVisible();
  await prompt.fill("000000");
  await card.getByRole("button", { name: "Verify and show" }).click();
  await expect(card.getByRole("alert").filter({ hasText: "invalid" })).toBeVisible();
  await expect(card.getByText(details.first2025.phone)).toHaveCount(0);
  await expectAccessible(preparer.page, "authenticator prompt");
  await preparer.page.screenshot({ path: screenshot("step-up-prompt"), fullPage: true });
  const code = await totp(preparer);
  await prompt.fill(code);
  await card.getByRole("button", { name: "Verify and show" }).click();
  await expect(card.getByText(details.first2025.phone)).toBeVisible();
  expect((await stepUp(preparer, code)).status, "a code is accepted once").toBe(400);
  await expect(card.getByText(details.first2025.address)).toHaveCount(0);

  // Nothing is left in the address bar or in browser storage.
  const stored = await preparer.page.evaluate(() => JSON.stringify([location.href, { ...localStorage }, { ...sessionStorage }, document.cookie]));
  hasNoSecrets(stored, "browser storage");
  await card.getByRole("button", { name: "Hide phone" }).click();
  await expect(card.getByText(details.first2025.phone)).toHaveCount(0);

  const events = await database.query<{ details_json: unknown }>(
    "SELECT details_json FROM audit_logs WHERE action='filing_information.field_revealed' AND target_id=$1", [filings.first2025]);
  expect(events.rows.length).toBe(1);
  hasNoSecrets(events.rows, "audit log");
  hasNoSecrets((await database.query("SELECT * FROM user_notifications ORDER BY created_at DESC LIMIT 50")).rows, "notifications");
});

test("unassigned, administrative, customer and cross-site requests are refused", async () => {
  test.setTimeout(600_000);
  expect((await stepUp(admin, "123456")).status).toBe(403);
  expect((await stepUp(first, "123456")).status).toBe(403);
  // A valid code gives no access to a filing that is not assigned.
  expect((await stepUp(other)).status).toBe(200);
  // Five wrong codes block the sixth attempt, even with a correct code.
  for (let attempt = 0; attempt < 5; attempt++) expect((await stepUp(other, "000000")).status).toBe(400);
  expect((await stepUp(other)).status).toBe(429);
  await database.query("DELETE FROM auth_rate_limits WHERE key_hash=$1", [createHash("sha256").update(`step-up:${await userId(other)}`).digest("hex")]);
  const forged = await preparer.page.context().request.post("/api/filing-information/step-up", {
    headers: { Origin: "http://attacker.example" }, data: { code: "123456" },
  });
  expect(forged.status()).toBe(403);
  expect((await read(other, filings.first2025)).status).toBe(404);
  expect((await reveal(other, filings.first2025, "phone", 1)).status).toBeGreaterThanOrEqual(403);
  expect((await reveal(admin, filings.first2025, "phone", 1)).status).toBe(403);
  expect((await reveal(first, filings.first2025, "phone", 1)).status).toBe(403);
  expect((await read(second, filings.first2025)).status).toBe(404);
  expect((await reveal(preparer, filings.first2025, "ssn", 1)).status).toBe(400);
  const cross = await preparer.page.context().request.post("/api/filing-information/reveal", {
    headers: { Origin: "http://attacker.example" }, data: { applicationId: filings.first2025, field: "phone", revision: 1 },
  });
  expect(cross.status()).toBe(403);
  hasNoSecrets(await cross.text(), "cross-site refusal");
});

test("a change to reviewed information creates a revision and returns the filing for correction", async () => {
  test.setTimeout(600_000);
  await ok(preparer, "filing.status", { filingId: filings.first2025, status: "In Preparation" });
  await ok(preparer, "document.review", { documentId, decision: "approved" });
  expect((await upload(preparer, { applicationId: filings.first2025, category: "Prepared return" }, pdf(`return ${filings.first2025}`))).status).toBe(201);
  await ok(preparer, "filing.status", { filingId: filings.first2025, status: "Ready for Quality Review" });

  const unexplained = await workflow(first, "filing.confirm-information", { filingId: filings.first2025, information: information(details.moved), expectedRevision: 1 });
  expect(unexplained.status).toBeGreaterThanOrEqual(400);
  await ok(first, "filing.confirm-information", { filingId: filings.first2025, information: information(details.moved), reason: "Moved during the year.", expectedRevision: 1 });

  const status = await database.query<{ status: string }>("SELECT status FROM applications WHERE id=$1", [filings.first2025]);
  expect(status.rows[0].status).toBe("Needs Preparation Changes");
  const info = (await read(preparer, filings.first2025)).body.information;
  expect(info.revision).toBe(2);
  expect(info.history.map((item: { revision: number }) => item.revision).sort()).toEqual([1, 2]);
  expect((await reveal(preparer, filings.first2025, "address", 1)).status).toBe(409);
  expect((await reveal(preparer, filings.first2025, "address", 2)).body.value).toBe(details.moved.address);
  // The earlier year is untouched.
  expect((await reveal(preparer, filings.first2024, "address", 1)).body.value).toBe(details.first2024.address);
});

test("reassignment, revocation and suspension take effect immediately", async () => {
  await ok(admin, "filing.assign", { filingId: filings.first2025, preparerEmail: other.email, reviewerEmail: reviewer.email });
  expect((await read(preparer, filings.first2025)).status).toBe(404);
  expect((await reveal(preparer, filings.first2025, "phone", 2)).status).toBeGreaterThanOrEqual(403);
  expect((await reveal(other, filings.first2025, "phone", 2)).body.value).toBe(details.moved.phone);

  await ok(admin, "staff.revoke-sessions", { id: await userId(preparer) });
  expect((await read(preparer, filings.first2024)).status).toBe(401);
  expect((await reveal(preparer, filings.first2024, "phone", 1)).status).toBe(401);

  await ok(superAdmin, "staff.update", { id: await userId(other), role: "tax_preparer", isActive: false });
  expect((await read(other, filings.first2025)).status).toBe(401);
  expect((await reveal(other, filings.first2025, "phone", 2)).status).toBe(401);
});

test("only administrators see operational health, without credentials or customer data", async () => {
  expect((await api(reviewer, "/api/operations")).status).toBe(403);
  expect((await api(first, "/api/operations")).status).toBe(403);
  const view = await api(admin, "/api/operations");
  expect(view.status).toBe(200);
  expect(view.body.productionReady).toBe(false);
  expect(view.body.health).toMatchObject({ database: { connected: true }, migrations: { current: true }, storage: { available: true, kind: "s3" }, scanner: { reachable: true } });
  const text = JSON.stringify(view.body);
  for (const value of [process.env.S3_TEST_SECRET_ACCESS_KEY!, process.env.S3_TEST_ACCESS_KEY_ID!, "postgres://", "postgresql://", "@synthetic.protaxfiler.test", password]) {
    expect(text.includes(value), "operations view discloses a private value").toBe(false);
  }
  hasNoSecrets(view.body, "operations view");

  await admin.page.goto("/operations");
  await expect(admin.page.getByText("Production readiness is blocked.", { exact: false })).toBeVisible();
  await expect(admin.page.getByText("Connected", { exact: true })).toBeVisible();
  await expectAccessible(admin.page, "operational health");
  await admin.page.screenshot({ path: screenshot("operational-health"), fullPage: true });
});

test("administrators see alerts and backup history, and recovery resolves them", async () => {
  test.setTimeout(600_000);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-alerts-"));
  const config = path.join(directory, "schedule.json");
  fs.writeFileSync(config, JSON.stringify({
    intervalMinutes: 240, graceMinutes: 30, retries: 0, outputDirectory: path.join(directory, "backups"),
    secondaryDirectory: path.join(directory, "secondary"), stateDirectory: path.join(directory, "state"),
    // No keyring exists here, so the scheduled backup fails.
    keyring: path.join(directory, "keyring.json"),
  }));
  const run = (args: string[], extra: Record<string, string> = {}) => {
    try {
      execFileSync(process.execPath, ["scripts/backup-scheduler.mjs", ...args, "--config", config, "--test"], {
        stdio: "pipe", env: { ...process.env, ENABLE_LOCAL_WORKFLOWS: "true", DOCUMENT_STORAGE: "s3",
          PROTAXFILER_CLAMD_ADDRESS: process.env.CLAMD_TEST_ADDRESS!, PROTAXFILER_SIGNATURE_MAX_AGE_HOURS: "100000", ...extra },
      });
    } catch (error) {
      // A failed backup is reported through the exit code.
      if (args[0] !== "once") throw error;
    }
  };
  await database.query("DELETE FROM operational_alerts");
  await database.query("DELETE FROM backup_jobs");
  run(["once", "--force"]);
  run(["monitor"], { PROTAXFILER_CLAMD_ADDRESS: "127.0.0.1:1" });

  await admin.page.goto("/operations");
  const open = admin.page.getByRole("list", { name: "Open alerts" });
  await expect(open.getByText("The last scheduled backup failed")).toBeVisible();
  await expect(open.getByText("Malware scanner is unavailable")).toBeVisible();
  await expect(admin.page.getByRole("list", { name: "Backup history" }).getByRole("listitem")).toHaveCount(1);
  await expectAccessible(admin.page, "alerts and backup history");
  await admin.page.screenshot({ path: screenshot("operational-alerts"), fullPage: true });
  await admin.page.goto("/notifications");
  await expect(admin.page.getByText("Malware scanner is unavailable").first()).toBeVisible();

  // Fixture: the next scheduled backup succeeds, and the scanner answers again.
  await database.query("INSERT INTO backup_jobs(id,status,attempts,finished_at,secondary_status) VALUES(gen_random_uuid(),'succeeded',1,now(),'verified')");
  run(["monitor"]);
  await admin.page.goto("/operations");
  await expect(admin.page.getByText("The last scheduled backup failed")).toBeHidden();
  await admin.page.getByText(/^Resolved alerts/).click();
  const resolved = admin.page.getByRole("list", { name: "Resolved alerts" });
  await expect(resolved.getByText("Malware scanner is unavailable")).toBeVisible();
  await expect(resolved.getByText("The last scheduled backup failed")).toBeVisible();
  for (const who of [preparer, first]) expect((await api(who, "/api/operations")).status).toBeGreaterThanOrEqual(401);
  fs.rmSync(directory, { recursive: true, force: true });
});

/** A forwarder that can be taken down, so outages never touch the shared services. */
async function outageProxy(host: string, port: number) {
  const sockets = new Set<net.Socket>();
  let down = false;
  const proxy = net.createServer((client) => {
    if (down) return void client.destroy();
    const upstream = net.connect(port, host);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => { sockets.delete(socket); client.destroy(); upstream.destroy(); });
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return {
    port: (proxy.address() as net.AddressInfo).port,
    set(value: "up" | "down") {
      down = value === "down";
      if (down) for (const socket of sockets) socket.destroy();
    },
    close() {
      for (const socket of sockets) socket.destroy();
      proxy.close();
    },
  };
}

test("database, storage and scanner outages fail closed and recover without a restart", async () => {
  test.setTimeout(600_000);
  const databaseUrl = new URL(process.env.DATABASE_TEST_URL!);
  const storageUrl = new URL(process.env.S3_ENDPOINT!);
  const [scannerHost, scannerPort] = process.env.CLAMD_TEST_ADDRESS!.split(":");
  const databaseProxy = await outageProxy(databaseUrl.hostname, Number(databaseUrl.port || 5432));
  const storageProxy = await outageProxy(storageUrl.hostname, Number(storageUrl.port));
  const scannerProxy = await outageProxy(scannerHost, Number(scannerPort));
  databaseUrl.hostname = "127.0.0.1";
  databaseUrl.port = String(databaseProxy.port);

  // A page left open on the old process reloads itself when the new one answers, which can cancel a navigation.
  await first.page.goto("about:blank");
  await admin.page.goto("about:blank");
  await stopApplication(server);
  server = await startApplication({
    DATABASE_URL: databaseUrl.toString(),
    S3_ENDPOINT: `http://127.0.0.1:${storageProxy.port}`,
    PROTAXFILER_CLAMD_ADDRESS: `127.0.0.1:${scannerProxy.port}`,
  });
  const health = async (query = "") => {
    const response = await fetch(`http://localhost:3101/api/health${query}`);
    return { status: response.status, body: await response.json() };
  };
  const documents = async () => (await database.query<{ n: number }>("SELECT count(*)::int AS n FROM documents WHERE application_id=$1", [filings.first2024])).rows[0].n;
  const attempt = () => upload(first, { applicationId: filings.first2024, category: "1099" }, pdf(`outage ${Math.random()}`));

  try {
    await first.page.goto("/dashboard");
    await admin.page.goto("/operations");
    expect((await health("?readiness=1")).body.checks).toMatchObject({ databaseConnectivity: true, documentStorage: true, malwareScanner: true });
    expect(await download(first, documentId)).toBe(200);
    const before = await documents();

    scannerProxy.set("down");
    let readiness = await health("?readiness=1");
    expect(readiness.status).toBe(503);
    expect(readiness.body.checks).toMatchObject({ malwareScanner: false, documentStorage: true, databaseConnectivity: true });
    expect((await attempt()).status).toBeGreaterThanOrEqual(400);
    expect(await documents(), "an unscanned file must not be recorded").toBe(before);
    scannerProxy.set("up");

    storageProxy.set("down");
    readiness = await health("?readiness=1");
    expect(readiness.status).toBe(503);
    expect(readiness.body.checks).toMatchObject({ documentStorage: false, malwareScanner: true });
    expect(await download(first, documentId)).toBeGreaterThanOrEqual(400);
    expect((await attempt()).status).toBeGreaterThanOrEqual(400);
    expect(await documents()).toBe(before);
    await admin.page.goto("/operations");
    await expect(admin.page.getByText("Unavailable", { exact: true })).toBeVisible();
    await admin.page.screenshot({ path: screenshot("operational-health-outage"), fullPage: true });
    storageProxy.set("up");
    await admin.page.getByRole("button", { name: "Check again" }).click();
    await expect(admin.page.getByText("Unavailable", { exact: true })).toHaveCount(0);

    databaseProxy.set("down");
    const lost = await health();
    expect(lost.status).toBe(503);
    expect(lost.body).toEqual({ status: "unhealthy", database: "unavailable" });
    expect((await read(first, filings.first2024)).status).toBeGreaterThanOrEqual(400);
    expect((await api(admin, "/api/operations")).status).toBeGreaterThanOrEqual(500);
    databaseProxy.set("up");

    await expect.poll(async () => (await health()).status, { timeout: 30_000 }).toBe(200);
    expect((await read(first, filings.first2024)).status).toBe(200);
    expect(await download(first, documentId)).toBe(200);
    expect((await attempt()).status).toBe(201);
    expect(await documents()).toBe(before + 1);
  } finally {
    databaseProxy.close();
    storageProxy.close();
    scannerProxy.close();
  }
});
