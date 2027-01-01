// The whole staging stack, through the real browser UI, with mail read from the capture
// service. Synthetic identities and files only. Needs a fresh installation.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { expectAccessible } from "../support/accessibility";
import { api, password, workflow, type Person } from "../e2e/postgres-helpers";
import { compose, count, emailLink, inbox, journey, latestDocument, mailFetch, pdf, run, secretsFile, shot, signalChild, sql, stack, up, upload, userId, waitForAlert } from "./support";

test("staging: registration to reviewed return, then restarts and failures", async ({ browser }) => {
  await test.step("the stack is healthy and closed to production", async () => {
    expect(count("SELECT count(*) FROM users"), "run this against a fresh installation").toBe(1);
    const health = await (await fetch(`${stack.base}/api/health?readiness=1`)).json();
    expect(health.productionReady).toBe(false);
    expect(health.checks).toMatchObject({ databaseConnectivity: true, migrationsCurrent: true, documentStorage: true, malwareScanner: true });
  });

  await test.step("an unlisted synthetic user cannot register", async () => {
    const outsider = await browser.newPage();
    try {
      await outsider.goto("/register");
      await outsider.getByLabel("First name").fill("Unauthorized");
      await outsider.getByLabel("Last name").fill("Synthetic");
      await outsider.getByLabel("Email address").fill("visitor@synthetic.protaxfiler.test");
      await outsider.getByLabel("Create password").fill(password);
      await outsider.getByLabel("Confirm password").fill(password);
      await outsider.getByRole("checkbox").check();
      await outsider.getByRole("button", { name: "Create account" }).click();
      await expect(outsider.getByText("This staging account is not authorized.", { exact: true })).toBeVisible();
      expect(count("SELECT count(*) FROM users WHERE email='visitor@synthetic.protaxfiler.test'")).toBe(0);
    } finally {
      await outsider.close();
    }
  });

  const { owner, casey, robin, filing, invoiceId } = await journey(browser);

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
    await expect.poll(async () => (await (await fetch(`${stack.base}/api/health?readiness=1`)).json()).checks.scannerSignaturesFresh, { timeout: 120_000 }).toBe(true);
    await waitForAlert("scanner-signatures-outdated", false);
    // The schedule compared an empty installation at startup; compare again now there are files.
    expect(count("SELECT count(*) FROM operational_checks WHERE kind='document_reconciliation' AND status='passed'")).toBeGreaterThan(0);
    compose(["exec", "-T", "scheduler", "node", "scripts/reconcile-documents.mjs"]);
    expect((await (await fetch(`${stack.base}/api/health?readiness=1`)).json()).status).toBe("ready");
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
    const all = (await (await mailFetch(`${stack.mailApi}/messages?limit=1000`)).json()) as { messages: Array<{ MessageID: string }>; total: number };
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

  const trigger = async (who: Person, description: string, requestId = randomUUID()) => expect((await workflow(owner, "invoice.create",
    { requestId, customerId: userId(who.email), description, amountCents: 100 })).status).toBeLessThan(300);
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
    const requestId = randomUUID();
    const customerId = userId(casey.email);
    let id = "";
    signalChild("worker", "scripts/worker.mjs run", "STOP");
    try {
      await trigger(casey, "Sent as the worker died", requestId);
      id = sql(`SELECT o.id FROM email_outbox o
        JOIN user_notifications n ON o.dedupe_key='notification:'||n.id::text
        WHERE n.source_key='invoice:${requestId}:${customerId}'`);
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      compose(["exec", "-T", "worker", "sh", "-c", `printf '%s' '${id}' > /var/ptf/faults/crash-after-send`]);
    } finally {
      signalChild("worker", "scripts/worker.mjs run", "CONT");
    }
    const delivery = () => sql(`SELECT status||'|'||attempts FROM email_outbox WHERE id='${id}'`).split("|");
    await expect.poll(() => delivery()[0], { timeout: 120_000 }).toBe("sent");
    const [, attempts] = delivery();
    expect(Number(attempts)).toBe(2);
    expect(sql(`SELECT outcome FROM email_attempts WHERE outbox_id='${id}' ORDER BY id DESC LIMIT 1`)).toBe("confirmed");
    expect((await inbox(casey.email, "New invoice")).length).toBe(already + 1);
    const captured = ((await (await mailFetch(`${stack.mailApi}/messages?limit=1000`)).json()) as { messages: Array<{ MessageID: string }> }).messages;
    expect(captured.filter(({ MessageID }) => MessageID === `${id}@protaxfiler.mail`)).toHaveLength(1);
    expect(compose(["logs", "worker"])).toContain(`"fault":"crash-after-send","outboxId":"${id}"`);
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

  await test.step("a stopped application, scheduler, worker or monitor is noticed by another process", async () => {
    const watched = ["application-stopped", "scheduler-stopped", "worker-stopped"];
    compose(["stop", "app", "scheduler", "worker"]);
    for (const key of watched) await waitForAlert(key, true);
    up();
    for (const key of watched) await waitForAlert(key, false);
    // The monitor cannot report itself; the scheduler does.
    compose(["stop", "monitor"]);
    await waitForAlert("monitor-stopped", true);
    up();
    await waitForAlert("monitor-stopped", false);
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
    const health = await (await fetch(`${stack.base}/api/health?readiness=1`)).text();
    const bundle = compose(["exec", "-T", "app", "sh", "-c", "cat $(find .next/static -type f -name '*.js')"]);
    for (const value of secrets) {
      expect(logs.includes(value), "a secret in the logs").toBe(false);
      expect(health.includes(value), "a secret in health output").toBe(false);
      expect(bundle.includes(value), "a secret in the client bundle").toBe(false);
    }
  });
});
