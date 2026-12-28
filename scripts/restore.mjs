// Restores a backup into an isolated test installation, never over a working one.
//
//   node --env-file=.env.local scripts/restore.mjs --backup <dir> --key-file <file>
//     --key-bundle <file> --recovery-key-file <file> --data-dir <new directory>
//     [--target-database protaxfiler_restore] [--reset-target] [--record-database <name>] [--test]
//
// The target database name must start with protaxfiler_restore, and documents go only to the
// restore buckets, with an identity that cannot reach any other bucket. The whole backup is
// authenticated before anything is created.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDocumentStore } from "../lib/object-store.mjs";
import { argument } from "./local-database.mjs";
import {
  connect, databaseName, differences, fingerprint, localAdminUrl, open, openBackup, pgRestore, readKey, reconciliation,
  RecoveryError, recordCheck, repositoryMigrations, sha256, assertSameServer,
} from "./recovery/lib.mjs";
import { loadKeys } from "./recovery/keys.mjs";

const started = Date.now();
const marker = ".protaxfiler-restore";
const timings = {};
const mark = (name) => { timings[name] = Number(((Date.now() - started) / 1000).toFixed(2)); };

function restoreStorage() {
  const env = process.env;
  const names = ["S3_RESTORE_ACCESS_KEY_ID", "S3_RESTORE_SECRET_ACCESS_KEY", "S3_RESTORE_QUARANTINE_BUCKET", "S3_RESTORE_DOCUMENT_BUCKET"];
  if (names.some((name) => !env[name])) throw new RecoveryError("Restore storage is not configured. Run storage:configure and storage:init.");
  const others = [env.S3_QUARANTINE_BUCKET, env.S3_DOCUMENT_BUCKET, env.S3_TEST_QUARANTINE_BUCKET, env.S3_TEST_DOCUMENT_BUCKET];
  if ([env.S3_RESTORE_QUARANTINE_BUCKET, env.S3_RESTORE_DOCUMENT_BUCKET].some((bucket) => others.includes(bucket))) {
    throw new RecoveryError("Restore buckets must be different from every other bucket.");
  }
  return createDocumentStore({
    ...env, DOCUMENT_STORAGE: "s3",
    S3_ACCESS_KEY_ID: env.S3_RESTORE_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY: env.S3_RESTORE_SECRET_ACCESS_KEY,
    S3_QUARANTINE_BUCKET: env.S3_RESTORE_QUARANTINE_BUCKET, S3_DOCUMENT_BUCKET: env.S3_RESTORE_DOCUMENT_BUCKET,
  }, path.resolve("unused"));
}

/** Nothing restored may carry a way to sign in or to reset an account. */
async function invalidateAccess(client) {
  const count = async (sql) => (await client.query(sql)).rowCount;
  // Absent from backups taken before migration 0017.
  if ((await client.query("SELECT to_regclass('public.mfa_step_up_grants') AS t")).rows[0].t) {
    await client.query("DELETE FROM mfa_step_up_grants");
  }
  // A restored copy must not send what was queued, or believe services are running in it.
  let queuedEmailsCancelled = 0;
  if ((await client.query("SELECT to_regclass('public.email_outbox') AS t")).rows[0].t) {
    queuedEmailsCancelled = await count("UPDATE email_outbox SET status='expired',link=NULL,locked_until=NULL WHERE status<>'sent'");
    await client.query("DELETE FROM service_heartbeats");
  }
  return {
    queuedEmailsCancelled,
    sessionsRevoked: await count("UPDATE auth_sessions SET revoked_at=now() WHERE revoked_at IS NULL"),
    passwordResetsRemoved: await count("DELETE FROM password_resets"),
    emailVerificationsRemoved: await count("DELETE FROM email_verifications"),
    invitationsExpired: await count("UPDATE staff_invitations SET expires_at=0 WHERE accepted_at IS NULL"),
    // Captured messages contain the links themselves.
    capturedMessagesRemoved: await count("DELETE FROM email_capture"),
    rateLimitsCleared: await count("DELETE FROM auth_rate_limits"),
  };
}

