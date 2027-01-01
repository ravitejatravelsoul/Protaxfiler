// Rehearses a release and a disaster on installations of their own: the previous release is
// installed and used, upgraded, rolled back and upgraded again; then it is destroyed and
// replaced from its backup; then the replacement is served over HTTPS.
// Run `npm run rehearsal:prepare` first. Synthetic data only.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import http from "node:http";
import path from "node:path";
import tls from "node:tls";
import { chromium, expect, test, type Browser } from "@playwright/test";
import { directory, projects } from "../../infra/staging/rehearsal.mjs";
import { api, password, signIn, unlockFinancialActions, workflow, type Person } from "../e2e/postgres-helpers";
import { address, compose, count, emailLink, enrollCustomer, inbox, journey, latestDocument, mailFetch, openFiling, pdf, register, sql, stack, up, upload, userId } from "./support";

const ports = { app: 3201, mail: 8226, https: 3444, http: 3481 };
const base = `http://localhost:${ports.app}`;
const host = "staging.protaxfiler.test";
const secure = `https://${host}:${ports.https}`;
const slashes = (file: string) => file.replaceAll("\\", "/");
const previous = path.join(directory, "previous");
const escrow = path.join(directory, "escrow");
const current = ["infra/staging/compose.yml"];
const schedule = "/app/infra/staging/schedule.json";
const settings = { PTF_PORT: String(ports.app), PTF_MAIL_PORT: String(ports.mail), PTF_HTTPS_PORT: String(ports.https), PTF_HTTP_PORT: String(ports.http) };
test.use({ baseURL: base });

