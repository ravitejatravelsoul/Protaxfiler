// The scheduler, the alert monitor and legacy data remediation, run with the real commands
// against a throwaway synthetic database and the test buckets.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { createDocumentStore, testStorageEnvironment } from "../lib/object-store.mjs";
import { sha256 } from "../scripts/recovery/lib.mjs";
import { confirmFixtureInformation } from "./support/filing-information.mjs";
import { createImportTarget } from "./support/import-target.mjs";
import { s3Destination } from "../scripts/operations/destination.mjs";

const env = process.env;
let target;
let store;
let database;
let secondary;
let keyring;
const at = (name) => path.join(target.directory, name);
const documents = [];
const people = {};
const filings = {};
const secretValues = ["+1 555 010 3311", "31 Legacy Lane", "900-00-4321"];

// The signature limit is set here because the local signature date varies from day to day.
const environment = (extra = {}) => ({ ...target.env, PROTAXFILER_CLAMD_ADDRESS: env.CLAMD_TEST_ADDRESS, DOCUMENT_STORAGE: "s3",
  PROTAXFILER_SIGNATURE_MAX_AGE_HOURS: "100000", ...extra });
function command(script, args, extra = {}) {
  const result = spawnSync(process.execPath, [`scripts/${script}.mjs`, ...args, "--test"], { env: environment(extra), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
const lines = (result) => result.stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

function schedule(name, overrides = {}) {
  const file = at(`${name}.json`);
  fs.writeFileSync(file, JSON.stringify({
    intervalMinutes: 240, graceMinutes: 30, retries: 1, retryDelaySeconds: 0, outputDirectory: at("backups"),
    secondaryDirectory: secondary, stateDirectory: at("state"), keyring, ...overrides,
  }));
  return file;
}
const once = (file, extra = [], overrides = {}) => command("backup-scheduler", ["once", "--config", file, ...extra], overrides);
const monitor = (file, extra = [], overrides = {}) => lines(command("backup-scheduler", ["monitor", "--config", file, ...extra], overrides))[0].monitor;
const jobs = async () => (await database.query("SELECT * FROM backup_jobs ORDER BY started_at")).rows;
const openAlerts = async () => (await database.query("SELECT alert_key FROM operational_alerts WHERE resolved_at IS NULL ORDER BY 1")).rows.map((row) => row.alert_key);
const notices = async (pattern) => (await database.query("SELECT count(*)::int AS n FROM user_notifications WHERE title LIKE $1", [pattern])).rows[0].n;

async function removeObject(item) {
  await store.delete("documents", item.objectName);
}
async function restoreObject(item) {
  const installation = (await database.query("SELECT id FROM storage_installation")).rows[0].id;
  await store.put("documents", item.objectName, item.bytes, { installation });
}

before(async () => {
  target = await createImportTarget();
  database = target.database;
  store = createDocumentStore({ ...env, ...testStorageEnvironment(env) }, at("unused"));
  fs.mkdirSync(target.dataDirectory, { recursive: true });
  fs.writeFileSync(path.join(target.dataDirectory, "mfa.encryption-key"), randomBytes(32));
  secondary = at("secondary");
  keyring = at("keys/keyring.json");
  assert.equal(command("backup", ["keyring", "init", "--keyring", keyring]).status, 0);

  const user = async (role, label) => {
    const id = randomUUID();
    await database.query("INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,'scrypt$00$00',$3,$4,now())",
      [id, `${label}-${target.run}@synthetic.protaxfiler.test`, `Synthetic ${label}`, role]);
    if (role !== "customer") await database.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext,enabled_at) VALUES($1,'synthetic',now())", [id]);
    return id;
  };
  people.administrator = await user("administrator", "administrator");
  people.preparer = await user("tax_preparer", "preparer");
  people.customer = await user("customer", "customer");
  people.held = await user("customer", "held");

  const app = new pg.Client({ connectionString: target.appUrl });
  await app.connect();
  const as = async (actor, text, values) => {
    await app.query("BEGIN");
    await app.query("SELECT set_config('app.user_id',$1,true)", [actor]);
    const result = await app.query(text, values);
    await app.query("COMMIT");
    return result;
  };
  // Four filings carrying an old profile copy, as written before migration 0015.
  const copy = JSON.stringify({ firstName: "Legacy", phone: secretValues[0], address: secretValues[1], ssn: secretValues[2] });
  for (const [name, customer, year, status] of [["confirmed", people.customer, 2025, "Draft"], ["waiting", people.customer, 2024, "Draft"],
    ["closed", people.customer, 2023, "Completed"], ["held", people.held, 2023, "Completed"]]) {
    const id = randomUUID();
    filings[name] = id;
    await as(customer, "SELECT app_create_customer_application($1,$2,'Original return','Federal')", [id, year]);
    await database.query("UPDATE applications SET taxpayer_json=$2::jsonb,status=$3 WHERE id=$1", [id, copy, status]);
  }
  await confirmFixtureInformation(database, as, people.customer, filings.confirmed);
  await app.end();
  assert.equal(command("legal-hold", ["place", "--customer", `held-${target.run}@synthetic.protaxfiler.test`, "--reason", "Synthetic dispute"]).status, 0);

  for (const label of ["a", "b"]) {
    const bytes = Buffer.from(`%PDF-1.4\n% synthetic ${label} ${randomUUID()}\n%%EOF\n`);
    const item = { id: randomUUID(), objectName: `${randomUUID()}.blob`, bytes };
    await restoreObject(item);
    await database.query(`INSERT INTO documents(id,application_id,customer_id,tax_year,category,safe_name,object_name,mime_type,byte_size,sha256,
      version_number,uploaded_by,scan_engine,storage_backend) VALUES($1,$2,$3,2025,'W-2',$4,$5,'application/pdf',$6,$7,1,$3,'synthetic-fixture','s3')`,
      [item.id, filings.confirmed, people.customer, `${label}.pdf`, item.objectName, bytes.length, sha256(bytes)]);
    documents.push(item);
  }
}, { timeout: 180_000 });

after(async () => {
  if (!target) return;
  for (const item of documents) await removeObject(item).catch(() => {});
  await target.drop();
});

describe("scheduled backups", { timeout: 600_000 }, () => {
  test("a first run backs up, verifies and copies to the second destination", async () => {
    const file = schedule("main");
    const result = once(file);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const [run] = lines(result);
    assert.equal(run.outcome, "succeeded");
    assert.equal(run.secondary, "verified");
    const [job] = await jobs();
    assert.equal(job.status, "succeeded");
    assert.equal(job.attempts, 1);
    assert.ok(Number(job.bytes) > 0 && Number(job.seconds) > 0);
    assert.deepEqual(fs.readdirSync(secondary), [job.backup_id]);
    assert.equal(command("backup", ["verify", "--backup", path.join(secondary, job.backup_id), "--keyring", keyring]).status, 0);
    assert.ok(env.S3_BACKUP_TEST_BUCKET && env.BACKUP_S3_ACCESS_KEY_ID && env.BACKUP_S3_SECRET_ACCESS_KEY,
      "Run storage:configure, storage:up and storage:init to test the isolated remote backup bucket.");
    const remoteEnv = environment({ PROTAXFILER_ENV: "test" });
    const remotePrefix = "operations-test";
    const remote = s3Destination({
      bucket: env.S3_BACKUP_TEST_BUCKET, prefix: remotePrefix, env: remoteEnv,
      maxBytes: 10 * 1024 * 1024 * 1024,
    });
    const backupS3 = new S3Client({
      endpoint: remoteEnv.BACKUP_S3_ENDPOINT, region: remoteEnv.BACKUP_S3_REGION, forcePathStyle: true,
      credentials: { accessKeyId: remoteEnv.BACKUP_S3_ACCESS_KEY_ID, secretAccessKey: remoteEnv.BACKUP_S3_SECRET_ACCESS_KEY },
      maxAttempts: 1, requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
    });
    const adminS3 = new S3Client({
      endpoint: remoteEnv.BACKUP_S3_ENDPOINT, region: remoteEnv.BACKUP_S3_REGION, forcePathStyle: true,
      credentials: { accessKeyId: remoteEnv.S3_ADMIN_ACCESS_KEY_ID, secretAccessKey: remoteEnv.S3_ADMIN_SECRET_ACCESS_KEY },
      requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
    });
    const remoteName = path.basename(run.backup);
    let deleteAttempts = 0;
    let putAttempts = 0;
    let interruptSecondPut = true;
    const noDeleteClient = {
      async send(request, options) {
        if (request instanceof DeleteObjectsCommand) {
          deleteAttempts += 1;
          throw new Error("The backup identity cannot delete objects.");
        }
        if (request instanceof PutObjectCommand) {
          putAttempts += 1;
          if (interruptSecondPut && putAttempts === 2) {
            interruptSecondPut = false;
            throw new Error("Synthetic interrupted object upload.");
          }
        }
        return backupS3.send(request, options);
      },
    };
    const restrictedRemote = s3Destination({
      bucket: env.S3_BACKUP_TEST_BUCKET, prefix: remotePrefix, env: remoteEnv, client: noDeleteClient,
      maxBytes: 10 * 1024 * 1024 * 1024,
    });
    const backupPrefix = `${remotePrefix}/${remoteName}/`;
    const orphanKey = `${backupPrefix}attempts/${"a".repeat(64)}/interrupted.partial`;
    try {
      await adminS3.send(new PutObjectCommand({
        Bucket: env.S3_BACKUP_TEST_BUCKET, Key: orphanKey, Body: "synthetic partial upload",
      }));
      const limited = s3Destination({
        bucket: env.S3_BACKUP_TEST_BUCKET, prefix: remotePrefix, env: remoteEnv, client: noDeleteClient, maxBytes: 1,
      });
      await assert.rejects(limited.store(run.backup, keyring), /storage limit reached/);
      await assert.rejects(restrictedRemote.restore(remoteName, at("incomplete-remote-backup")), /incomplete or does not exist/);

      const interrupted = s3Destination({
        bucket: env.S3_BACKUP_TEST_BUCKET,
        prefix: remotePrefix,
        env: { ...remoteEnv, BACKUP_S3_RETRIES: "1" },
        client: noDeleteClient,
        maxBytes: 10 * 1024 * 1024 * 1024,
      });
      await assert.rejects(interrupted.store(run.backup, keyring), /Synthetic interrupted object upload/);
      await assert.rejects(restrictedRemote.restore(remoteName, at("partial-remote-backup")), /incomplete or does not exist/);

      assert.equal(await restrictedRemote.store(run.backup, keyring), `${env.S3_BACKUP_TEST_BUCKET}/${remoteName}`);
      assert.equal(deleteAttempts, 0, "the backup identity must not need object-delete permissions");
      assert.ok((await remote.capacity()).usedBytes > 0);
      const putsAfterCompletion = putAttempts;
      assert.equal(await restrictedRemote.store(run.backup, keyring), `${env.S3_BACKUP_TEST_BUCKET}/${remoteName}`);
      assert.equal(putAttempts, putsAfterCompletion, "a duplicate backup must not upload new object versions");

      const downloaded = await restrictedRemote.restore(remoteName, at("remote-restored-backup"));
      const verified = command("backup", ["verify", "--backup", downloaded, "--keyring", keyring]);
      assert.equal(verified.status, 0, verified.stderr);
      const markerResult = await adminS3.send(new GetObjectCommand({
        Bucket: env.S3_BACKUP_TEST_BUCKET, Key: `${backupPrefix}_complete.json`,
      }));
      const marker = JSON.parse(await markerResult.Body.transformToString());
      await adminS3.send(new PutObjectCommand({
        Bucket: env.S3_BACKUP_TEST_BUCKET,
        Key: `${backupPrefix}${marker.objectPrefix}/${marker.files[0].path}`,
        Body: "corrupted",
      }));
      await assert.rejects(restrictedRemote.restore(remoteName, at("corrupt-remote-backup")), /verification failed/);
      await assert.rejects(restrictedRemote.store(run.backup, keyring), /verification failed/);
      const remaining = await adminS3.send(new ListObjectsV2Command({
        Bucket: env.S3_BACKUP_TEST_BUCKET, Prefix: backupPrefix,
      }));
      assert.ok((remaining.Contents ?? []).some((item) => item.Key === orphanKey),
        "the incomplete orphan remains inaccessible to restore instead of requiring delete permission");
    } finally {
      const remaining = await adminS3.send(new ListObjectsV2Command({
        Bucket: env.S3_BACKUP_TEST_BUCKET, Prefix: backupPrefix,
      }));
      if (remaining.Contents?.length) {
        await adminS3.send(new DeleteObjectsCommand({
          Bucket: env.S3_BACKUP_TEST_BUCKET,
          Delete: { Objects: remaining.Contents.map((item) => ({ Key: item.Key })), Quiet: true },
        }));
      }
      backupS3.destroy();
      adminS3.destroy();
    }
    assert.equal(lines(once(file))[0].outcome, "not-due");
  });

  test("an optional second S3-compatible copy is confirmed and restorable", async () => {
    assert.ok(env.S3_BACKUP_TEST_BUCKET && env.BACKUP_S3_ACCESS_KEY_ID && env.BACKUP_S3_SECRET_ACCESS_KEY,
      "Run storage:configure, storage:up and storage:init to test the isolated remote backup bucket.");
    const prefix = `operations-b2-${target.run}`;
    const file = schedule("additional-b2", {
      additionalS3: { bucket: env.S3_BACKUP_TEST_BUCKET, prefix },
    });
    const b2Environment = {
      PROTAXFILER_ENV: "test",
      BACKUP_B2_BUCKET: env.S3_BACKUP_TEST_BUCKET,
      BACKUP_B2_PREFIX: prefix,
      BACKUP_B2_ENDPOINT: env.BACKUP_S3_ENDPOINT,
      BACKUP_B2_REGION: env.BACKUP_S3_REGION,
      BACKUP_B2_ACCESS_KEY_ID: env.BACKUP_S3_ACCESS_KEY_ID,
      BACKUP_B2_SECRET_ACCESS_KEY: env.BACKUP_S3_SECRET_ACCESS_KEY,
    };
    const remoteEnv = environment(b2Environment);
    const s3 = new S3Client({
      endpoint: remoteEnv.BACKUP_B2_ENDPOINT, region: remoteEnv.BACKUP_B2_REGION, forcePathStyle: true,
      credentials: { accessKeyId: remoteEnv.BACKUP_B2_ACCESS_KEY_ID, secretAccessKey: remoteEnv.BACKUP_B2_SECRET_ACCESS_KEY },
    });
    let name;
    try {
      const result = once(file, ["--force"], b2Environment);
      assert.equal(result.status, 0, result.stderr + result.stdout);
      const [run] = lines(result);
      assert.equal(run.outcome, "succeeded");
      assert.equal(run.secondary, "verified");
      name = path.basename(run.backup);
      const [job] = (await jobs()).slice(-1);
      assert.equal(job.status, "succeeded");
      assert.equal(job.secondary_status, "verified");

      const remote = s3Destination({
        bucket: env.S3_BACKUP_TEST_BUCKET, prefix, env: remoteEnv, envPrefix: "BACKUP_B2",
      });
      const downloaded = await remote.restore(name, at("b2-restored-backup"));
      const verified = command("backup", ["verify", "--backup", downloaded, "--keyring", keyring]);
      assert.equal(verified.status, 0, verified.stderr);
    } finally {
      if (name) {
        const remaining = await s3.send(new ListObjectsV2Command({
          Bucket: env.S3_BACKUP_TEST_BUCKET, Prefix: `${prefix}/${name}/`,
        }));
        if (remaining.Contents?.length) {
          await s3.send(new DeleteObjectsCommand({
            Bucket: env.S3_BACKUP_TEST_BUCKET,
            Delete: { Objects: remaining.Contents.map((item) => ({ Key: item.Key })), Quiet: true },
          }));
        }
      }
      s3.destroy();
    }
  });

  test("two jobs never overlap", async () => {
    const holder = new pg.Client({ connectionString: target.env.DATABASE_TEST_MIGRATION_URL });
    await holder.connect();
    await holder.query("SELECT pg_advisory_lock(hashtext('protaxfiler-backup'))");
    try {
      const before = (await jobs()).length;
      assert.equal(lines(once(schedule("main"), ["--force"]))[0].outcome, "already-running");
      assert.equal((await jobs()).length, before, "a locked attempt must not create another job");
    } finally {
      await holder.end();
    }
  });

  test("a failure is retried, recorded and alerted once; success recovers it", async () => {
    const file = schedule("main");
    await removeObject(documents[0]);
    try {
      const result = once(file, ["--force"]);
      assert.equal(result.status, 1);
      const [run, pass] = lines(result);
      assert.equal(run.outcome, "failed");
      assert.equal(run.attempts, 2);
      assert.match(run.failure, /missing or do not match/);
      assert.ok(pass.monitor.opened.includes("backup-failed"));
      monitor(file);
      monitor(file);
      const open = (await database.query("SELECT occurrences FROM operational_alerts WHERE alert_key='backup-failed' AND resolved_at IS NULL")).rows;
      assert.equal(open.length, 1, "one open alert however often it is seen");
      assert.ok(open[0].occurrences >= 3);
      assert.equal(await notices("The last scheduled backup failed"), 2, "one notice for each of the two administrators");
    } finally {
      await restoreObject(documents[0]);
    }
    const recovered = lines(once(file, ["--force"]));
    assert.equal(recovered[0].outcome, "succeeded");
    assert.ok(recovered[1].monitor.resolved.includes("backup-failed"));
    assert.equal(await notices("Recovered: The last scheduled backup failed"), 2);
    assert.equal((await openAlerts()).includes("backup-failed"), false);
  });

  test("a failed second copy fails the job but keeps the primary backup", async () => {
    const blocked = at("not-a-directory");
    fs.writeFileSync(blocked, "x");
    const result = once(schedule("blocked", { secondaryDirectory: blocked }), ["--force"]);
    const [run] = lines(result);
    assert.equal(run.outcome, "failed");
    assert.equal(run.secondary, "failed");
    assert.ok(fs.existsSync(path.join(run.backup, "manifest.enc")));
  });

  test("a missed backup is detected and only one catch-up runs", async () => {
    const file = schedule("main");
    await database.query("UPDATE backup_jobs SET started_at=started_at-interval '3 days'");
    await database.query("UPDATE backup_schedule SET configured_at=configured_at-interval '3 days'");
    assert.ok(monitor(file).failing.includes("backup-overdue"));
    const before = (await jobs()).length;
    assert.equal(lines(once(file))[0].outcome, "succeeded");
    assert.equal(lines(once(file))[0].outcome, "not-due");
    assert.equal((await jobs()).length, before + 1);
    assert.equal((await openAlerts()).includes("backup-overdue"), false);
  });

  test("a job left running by a stopped scheduler is marked abandoned", async () => {
    await database.query("INSERT INTO backup_jobs(id,status) VALUES($1,'running')", [randomUUID()]);
    once(schedule("main"), ["--force"]);
    const states = (await jobs()).map((job) => job.status);
    assert.equal(states.filter((state) => state === "abandoned").length, 1);
    assert.equal(states.filter((state) => state === "running").length, 0);
  });

  test("the running scheduler backs up at its interval", async () => {
    const before = (await jobs()).filter((job) => job.status === "succeeded").length;
    const child = spawn(process.execPath, ["scripts/backup-scheduler.mjs", "run", "--config", schedule("fast", { intervalMinutes: 0.05 }), "--tick-seconds", "1", "--test"],
      { env: environment(), stdio: "ignore" });
    try {
      const deadline = Date.now() + 60_000;
      while ((await jobs()).filter((job) => job.status === "succeeded").length < before + 2) {
        assert.ok(Date.now() < deadline, "the scheduler did not run twice");
        assert.equal(child.exitCode, null);
        await delay(1_000);
      }
    } finally {
      child.kill();
    }
  });
});

describe("operational alerts", { timeout: 300_000 }, () => {
  test("dependency, signature, configuration and verification problems open and recover", async () => {
    const file = schedule("main");
    monitor(file);
    assert.deepEqual(await openAlerts(), []);

    const broken = monitor(file, [], { S3_ENDPOINT: "http://127.0.0.1:1", PROTAXFILER_CLAMD_ADDRESS: "127.0.0.1:1" });
    assert.ok(broken.opened.includes("storage-unavailable") && broken.opened.includes("scanner-unavailable"));
    assert.deepEqual(monitor(file).resolved.sort(), ["scanner-unavailable", "storage-unavailable"]);

    assert.ok(monitor(file, [], { PROTAXFILER_SIGNATURE_MAX_AGE_HOURS: "0.001" }).opened.includes("scanner-signatures-outdated"));
    assert.ok(monitor(file).resolved.includes("scanner-signatures-outdated"));

    assert.ok(monitor(schedule("single", { secondaryDirectory: null })).opened.includes("configuration-missing"));
    const detail = (await database.query("SELECT detail FROM operational_alerts WHERE alert_key='configuration-missing'")).rows[0].detail;
    assert.match(detail, /secondary backup destination/);
    assert.ok(!detail.includes(env.S3_TEST_SECRET_ACCESS_KEY));
    assert.ok(monitor(file).resolved.includes("configuration-missing"));

    for (const [kind, key] of [["restore_test", "restore-verification-failed"], ["document_reconciliation", "reconciliation-failed"]]) {
      await database.query("INSERT INTO operational_checks(kind,status) VALUES($1,'failed')", [kind]);
      assert.ok(monitor(file).opened.includes(key), key);
      await database.query("INSERT INTO operational_checks(kind,status) VALUES($1,'passed')", [kind]);
      assert.ok(monitor(file).resolved.includes(key), key);
    }
    assert.deepEqual(await openAlerts(), []);
  });

  test("a database outage is kept locally and recorded when it returns", async () => {
    const file = schedule("main");
    const lost = monitor(file, ["--database", "protaxfiler_synthetic_absent"]);
    assert.equal(lost.database, false);
    assert.ok(lost.failing.includes("database-unavailable"));
    const missed = lines(once(file, ["--force", "--database", "protaxfiler_synthetic_absent"]))[0];
    assert.equal(missed.outcome, "database-unavailable");

    const failed = (await jobs()).filter((job) => job.status === "failed").length;
    once(file, ["--force"]);
    assert.equal((await jobs()).filter((job) => job.status === "failed").length, failed + 1, "the missed run is in the history");
    const alert = (await database.query("SELECT * FROM operational_alerts WHERE alert_key='database-unavailable'")).rows;
    assert.equal(alert.length, 1);
    assert.ok(alert[0].resolved_at);
    assert.equal(await notices("Recovered: PostgreSQL is unavailable"), 2);
  });

  test("only administrators can read alerts and backup history", async () => {
    const app = new pg.Client({ connectionString: target.appUrl });
    await app.connect();
    try {
      const as = async (actor, text) => {
        await app.query("BEGIN");
        try {
          await app.query("SELECT set_config('app.user_id',$1,true)", [actor]);
          return (await app.query(text)).rows;
        } finally {
          await app.query("ROLLBACK");
        }
      };
      for (const actor of [people.preparer, people.customer]) {
        assert.equal((await as(actor, "SELECT app_backup_status() AS s"))[0].s, null);
        assert.equal((await as(actor, "SELECT * FROM app_operational_alerts()")).length, 0);
      }
      assert.ok((await as(people.administrator, "SELECT app_backup_status() AS s"))[0].s.jobs.length);
      assert.ok((await as(people.administrator, "SELECT * FROM app_operational_alerts()")).length);
      for (const table of ["backup_jobs", "operational_alerts", "backup_schedule"]) {
        await assert.rejects(as(people.administrator, `SELECT * FROM ${table}`), { code: "42501" });
      }
    } finally {
      await app.end();
    }
  });
});

describe("scheduled reconciliation and heartbeats", { timeout: 300_000 }, () => {
  /** Keeps the scheduler running until the condition holds. */
  async function whileRunning(settings, condition) {
    const child = spawn(process.execPath, ["scripts/backup-scheduler.mjs", "run", "--config", schedule("watch", settings), "--tick-seconds", "1", "--no-monitor", "--test"],
      { env: environment({ PROTAXFILER_HEARTBEAT_STALE_SECONDS: "20" }), stdio: "ignore" });
    try {
      const deadline = Date.now() + 60_000;
      while (!await condition()) {
        assert.ok(Date.now() < deadline, "the scheduler did not do this in time");
        assert.equal(child.exitCode, null);
        await delay(500);
      }
    } finally {
      child.kill();
    }
  }
  const comparisons = async () => (await database.query("SELECT status,summary FROM operational_checks WHERE kind='document_reconciliation' ORDER BY checked_at")).rows;

  test("documents are compared on schedule; a missing one is reported and nothing is removed", async () => {
    const start = (await comparisons()).length;
    await whileRunning({ reconcileIntervalMinutes: 0.03 }, async () => (await comparisons()).length >= start + 2);
    assert.equal((await comparisons()).at(-1).status, "passed");
    await removeObject(documents[0]);
    try {
      await whileRunning({ reconcileIntervalMinutes: 0.03 }, async () => (await comparisons()).at(-1).status === "failed");
      assert.equal((await comparisons()).at(-1).summary.missing, 1);
      monitor(schedule("main"));
      assert.ok((await openAlerts()).includes("reconciliation-failed"));
      assert.equal((await database.query("SELECT count(*)::int AS n FROM documents")).rows[0].n, documents.length);
    } finally {
      await restoreObject(documents[0]);
    }
    await whileRunning({ reconcileIntervalMinutes: 0.03 }, async () => (await comparisons()).at(-1).status === "passed");
    monitor(schedule("main"));
    assert.ok(!(await openAlerts()).includes("reconciliation-failed"));
  });

  test("a comparison that stops happening is reported", async () => {
    await database.query("UPDATE operational_checks SET checked_at=checked_at-interval '3 hours' WHERE kind='document_reconciliation'");
    const hourly = schedule("hourly", { reconcileIntervalMinutes: 60 });
    assert.ok(monitor(hourly).failing.includes("reconciliation-overdue"));
    assert.ok(!monitor(schedule("main")).failing.includes("reconciliation-overdue"), "not expected without a schedule");
    await whileRunning({ reconcileIntervalMinutes: 60 }, async () => (await database.query("SELECT 1 FROM operational_checks WHERE kind='document_reconciliation' AND checked_at>now()-interval '1 minute'")).rowCount > 0);
    assert.ok(monitor(hourly).resolved.includes("reconciliation-overdue"));
  });

  test("the scheduler reports a monitor that stopped, once, and its return", async () => {
    await database.query("INSERT INTO service_heartbeats(service,instance,beat_at) VALUES('monitor','synthetic',now()-interval '5 minutes')");
    await whileRunning({}, async () => (await openAlerts()).includes("monitor-stopped"));
    await database.query("UPDATE service_heartbeats SET beat_at=now()+interval '1 minute' WHERE service='monitor'");
    await whileRunning({}, async () => !(await openAlerts()).includes("monitor-stopped"));
    const administrators = (await database.query("SELECT count(*)::int AS n FROM users WHERE role IN ('administrator','super_administrator') AND is_active")).rows[0].n;
    assert.equal(await notices("The operational monitor has stopped"), administrators);
    assert.equal(await notices("Recovered: The operational monitor has stopped"), administrators);
  });

  test("an application that stops answering is reported; an unhealthy answer is not", async () => {
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const settings = { PROTAXFILER_APP_HEALTH_URL: `http://127.0.0.1:${port}/`, PROTAXFILER_EXPECT_SERVICES: "application", PROTAXFILER_HEARTBEAT_STALE_SECONDS: "2" };
    // In its own process, because the commands below block this one.
    const server = spawn(process.execPath, ["-e", `require("http").createServer((q,r)=>{r.statusCode=503;r.end("{}")}).listen(${port},"127.0.0.1",()=>console.log("up"))`]);
    await new Promise((resolve) => server.stdout.once("data", resolve));
    assert.ok(!monitor(schedule("main"), [], settings).failing.includes("application-stopped"));
    server.kill();
    await delay(2_500);
    assert.ok(monitor(schedule("main"), [], settings).opened.includes("application-stopped"));
    await database.query("DELETE FROM service_heartbeats");
    await database.query("UPDATE operational_alerts SET resolved_at=now() WHERE resolved_at IS NULL");
  });
});

describe("legacy profile copies", { timeout: 300_000 }, () => {
  const history = async () => (await database.query(`SELECT (SELECT md5(string_agg((to_jsonb(a)-'taxpayer_json')::text,'' ORDER BY a.id)) FROM applications a) AS applications,
    (SELECT md5(string_agg(e::text,'' ORDER BY e.id)) FROM application_events e) AS events,
    (SELECT md5(string_agg(f::text,'' ORDER BY f.id)) FROM filing_information f) AS information`)).rows[0];
  const remaining = async () => (await database.query("SELECT id FROM applications WHERE taxpayer_json<>'{}'::jsonb ORDER BY id")).rows.map((row) => row.id);
  const inventory = (extra = []) => {
    const result = command("legacy-data", ["inventory", "--plan", at("plan.json"), ...extra]);
    assert.equal(result.status, 0, result.stderr);
    for (const value of secretValues) assert.ok(!result.stdout.includes(value) && !fs.readFileSync(at("plan.json"), "utf8").includes(value));
    return JSON.parse(result.stdout);
  };
  const remove = (confirm, extra = []) => command("legacy-data", ["remove", "--plan", at("plan.json"), "--approved-by", "Synthetic Owner", "--confirm", confirm, ...extra]);

  test("the inventory reports counts, holds, dependencies and backups without changing anything", async () => {
    const report = inventory(["--backups", at("backups"), "--keyring", keyring]);
    assert.equal(report.affected, 4);
    assert.equal(report.eligible, 2);
    assert.deepEqual(report.retained, { legalHold: 1, awaitingConfirmation: 1 });
    assert.equal(report.fieldsPresent.ssn, 4);
    const complete = report.backups.filter((item) => !item.incomplete);
    assert.ok(complete.length > 0 && complete.every((item) => item.profileCopies === 4));
    assert.ok(report.backups.some((item) => item.incomplete), "failed attempts are reported, not ignored");
    assert.equal((await remaining()).length, 4);
  });

  test("removal needs the exact confirmation, unchanged data and authorisation", async () => {
    const report = inventory();
    assert.match(remove("REMOVE-EVERYTHING").stderr, /does not match/);
    assert.match(command("legacy-data", ["remove", "--plan", at("plan.json"), "--confirm", report.confirmation]).stderr, /--approved-by/);
    await database.query("UPDATE applications SET taxpayer_json=taxpayer_json||'{\"note\":\"changed\"}'::jsonb WHERE id=$1", [filings.closed]);
    assert.match(remove(report.confirmation).stderr, /changed since the plan/);
    assert.equal((await remaining()).length, 4);
    // A database that is not a synthetic test database is refused without a separate authorisation.
    const shared = new URL(env.DATABASE_TEST_MIGRATION_URL).pathname.slice(1);
    const empty = JSON.parse(fs.readFileSync(at("plan.json"), "utf8"));
    fs.writeFileSync(at("plan.json"), JSON.stringify({ ...empty, database: shared, eligible: [] }));
    const refused = command("legacy-data", ["remove", "--plan", at("plan.json"), "--approved-by", "Synthetic Owner",
      "--confirm", `REMOVE-0-${empty.digest.slice(0, 12)}`], { DATABASE_TEST_MIGRATION_URL: env.DATABASE_TEST_MIGRATION_URL });
    assert.match(refused.stderr, /not authorised/);
  });

  test("authorised removal clears only eligible copies and leaves history intact", async () => {
    const report = inventory();
    const before = await history();
    const result = remove(report.confirmation);
    assert.equal(result.status, 0, result.stderr);
    const outcome = JSON.parse(result.stdout);
    assert.equal(outcome.removed, 2);
    assert.equal(outcome.historyIntact, true);
    assert.deepEqual(await remaining(), [filings.waiting, filings.held].sort());
    assert.deepEqual(await history(), before);
    const audit = (await database.query("SELECT target_id,details_json::text AS d FROM audit_logs WHERE action='legacy_profile_copy.removed'")).rows;
    assert.equal(audit.length, 2);
    for (const value of secretValues) assert.ok(!JSON.stringify(audit).includes(value));
    assert.equal(inventory().eligible, 0);
    // Backups taken earlier still hold the copies; nothing deleted them.
    assert.ok(fs.readdirSync(at("backups")).length > 0);
  });
});