async function restore() {
  const backup = argument("backup");
  const dataDirectory = argument("data-dir") && path.resolve(argument("data-dir"));
  if (!backup || !dataDirectory) throw new RecoveryError("--backup and --data-dir are required.");
  const target = argument("target-database") ?? "protaxfiler_restore";
  if (!/^protaxfiler_restore[a-z0-9_]*$/.test(target)) throw new RecoveryError("The target database name must start with protaxfiler_restore.");
  const reset = process.argv.includes("--reset-target");

  // 1. Everything about the backup and the keys is checked before anything is created.
  const keys = loadKeys({ keyring: argument("keyring"), keyFile: argument("key-file") }, path.resolve(backup));
  const opened = await openBackup(path.resolve(backup), keys);
  const { manifest } = opened;
  const documents = manifest.documents;
  await opened.verifyAll();
  const known = repositoryMigrations();
  for (const item of manifest.migrations) {
    if (!known.some((mine) => mine.version === item.version && mine.sha256 === item.sha256)) {
      throw new RecoveryError(`Incompatible backup: migration ${item.file} does not match this checkout.`);
    }
  }
  const bundleFile = argument("key-bundle");
  if (!bundleFile || !fs.existsSync(bundleFile)) throw new RecoveryError("--key-bundle <file> is required.");
  const secrets = JSON.parse(open(readKey(argument("recovery-key-file"), "recovery", path.resolve(backup)), "key-bundle", fs.readFileSync(bundleFile)).toString("utf8"));
  const mfaKey = Buffer.from(secrets.mfaKey ?? "", "base64url");
  if (fingerprint("mfa", mfaKey) !== manifest.applicationKeys.mfa) {
    throw new RecoveryError("The key bundle does not hold the MFA key this backup needs; staff could not sign in.");
  }
  // --reset-target only ever removes a directory that an earlier restore created.
  if (fs.existsSync(dataDirectory) && fs.readdirSync(dataDirectory).length) {
    if (!reset) throw new RecoveryError("The data directory is not empty.");
    if (!fs.existsSync(path.join(dataDirectory, marker))) throw new RecoveryError("The data directory was not created by a restore, so it will not be removed.");
  }
  mark("verified");

  const maintenance = localAdminUrl("postgres");
  const targetUrl = localAdminUrl(target);
  const appUrl = process.argv.includes("--test") ? process.env.DATABASE_TEST_URL : process.env.DATABASE_URL;
  if ([localAdminUrl(), appUrl].some((url) => url && databaseName(url) === target)) throw new RecoveryError("The target is a database in use.");
  const store = restoreStorage();
  await store.check();
  const server = Number(String(manifest.serverVersion).slice(0, 2));

  const admin = await connect(maintenance);
  let created = false;
  const written = [];
  try {
    await assertSameServer(admin);
    if (Number((await admin.query("SHOW server_version_num")).rows[0].server_version_num.slice(0, 2)) < server) {
      throw new RecoveryError("Incompatible backup: it was taken from a newer PostgreSQL version.");
    }
    const exists = (await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [target])).rowCount;
    const occupied = (await store.list("documents")).length + (await store.list("quarantine")).length;
    if ((exists || occupied) && !reset) throw new RecoveryError("The restore installation is not empty. Use --reset-target to replace it.");
    if (reset) {
      if (exists) await admin.query(`DROP DATABASE "${target}" WITH (FORCE)`);
      for (const area of ["documents", "quarantine"]) {
        for (const object of await store.list(area)) await store.delete(area, object.key);
      }
      fs.rmSync(dataDirectory, { recursive: true, force: true });
    }

    // 2. Database.
    await admin.query(`CREATE DATABASE "${target}"`);
    created = true;
    await admin.query(`REVOKE CONNECT ON DATABASE "${target}" FROM PUBLIC`);
    // Authenticated again as it streams, in case a file changed after the first pass.
    await pgRestore(["-d", target, "--exit-on-error", "--single-transaction"], opened.artifact(manifest.database));
    mark("databaseRestored");

    const client = await connect(targetUrl);
    let report;
    try {
      const restored = await reconciliation(client);
      const mismatched = differences(manifest.reconciliation, restored);
      if (mismatched.length) throw new RecoveryError(`Reconciliation failed: ${mismatched.slice(0, 5).join(", ")}.`);

      // 3. Documents, with a new installation identity so this copy can never clean up the source's objects.
      const installation = randomUUID();
      for (const item of documents) {
        const parts = [];
        for await (const part of opened.artifact(item)) parts.push(part);
        await store.put("documents", item.objectKey, Buffer.concat(parts), { installation });
        written.push(item.objectKey);
        const stored = await store.get("documents", item.objectKey);
        if (!stored || sha256(stored) !== item.sha256) throw new RecoveryError(`Restored document ${item.id} does not match.`);
      }
      const unmatched = (await client.query("SELECT count(*)::int AS n FROM documents WHERE NOT (object_name = ANY($1))",
        [documents.map((item) => item.objectKey)])).rows[0].n;
      if (unmatched) throw new RecoveryError(`${unmatched} document record(s) have no restored object.`);
      mark("documentsRestored");

      await client.query("BEGIN");
      const access = await invalidateAccess(client);
      await client.query("UPDATE documents SET storage_backend='s3' WHERE storage_backend<>'s3'");
      await client.query("UPDATE storage_installation SET id=$1", [installation]);
      await client.query("INSERT INTO audit_logs(action,target_id,details_json) VALUES('restore.completed',$1,$2::jsonb)",
        [manifest.backupId, JSON.stringify(access)]);
      await client.query("COMMIT");
      await client.query(`GRANT CONNECT ON DATABASE "${target}" TO protaxfiler_app`);
      report = {
        result: "restored", backup: manifest.backupId, backupCreatedAt: manifest.createdAt, targetDatabase: target, dataDirectory,
        migrationVersion: manifest.migrations.at(-1).version, documentsVerified: documents.length,
        reconciliation: {
          tables: Object.keys(restored.records).length,
          rows: Object.values(restored.records).reduce((total, item) => total + item.rows, 0),
          differences: 0, financial: restored.financial, history: restored.history,
        },
        access,
      };
    } finally {
      await client.end();
    }
    fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dataDirectory, marker), "Created by scripts/restore.mjs.\n", { flag: "wx" });
    fs.writeFileSync(path.join(dataDirectory, "mfa.encryption-key"), mfaKey, { mode: 0o600, flag: "wx" });
    mark("total");
    report.seconds = timings;
    report.peakMemoryMiB = Math.round(process.resourceUsage().maxRSS / 1024);
    return report;
  } catch (error) {
    // A failed restore leaves nothing behind.
    if (created) await admin.query(`DROP DATABASE IF EXISTS "${target}" WITH (FORCE)`).catch(() => {});
    for (const object of written) await store.delete("documents", object).catch(() => {});
    throw error;
  } finally {
    await admin.end();
  }
}

const subject = path.basename(path.resolve(argument("backup") ?? "unknown"));
const record = (status, summary) => argument("record-database") === undefined ? null
  : recordCheck(localAdminUrl(argument("record-database")), "restore_test", status, subject, summary);
try {
  const report = await restore();
  await record("passed", { documents: report.documentsVerified, seconds: report.seconds.total });
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await record("failed", {});
  console.error(error instanceof RecoveryError ? error.message : `Restore failed: ${error.code ?? error.name}: ${error.message}`);
  process.exitCode = 1;
}