type People = Awaited<ReturnType<typeof journey>>;
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const note = (type: string, value: unknown) => {
  test.info().annotations.push({ type, description: JSON.stringify(value) });
  console.log(`${type}: ${JSON.stringify(value)}`);
};
function updateEnvironment(file: string, values: Record<string, string>, remove: string[] = []) {
  const target = path.join(previous, "infra/staging/secrets", file);
  const current = Object.fromEntries(fs.readFileSync(target, "utf8").split("\n").filter(Boolean)
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  for (const name of remove) delete current[name];
  Object.assign(current, values);
  fs.writeFileSync(target, `${Object.entries(current).map(([name, value]) => `${name}=${value}`).join("\n")}\n`, { mode: 0o600 });
}
function prepareUpgradeSecrets() {
  const initial = Object.fromEntries(fs.readFileSync(path.join(previous, "infra/staging/secrets/init.env"), "utf8").split("\n").filter(Boolean)
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  const backupPassword = randomBytes(32).toString("base64url");
  const allowed = "owner@staging.protaxfiler.test,preparer@synthetic.protaxfiler.test,reviewer@synthetic.protaxfiler.test,casey@synthetic.protaxfiler.test,robin@synthetic.protaxfiler.test,taylor@synthetic.protaxfiler.test";
  const dbUrl = (role: string, password: string) => `postgresql://${role}:${encodeURIComponent(password)}@postgres:5432/protaxfiler`;
  updateEnvironment("init.env", { BACKUP_DB_PASSWORD: backupPassword, PROTAXFILER_DATABASE_MODE: "local", STAGING_ALLOWED_EMAILS: allowed });
  updateEnvironment("app.env", { STAGING_ALLOWED_EMAILS: allowed });
  updateEnvironment("operations.env", {
    PROTAXFILER_DATABASE_MODE: "local",
    DATABASE_OPERATIONS_URL: dbUrl("protaxfiler_ops", initial.OPS_DB_PASSWORD),
    DATABASE_BACKUP_URL: dbUrl("protaxfiler_backup", backupPassword),
  }, ["DATABASE_MIGRATION_URL"]);
}

// What must be identical before and after. Sessions, mail, audit and monitoring records move on.
const tables = ["users", "profiles", "applications", "application_events", "application_household", "filing_information", "documents", "document_requests",
  "return_reviews", "preparation_tasks", "application_messages", "invoices", "invoice_entries", "referrals", "referral_ledger", "referral_campaigns",
  "support_requests", "support_messages", "mfa_recovery_codes", "user_notifications"];
function snapshot() {
  const rows = Object.fromEntries(tables.map((table) => {
    const excluded = table === "invoices" ? "ARRAY['invoice_number','issue_date','due_date']::text[]"
      : table === "referral_campaigns" ? "ARRAY['starts_on','ends_on']::text[]" : "ARRAY[]::text[]";
    const row = `(to_jsonb(t)-${excluded})`;
    return [table, sql(
      `SELECT count(*)||':'||COALESCE(md5(string_agg(${row}::text,'|' ORDER BY ${row}::text)),'-') FROM ${table} t${table === "user_notifications" ? " WHERE category<>'security'" : ""}`)];
  }));
  // The authenticator itself, without the counter each sign-in advances.
  rows.mfa_credentials = sql("SELECT md5(string_agg(user_id||secret_ciphertext||COALESCE(enabled_at::text,''),'|' ORDER BY user_id)) FROM mfa_credentials");
  rows.balances = sql("SELECT string_agg(i.customer_id||'='||t.total,',' ORDER BY i.customer_id,i.id) FROM invoices i JOIN (SELECT invoice_id,sum(amount_cents) AS total FROM invoice_entries GROUP BY 1) t ON t.invoice_id=i.id");
  rows.credit = sql("SELECT COALESCE(sum(amount_cents),0) FROM referral_ledger");
  return rows;
}
const version = () => count("SELECT max(version) FROM schema_migrations");
const latestMigrationVersion = Math.max(...fs.readdirSync("postgres/migrations")
  .filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(file))
  .map((file) => Number(file.slice(0, 4))));
const release = () => compose(["ps", "-a", "--format", "{{.Service}} {{.Image}}"]).split("\n").filter(Boolean).map((line) => line.split(" "));
const readiness = async () => (await (await fetch(`${stack.base}/api/health?readiness=1`)).json()) as { status: string; checks: Record<string, boolean> };
const node = (service: string, code: string, ...args: string[]) => compose(["exec", "-T", service, "node", "-e", code, ...args]).trim();
const backup = () => {
  const lines = compose(["exec", "-T", "scheduler", "node", "scripts/backup-scheduler.mjs", "once", "--force", "--config", schedule]).trim().split("\n").map((line) => JSON.parse(line));
  expect(lines[0]).toMatchObject({ outcome: "succeeded", secondary: "verified" });
  return lines[0].backup as string;
};
const recovery = (args: string[]) => compose(["--profile", "recovery", "run", "--rm", "-T", "--no-deps", "recovery", ...args]);

/** Every stored document, read back through the application by its owner. */
async function documentsMatch(people: People) {
  let checked = 0;
  for (const who of [people.casey, people.robin]) {
    for (const row of sql(`SELECT id||' '||sha256 FROM documents WHERE customer_id='${userId(who.email)}' AND status='approved' OR customer_id='${userId(who.email)}' AND category<>'Prepared return'`).split("\n").filter(Boolean)) {
      const [id, digest] = row.split(" ");
      const received = await who.page.evaluate(async (documentId) => {
        const response = await fetch(`/api/documents/${documentId}`);
        const hash = await crypto.subtle.digest("SHA-256", await response.arrayBuffer());
        return { status: response.status, digest: [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("") };
      }, id);
      expect(received).toEqual({ status: 200, digest });
      checked += 1;
    }
  }
  expect(checked).toBeGreaterThanOrEqual(4);
  return checked;
}

const invoice = async (people: People, description: string, amountCents = 500, financialStepUp = true) => {
  if (financialStepUp) await unlockFinancialActions(people.owner);
  expect((await workflow(people.owner, "invoice.create",
    { requestId: randomUUID(), customerId: userId(people.robin.email), description, amountCents })).status).toBeLessThan(300);
};
const invoiceMail = async (people: People) => (await inbox(people.robin.email, "New invoice")).length;
const idle = async (browser: Browser) => { for (const context of browser.contexts()) for (const page of context.pages()) await page.goto("about:blank"); };

/** The runbook's release steps: backup, stop writers, change the image, start, wait for health. */
async function switchRelease(browser: Browser, people: People, image: "local" | "previous", label: string) {
  backup();
  compose(["stop", "worker"]);
  const already = await invoiceMail(people);
  const runningImage = Object.fromEntries(release()).app;
  const financialStepUp = runningImage === "protaxfiler-staging:local";
  const canCreateInvoice = financialStepUp || version() < 22;
  await people.owner.page.goto("/admin");
  if (canCreateInvoice) {
    await invoice(people, `Queued before ${label}`, 500, financialStepUp);
  } else {
    const invoicesBefore = count("SELECT count(*) FROM invoices");
    const response = await workflow(people.owner, "invoice.create", {
      requestId: randomUUID(), customerId: userId(people.robin.email), description: `Blocked invoice ${label}`, amountCents: 500,
    });
    expect(response.status).toBe(403);
    expect(count("SELECT count(*) FROM invoices")).toBe(invoicesBefore);
  }
  const before = snapshot();
  await idle(browser);
  compose(["stop", "app", "worker", "scheduler", "monitor"]);
  stack.files = current;
  // Backups and monitoring stay on the newer release: the older one refuses to back up its schema.
  stack.env = { ...stack.env, PTF_IMAGE: `protaxfiler-staging:${image}`, PTF_OPERATIONS_IMAGE: "protaxfiler-staging:local" };
  const started = Date.now();
  up();
  const seconds = Math.round((Date.now() - started) / 1000);
  const images = Object.fromEntries(release());
  expect(images).toMatchObject({ app: `protaxfiler-staging:${image}`, worker: `protaxfiler-staging:${image}`, scheduler: "protaxfiler-staging:local", monitor: "protaxfiler-staging:local" });
  expect(snapshot()).toEqual(before);
  // The message queued under the other release is delivered by this one, once.
  await expect.poll(() => invoiceMail(people), { timeout: 90_000 }).toBe(already + Number(canCreateInvoice));
  expect(count("SELECT count(*) FROM email_outbox WHERE status IN ('pending','sending','failed') AND attempts>0")).toBe(0);
  // Sessions carry over, and new sign-ins with an authenticator work.
  await people.casey.page.goto("/dashboard");
  await expect(people.casey.page).toHaveURL(/\/dashboard$/);
  await people.robin.page.goto("/dashboard");
  await signIn(people.preparer, "totp");
  await expect(people.preparer.page).toHaveURL(/\/workspace$/);
  const documents = await documentsMatch(people);
  await people.owner.page.goto("/admin");
  note(label, { schema: version(), startSeconds: seconds, documents, tables: Object.keys(before).length, differences: 0 });
}

/** One of everything each role does, on screen, against whatever installation is running. */
async function everyoneWorks(people: People, label: string, financialStepUp: boolean) {
  const { owner, preparer, reviewer, casey, robin, filing } = people;
  await casey.page.goto("/filing-review");
  await expect(casey.page.getByText("Version 1 · Review receipt recorded")).toBeVisible();
  await casey.page.goto("/payments");
  await expect(casey.page.getByRole("listitem", { name: "Invoice Preparation service" })).toContainText("Balance $175.00");
  await casey.page.goto("/referrals");
  await expect(casey.page.getByTestId("credit-earned")).toHaveText("$25.00");
  await expect(casey.page.getByTestId("credit-redeemed")).toHaveText("$25.00");
  await expect(casey.page.getByTestId("credit-balance")).toHaveText("$0.00");
  await casey.page.goto("/help");
  await expect(casey.page.getByText(/Synthetic question/).first()).toBeVisible();
  // Another customer's file stays private.
  expect((await api(robin, `/api/workflows?resource=application&applicationId=${filing}`)).status).toBeGreaterThanOrEqual(403);

  for (const staff of [preparer, reviewer]) await openFiling(staff, filing);
  const uploaded = await upload(robin, people.robinFiling, "Other supporting document", pdf(`${label} ${Date.now()}`));
  expect(uploaded.status, uploaded.body.error).toBe(201);
  await openFiling(preparer, people.robinFiling);
  expect((await workflow(preparer, "message.create", { filingId: people.robinFiling, message: `Synthetic ${label}`, internal: false })).status).toBeLessThan(300);

  await owner.page.goto("/operations");
  await expect(owner.page.getByRole("list", { name: "Delivery history" })).toBeVisible();
  const before = await invoiceMail(people);
  await owner.page.goto("/admin");
  if (financialStepUp) {
    await invoice(people, `After ${label}`, 500);
    await expect.poll(() => invoiceMail(people), { timeout: 60_000 }).toBe(before + 1);
  } else {
    const invoicesBefore = count("SELECT count(*) FROM invoices");
    const response = await workflow(owner, "invoice.create", {
      requestId: randomUUID(), customerId: userId(robin.email), description: `Blocked invoice ${label}`, amountCents: 500,
    });
    expect(response.status).toBe(403);
    expect(count("SELECT count(*) FROM invoices")).toBe(invoicesBefore);
    expect(await invoiceMail(people)).toBe(before);
  }
}

test("a release, a rollback, a lost installation and HTTPS", async ({ browser }) => {
  test.setTimeout(2_700_000);
  const development = () => { try { return execFileSync("docker", ["inspect", "-f", "{{.Id}} {{.State.StartedAt}}", "postgres-postgres-1"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return "absent"; } };
  const untouched = development();
  let people!: People;

  await test.step("the previous release is installed from its own files and used", async () => {
    execFileSync(process.execPath, ["infra/staging/configure.mjs"], { cwd: previous });
    const secrets = path.join(previous, "infra/staging/secrets");
    for (const name of fs.readdirSync(secrets).filter((item) => item.endsWith(".env"))) {
      const file = path.join(secrets, name);
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("http://localhost:3200", base));
    }
    // Its own ports, so that it can run beside another installation.
    const override = path.join(directory, "ports.yml");
    const image = "protaxfiler-staging:previous";
    fs.writeFileSync(override, `services:\n${["init", "worker", "scheduler", "monitor", "recovery"].map((name) => `  ${name}: { image: "${image}" }\n`).join("")}`
      + `  app: { image: "${image}", ports: !override ["127.0.0.1:${ports.app}:3000"] }\n  mail: { ports: !override ["127.0.0.1:${ports.mail}:8025"] }\n`);
    Object.assign(stack, {
      base, mailApi: `http://127.0.0.1:${ports.mail}/api/v1`, project: projects[0], secrets: slashes(secrets),
      files: [slashes(path.join(previous, "infra/staging/compose.yml")), slashes(override)], env: { ...settings, PTF_SECRETS: slashes(secrets) },
    });
    up();
    expect(version()).toBe(18);
    people = await journey(browser, { legacyRelease: true });
    note("resources", execFileSync("docker", ["stats", "--no-stream", "--format", "{{.Name}} {{.CPUPerc}} {{.MemUsage}}"], { encoding: "utf8" })
      .split("\n").filter((line) => line.startsWith(projects[0])).map((line) => line.replace(`${projects[0]}-`, "").replace(/ \/ .*/, "")));
  });

  await test.step("upgrade to this release", async () => {
    prepareUpgradeSecrets();
    await switchRelease(browser, people, "local", "upgrade");
    expect(version()).toBe(latestMigrationVersion);
    expect((await readiness()).checks.migrationsCurrent).toBe(true);
    await everyoneWorksSoFar(people, "upgrade", true);
    await expect.poll(() => sql("SELECT service FROM service_heartbeats WHERE service='application'"), { timeout: 60_000 }).toBe("application");
  });

  await test.step("roll back to the previous image on the newer schema", async () => {
    await switchRelease(browser, people, "previous", "rollback");
    // Migrations only go forward. The older release works on the newer schema and says it is not current.
    expect(version()).toBe(latestMigrationVersion);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    expect((await readiness()).checks.migrationsCurrent).toBe(false);
    await everyoneWorksSoFar(people, "rollback", false);
    backup();
  });

  await test.step("upgrade again", async () => {
    await switchRelease(browser, people, "local", "second upgrade");
    expect((await readiness()).checks.migrationsCurrent).toBe(true);
  });

  let saved!: ReturnType<typeof snapshot>;
  let backupName = "";
  let lostAt = 0;
  const oldCookies = await people.casey.page.context().cookies();
  await test.step("a backup and its keys leave the installation, which is then destroyed", async () => {
    await signIn(people.casey, "totp");
    await expect(people.casey.page).toHaveURL(/\/dashboard$/);
    saved = snapshot();
    backupName = path.posix.basename(backup());
    expect(snapshot()).toEqual(saved);
    await invoice(people, "Written after the last backup");

    recovery(["node", "scripts/backup.mjs", "keys", "--out", "/var/ptf/keys/recovery.key"]);
    recovery(["node", "scripts/backup.mjs", "key-bundle", "--out", "/var/ptf/keys/bundle.sealed", "--recovery-key-file", "/var/ptf/keys/recovery.key"]);
    fs.mkdirSync(escrow, { recursive: true });
    // Two separate files, as two custodians would hold them.
    for (const [name, area] of [["backup", `backups/${backupName}`], ["keys", "keys"]]) {
      const archive = execFileSync("docker", ["compose", "-p", stack.project, ...stack.files.flatMap((file) => ["-f", file]), "--profile", "recovery",
        "run", "--rm", "-T", "--no-deps", "recovery", "tar", "-cf", "-", "-C", "/var/ptf", area], { env: { ...process.env, ...stack.env }, maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
      fs.writeFileSync(path.join(escrow, `${name}.tar`), archive, { mode: 0o600 });
    }
    await idle(browser);
    lostAt = Date.now();
    compose(["--profile", "recovery", "down", "-v", "--remove-orphans"]);
    fs.rmSync(path.join(previous, "infra/staging/secrets"), { recursive: true });
    expect(execFileSync("docker", ["volume", "ls", "-q", "--filter", `label=com.docker.compose.project=${projects[0]}`], { encoding: "utf8" }).trim()).toBe("");
  });

  await test.step("a replacement with new credentials is restored from the backup and takes over", async () => {
    const secrets = path.join(directory, "replacement-secrets");
    const configure = (args: string[], input?: string) => execFileSync(process.execPath, ["infra/staging/configure.mjs", ...args, "--directory", secrets], { encoding: "utf8", input });
    configure(["--replacement", "alpha", "--base-url", base]);
    Object.assign(stack, { project: projects[1], secrets: slashes(secrets), files: current, database: "protaxfiler_restore_alpha",
      env: { ...settings, PTF_SECRETS: slashes(secrets), PTF_IMAGE: "protaxfiler-staging:local" } });
    compose(["up", "-d", "--wait", "postgres", "storage-gateway"]);
    // Nothing can start on an empty replacement by mistake.
    expect(() => compose(["run", "--rm", "-T", "init"])).toThrow();
    compose(["run", "--rm", "-T", "init", "node", "infra/staging/init.mjs", "--prepare"]);
    for (const name of ["backup", "keys"]) {
      execFileSync("docker", ["compose", "-p", stack.project, "-f", current[0], "--profile", "recovery", "run", "--rm", "-T", "--no-deps", "recovery", "tar", "-xf", "-", "-C", "/var/ptf"],
        { env: { ...process.env, ...stack.env }, input: fs.readFileSync(path.join(escrow, `${name}.tar`)), stdio: ["pipe", "ignore", "pipe"] });
    }
    const restore = (dataDirectory: string, extra: string[] = []) => recovery(["node", "scripts/restore.mjs", "--backup", `/var/ptf/backups/${backupName}`,
      "--keyring", "/var/ptf/keys/keyring.json", "--key-bundle", "/var/ptf/keys/bundle.sealed", "--recovery-key-file", "/var/ptf/keys/recovery.key",
      "--data-dir", dataDirectory, "--target-database", stack.database, ...extra]);
    const output = restore("/var/ptf/data/restored");
    const report = JSON.parse(output.slice(output.indexOf("{")));
    expect(report).toMatchObject({ result: "restored", migrationVersion: latestMigrationVersion, reconciliation: { differences: 0 } });

    const key = recovery(["node", "-e", "process.stdout.write(require('fs').readFileSync('/var/ptf/data/restored/mfa.encryption-key').toString('base64url'))"]).trim();
    expect(configure(["--activate"], key)).not.toContain(key);
    compose(["restart", "storage"]);
    up();
    note("recovery", { secondsFromLossToHealthy: Math.round((Date.now() - lostAt) / 1000), restoreSeconds: report.seconds.total, tables: report.reconciliation.tables,
      rows: report.reconciliation.rows, documents: report.documentsVerified, differences: report.reconciliation.differences });

    const restored = snapshot();
    expect(restored).toEqual(saved);
    // What was written after the backup is gone. That is the recovery point, not a fault.
    expect(count("SELECT count(*) FROM invoices WHERE description='Written after the last backup'")).toBe(0);
    // Live now, so it can no longer be a restore target, even on request.
    expect(() => restore("/var/ptf/data/again", ["--reset-target"])).toThrow(/database in use/);
  });

  await test.step("everyone signs in to the replacement and carries on", async () => {
    await people.casey.page.context().clearCookies();
    await people.casey.page.context().addCookies(oldCookies);
    await people.casey.page.goto("/login");
    expect((await api(people.casey, "/api/workflows?resource=referrals")).status, "a session from before the loss").toBe(401);
    // Nothing that was sent or queued before the loss is sent by the replacement.
    const mail = (await (await mailFetch(`${stack.mailApi}/messages?limit=500`)).json()) as { messages: Array<{ Subject: string }> };
    expect(mail.messages.filter((item) => !/Recovered|Malware|Backup|backup|reconciliation|heartbeat|stopped|answering/.test(item.Subject))).toEqual([]);
    const homes: Array<[Person, RegExp]> = [[people.casey, /\/dashboard$/], [people.robin, /\/dashboard$/], [people.preparer, /\/workspace$/], [people.reviewer, /\/workspace$/], [people.owner, /\/admin$/]];
    for (const [who, home] of homes) {
      await signIn(who, "totp");
      await expect(who.page).toHaveURL(home);
    }
    note("replacement", { documents: await documentsMatch(people) });
    await everyoneWorks(people, "replacement", true);
    await people.casey.page.goto("/dashboard");
    await people.casey.page.screenshot({ path: "docs/review/screenshots/rehearsal-restored-dashboard.png" });
    backup();
    const comparison = JSON.parse(compose(["exec", "-T", "scheduler", "node", "scripts/reconcile-documents.mjs"]));
    expect(comparison).toMatchObject({ missing: [], corrupted: [], onOtherAdapter: 0 });
    expect(comparison.verified).toBe(comparison.records);
    expect(development()).toBe(untouched);
  });

  await test.step("the replacement is served over HTTPS only", async () => {
    await idle(browser);
    stack.files = [...current, "infra/staging/https.yml"];
    stack.base = secure;
    up();
    const published = compose(["ps", "--format", "{{.Service}} {{.Ports}}"]).split("\n").filter((line) => line.includes("->"));
    expect(published.map((line) => line.split(" ")[0]).sort()).toEqual(["edge", "mail"]);
    for (const line of published) for (const address of line.match(/\S+->/g)!) expect(address).toMatch(/^127\.0\.0\.1:/);
    await expect(fetch(base)).rejects.toThrow();
  });

  const authority = () => compose(["exec", "-T", "edge", "cat", "/data/caddy/pki/authorities/local/root.crt"]);
  type Answer = { status: number; headers: http.IncomingHttpHeaders; body: string };
  function request(target: string, options: { method?: string; headers?: Record<string, string>; body?: string; ca?: string } = {}): Promise<Answer> {
    const url = new URL(target);
    return new Promise((resolve, reject) => {
      const client = url.protocol === "https:" ? https : http;
      const sent = client.request({ host: "127.0.0.1", port: url.port, path: url.pathname + url.search, method: options.method ?? "GET", servername: url.hostname, ca: options.ca, agent: false,
        headers: { Host: url.host, ...(options.body ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(options.body)) } : {}), ...options.headers } }, (response) => {
        const parts: Buffer[] = [];
        response.on("data", (part) => parts.push(part));
        response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(parts).toString() }));
      });
      sent.on("error", reject);
      sent.end(options.body);
    });
  }

  await test.step("certificate, redirect, headers and origin checks", async () => {
    const ca = authority();
    const health = await request(`${secure}/api/health`, { ca });
    expect(health.status).toBe(200);
    expect(health.headers).toMatchObject({ "strict-transport-security": "max-age=86400", "x-content-type-options": "nosniff", "x-frame-options": "DENY" });
    expect(health.headers.server ?? health.headers["x-powered-by"]).toBeUndefined();
    await expect(request(`${secure}/api/health`), "an unknown authority").rejects.toThrow(/certificate/);
    await expect(request(`https://other.protaxfiler.test:${ports.https}/`, { ca }), "an unknown name").rejects.toThrow();
    await expect(new Promise((resolve, reject) => tls.connect({ host: "127.0.0.1", port: ports.https, servername: host, ca, minVersion: "TLSv1.1", maxVersion: "TLSv1.1", ciphers: "DEFAULT@SECLEVEL=0" }, () => resolve("connected")).on("error", reject)), "TLS 1.1").rejects.toThrow();
    const plain = await request(`http://${host}:${ports.http}/login?next=/payments`);
    expect([plain.status, plain.headers.location]).toEqual([308, `${secure}/login?next=/payments`]);

    // Protected resources need a session, whatever the headers claim.
    const spoofed = { "X-Forwarded-Host": "attacker.example", "X-Forwarded-Proto": "http", "X-Forwarded-For": "10.0.0.1", Forwarded: "host=attacker.example" };
    for (const target of ["/api/workflows?resource=referrals", "/api/operations", `/api/documents/${latestDocument(people.filing)}`, "/api/security"]) {
      expect((await request(secure + target, { ca, headers: spoofed })).status, target).toBe(401);
    }
    const page = await request(`${secure}/dashboard`, { ca, headers: spoofed });
    expect(`${page.headers.location ?? ""}${page.body}`).not.toMatch(/attacker\.example|app:3000/);

    // Only this site's own pages may change anything, including signing in.
    const login = JSON.stringify({ email: people.robin.email, password });
    for (const origin of [undefined, "https://attacker.example", `http://${host}:${ports.https}`, `https://${host}`, "null"]) {
      for (const target of ["/api/auth", "/api/register", "/api/workflows", "/api/password-reset", "/api/documents"]) {
        const answer = await request(secure + target, { ca, method: "POST", body: login, headers: { ...spoofed, ...(origin ? { Origin: origin } : {}) } });
        expect(answer.status, `${target} from ${origin}`).toBe(403);
      }
    }
    expect((await request(`${secure}/api/auth`, { ca, method: "POST", body: login, headers: { Origin: secure } })).status).not.toBe(403);

    // A client cannot escape the per-address limit by naming other addresses.
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 12; attempt += 1) {
      statuses.push((await request(`${secure}/api/workflows`, { ca, method: "POST", headers: { Origin: secure, "X-Forwarded-For": `198.51.100.${attempt}` },
        body: JSON.stringify({ action: "lead.create", data: { name: "Synthetic Visitor", email: `visitor${attempt}@synthetic.protaxfiler.test`, message: "Synthetic question." } }) })).status);
    }
    expect(statuses.filter((status) => status < 300)).toHaveLength(10);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  await test.step("secure cookies and email links in the browser", async () => {
    const remote = await chromium.launch({ args: [`--host-resolver-rules=MAP ${host} 127.0.0.1`] });
    try {
      const visitor = async (email: string): Promise<Person> => {
        const context = await remote.newContext({ baseURL: secure, ignoreHTTPSErrors: true });
        context.on("dialog", (dialog) => void dialog.accept());
        return { email, password, page: await context.newPage(), secret: "", recoveryCodes: [], lastStep: 0 };
      };
      const taylor = await visitor(address("taylor"));
      await register(taylor, "Taylor");
      const link = await emailLink(taylor.email, "Verify your email");
      expect(new URL(link).origin).toBe(secure);
      await taylor.page.goto(link);
      await expect(taylor.page).toHaveURL(`${secure}/login?verified=1`);
      await signIn(taylor);
      await expect(taylor.page).toHaveURL(`${secure}/dashboard`);
      await enrollCustomer(taylor);
      const [cookie, ...others] = await taylor.page.context().cookies();
      expect(others).toEqual([]);
      expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: "Strict", domain: host, path: "/" });

      // The people from before the loss, through the new address.
      const moved = {} as Record<"casey" | "owner" | "preparer", Person>;
      for (const [name, home] of [["casey", "/dashboard"], ["preparer", "/workspace"], ["owner", "/admin"]] as const) {
        const who = await visitor(people[name].email);
        moved[name] = Object.assign(who, { password: people[name].password, secret: people[name].secret, lastStep: people[name].lastStep });
        await signIn(who, "totp");
        await expect(who.page).toHaveURL(secure + home);
      }
      const id = latestDocument(people.filing);
      const file = await moved.casey.page.evaluate(async (documentId) => {
        const response = await fetch(`/api/documents/${documentId}`);
        return { status: response.status, bytes: [...new Uint8Array(await response.arrayBuffer())] };
      }, id);
      expect([file.status, sha256(Buffer.from(file.bytes))]).toEqual([200, sql(`SELECT sha256 FROM documents WHERE id='${id}'`)]);
      await openFiling(moved.preparer, people.filing);
      await moved.owner.page.goto("/operations");
      await expect(moved.owner.page.getByText("Application heartbeat")).toBeVisible();
      await moved.owner.page.screenshot({ path: "docs/review/screenshots/rehearsal-operations.png", fullPage: true });
      const out = await api(moved.casey, "/api/auth", undefined, "DELETE");
      expect(out.status).toBe(200);
      expect((await api(moved.casey, "/api/workflows?resource=referrals")).status).toBe(401);
    } finally {
      await remote.close();
    }
  });

  await test.step("each service reaches only what it needs", async () => {
    const probe = `const net=require("net");const s=net.connect({host:process.argv[1],port:+process.argv[2],timeout:2500});
      const end=(v)=>{console.log(v);process.exit(0)};s.on("connect",()=>end("open")).on("error",()=>end("closed")).on("timeout",()=>end("closed"))`;
    const targets: Record<string, [string, number]> = { database: ["postgres", 5432], storage: ["storage", 8333], scanner: ["scanner", 3310], mail: ["mail", 1025] };
    const allowed: Record<string, string[]> = {
      app: ["database", "storage", "scanner"],
      worker: ["database", "mail"],
      scheduler: ["database", "storage", "scanner"],
      monitor: ["database", "storage", "scanner"],
    };
    const found = Object.fromEntries(Object.keys(allowed).map((service) => [service,
      Object.keys(targets).filter((name) => node(service, probe, targets[name][0], String(targets[name][1])) === "open")]));
    expect(found).toEqual(allowed);
    // Storage's own ports ask for no credentials, so nobody else may reach them.
    for (const port of [9333, 8080, 8888, 18080, 18333, 18888, 19333]) expect(node("app", probe, "storage", String(port)), `storage:${port}`).toBe("closed");
    expect(node("app", probe, "storage-server", "8333"), "past the gateway").toBe("closed");
    // No route out of this machine.
    for (const service of Object.keys(allowed)) expect(node(service, probe, "1.1.1.1", "443"), `${service} to the internet`).toBe("closed");
    const fromMail = compose(["exec", "-T", "mail", "sh", "-c", "for t in 'postgres 5432' 'storage 8333' 'app 3000'; do nc -z -w 2 $t && echo open || echo closed; done"]).trim().split(/\s+/);
    expect(fromMail).toEqual(["closed", "closed", "closed"]);
    note("network", found);
  });

  await test.step("the rehearsal removes only what it made", async () => {
    execFileSync(process.execPath, ["infra/staging/rehearsal.mjs", "clean"]);
    expect(development()).toBe(untouched);
  });
});

/** The part of the journey that must keep working on either release. */
async function everyoneWorksSoFar(people: People, label: string, financialStepUp: boolean) {
  await signIn(people.reviewer, "totp");
  await expect(people.reviewer.page).toHaveURL(/\/workspace$/);
  await everyoneWorks(people, label, financialStepUp);
}
