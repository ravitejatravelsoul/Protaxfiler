// Evaluates operational conditions and keeps one open alert for each that is failing.
// Alerts are in-application notifications to administrators; nothing is sent externally.
import fs from "node:fs";
import path from "node:path";
import { createDocumentStore, testStorageEnvironment } from "../../lib/object-store.mjs";
import { documentStorageLimitBytes, documentStorageWarningPercent } from "../../lib/document-storage-limit.mjs";
import { scannerStatus } from "../../lib/scanner.mjs";
import { loadKeys } from "../recovery/keys.mjs";
import { applicationMfaKey, connect, databaseRoleUrl } from "../recovery/lib.mjs";
import { capacity } from "./capacity.mjs";
import { recordHeartbeat } from "./heartbeat.mjs";
import { readState, writeState } from "./journal.mjs";
import { s3Destination } from "./destination.mjs";

export const titles = {
  "database-unavailable": "PostgreSQL is unavailable",
  "storage-unavailable": "Private document storage is unavailable",
  "document-storage-capacity": "Private document storage is nearing its configured limit",
  "scanner-unavailable": "Malware scanner is unavailable",
  "scanner-signatures-outdated": "Malware signatures are out of date",
  "backup-failed": "The last scheduled backup failed",
  "backup-overdue": "A backup is overdue",
  "restore-verification-failed": "Backup or restore verification failed",
  "reconciliation-failed": "Document reconciliation found problems",
  "configuration-missing": "Operational configuration is missing",
  "backup-storage-low": "Backup storage is running out",
  "remote-backup-storage-low": "Remote backup storage is running out",
  "worker-stopped": "The background worker has stopped",
  "scheduler-stopped": "The backup scheduler has stopped",
  "application-stopped": "The application is not answering",
  "monitor-stopped": "The operational monitor has stopped",
  "reconciliation-overdue": "Document reconciliation is overdue",
  "email-delivery-failing": "Email delivery is failing",
};

/** Settings that must exist for protection and recovery to work. Names only. */
function missingConfiguration(env, config) {
  const missing = [];
  if (env.DOCUMENT_STORAGE === "s3") {
    for (const name of ["S3_ENDPOINT", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_QUARANTINE_BUCKET", "S3_DOCUMENT_BUCKET"]) {
      if (!env[name]) missing.push(name);
    }
  }
  if (!env.PROTAXFILER_CLAMD_ADDRESS && !env.PROTAXFILER_CLAMSCAN_PATH) missing.push("malware scanner address");
  try { applicationMfaKey(env); } catch { missing.push("MFA encryption key"); }
  try { loadKeys({ keyring: config.keyring }); } catch { missing.push("readable backup keyring"); }
  if (config.secondaryS3) {
    for (const name of ["BACKUP_S3_BUCKET", "BACKUP_S3_ENDPOINT", "BACKUP_S3_ACCESS_KEY_ID", "BACKUP_S3_SECRET_ACCESS_KEY"]) {
      if (!env[name]) missing.push(name);
    }
  } else if (!config.secondaryDirectory && !config.additionalS3) {
    missing.push("secondary backup destination");
  }
  if (config.additionalS3) {
    for (const name of ["BACKUP_B2_BUCKET", "BACKUP_B2_ENDPOINT", "BACKUP_B2_ACCESS_KEY_ID", "BACKUP_B2_SECRET_ACCESS_KEY"]) {
      if (!env[name]) missing.push(name);
    }
  }
  return missing;
}

const staleSeconds = (env) => Number(env.PROTAXFILER_HEARTBEAT_STALE_SECONDS) || 180;

/** Any answer counts, even an unhealthy one: what it depends on is reported separately. */
async function applicationAnswers(url) {
  try {
    await (await fetch(url, { signal: AbortSignal.timeout(5000) })).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

/** Each entry is failing (true), healthy (false) or unknown (absent), with a safe detail. */
async function observe(env, config, client) {
  const found = {};
  const set = (key, failing, detail = "") => { found[key] = { failing, detail }; };

  const storageRoot = path.resolve(env.PROTAXFILER_DATA_DIR ?? "unused", "private-documents-postgres");
  let store;
  try {
    store = createDocumentStore(env, storageRoot);
    await store.check();
    set("storage-unavailable", false);
  } catch {
    set("storage-unavailable", true, "Uploads and downloads are refused until it returns.");
  }
  try {
    const limit = documentStorageLimitBytes(env);
    if (limit !== null) {
      const cached = readState(config.stateDirectory, "document-storage-inventory.json", null);
      const cacheAge = cached?.checkedAt ? Date.now() - Date.parse(cached.checkedAt) : Infinity;
      let usedBytes;
      if (Number.isFinite(cacheAge) && cacheAge >= 0 && cacheAge < 15 * 60_000
        && Number.isSafeInteger(cached.usedBytes)) {
        usedBytes = cached.usedBytes;
      } else {
        if (!store) throw new Error("Private storage is unavailable.");
        const inventory = await store.inventory();
        usedBytes = Object.values(inventory).reduce((total, area) => total + area.bytes, 0);
        if (!Number.isSafeInteger(usedBytes)) throw new Error("Private storage inventory is invalid.");
        writeState(config.stateDirectory, "document-storage-inventory.json", {
          checkedAt: new Date().toISOString(),
          usedBytes,
        });
      }
      const warningAt = limit * documentStorageWarningPercent(env) / 100;
      const failing = usedBytes >= warningAt;
      set("document-storage-capacity", failing,
        failing ? `${usedBytes} of ${limit} configured bytes are in use.` : "");
    }
  } catch {
    set("document-storage-capacity", true, "Private storage capacity could not be measured.");
  }

  // Without a daemon address there is nothing to ask; missing configuration reports that.
  const scanner = env.PROTAXFILER_CLAMD_ADDRESS ? await scannerStatus(env.PROTAXFILER_CLAMD_ADDRESS) : null;
  if (scanner) set("scanner-unavailable", !scanner.reachable, "Uploads are refused until it returns.");
  if (scanner?.reachable) {
    const maximum = Number(env.PROTAXFILER_SIGNATURE_MAX_AGE_HOURS) || 72;
    const age = scanner.signatureDate ? (Date.now() - Date.parse(scanner.signatureDate)) / 3_600_000 : null;
    set("scanner-signatures-outdated", age === null || age > maximum,
      age === null ? "The signature date is unknown." : `Signatures are ${Math.round(age)} hours old; the limit is ${maximum}.`);
  }

  const missing = missingConfiguration(env, config);
  set("configuration-missing", missing.length > 0, `Missing: ${missing.join(", ")}.`);

  const room = [config.outputDirectory, config.secondaryDirectory].filter(Boolean).map((directory) => capacity(directory, config));
  const problems = [...new Set(room.flatMap((item) => [...item.blocked, ...item.warnings]))];
  set("backup-storage-low", problems.length > 0, `${problems.join("; ")}.`);
  const remoteBackups = [
    ...(config.secondaryS3 ? [{ id: "s3", destination: config.secondaryS3, envPrefix: "BACKUP_S3" }] : []),
    ...(config.additionalS3 ? [{ id: "b2", destination: config.additionalS3, envPrefix: "BACKUP_B2" }] : []),
  ];
  if (remoteBackups.length && config.maxRemoteBackupBytes !== null) {
    const issues = [];
    for (const remoteConfig of remoteBackups) {
      try {
        const remote = s3Destination({
          bucket: remoteConfig.destination.bucket,
          prefix: remoteConfig.destination.prefix,
          maxBytes: config.maxRemoteBackupBytes,
          warnPercent: config.warnPercent,
          env,
          envPrefix: remoteConfig.envPrefix,
        });
        const cacheFile = remoteConfig.id === "s3" ? "remote-backup-capacity.json" : "remote-backup-capacity-b2.json";
        const cache = readState(config.stateDirectory, cacheFile, null);
        const cacheAge = cache?.checkedAt ? Date.now() - Date.parse(cache.checkedAt) : Infinity;
        let status;
        if (Number.isFinite(cacheAge) && cacheAge >= 0 && cacheAge < 15 * 60_000
          && Number.isSafeInteger(cache.usedBytes) && Array.isArray(cache.blocked) && Array.isArray(cache.warnings)) {
          status = cache;
        } else {
          status = await remote.capacity();
          if (!Number.isSafeInteger(status.usedBytes)) throw new Error("Remote backup capacity is invalid.");
          writeState(config.stateDirectory, cacheFile, {
            checkedAt: new Date().toISOString(),
            usedBytes: status.usedBytes,
            blocked: status.blocked,
            warnings: status.warnings,
          });
        }
        issues.push(...status.blocked, ...status.warnings);
      } catch {
        issues.push("remote backup capacity could not be measured");
      }
    }
    set("remote-backup-storage-low", issues.length > 0, `${[...new Set(issues)].join("; ")}.`);
  }

  if (!client) return found;
  // A service is only expected once it has reported, or when the deployment names it.
  const expected = String(env.PROTAXFILER_EXPECT_SERVICES ?? "").split(",").filter(Boolean);
  const stale = staleSeconds(env);
  if (env.PROTAXFILER_APP_HEALTH_URL && await applicationAnswers(env.PROTAXFILER_APP_HEALTH_URL)) await recordHeartbeat(client, "application");
  const beats = new Map((await client.query("SELECT service,extract(epoch FROM clock_timestamp()-beat_at) AS age FROM service_heartbeats")).rows
    .map((row) => [row.service, Number(row.age)]));
  for (const service of ["application", "worker", "scheduler"]) {
    if (!beats.has(service) && !expected.includes(service)) continue;
    set(`${service}-stopped`, !beats.has(service) || beats.get(service) > stale, `No heartbeat for more than ${stale} seconds.`);
  }
  const mail = (await client.query("SELECT * FROM app_email_delivery_metrics()")).rows[0];
  set("email-delivery-failing", mail.failed + mail.retrying > 0, `${mail.retrying} waiting to retry, ${mail.failed} given up.`);
  if (config.reconcileIntervalMinutes) {
    // Twice the interval, and never less than ten minutes, so one retry is not an alert.
    const overdue = (await client.query(`SELECT clock_timestamp()-COALESCE((SELECT max(checked_at) FROM operational_checks WHERE kind='document_reconciliation'),
      (SELECT configured_at FROM backup_schedule)) > make_interval(secs => $1::double precision) AS overdue`,
      [Math.max(config.reconcileIntervalMinutes * 120, 600)])).rows[0].overdue;
    set("reconciliation-overdue", overdue === true, "Stored documents have not been compared with their records on schedule.");
  }
  const latest = async (kind) => (await client.query(
    "SELECT status FROM operational_checks WHERE kind=$1 ORDER BY checked_at DESC LIMIT 1", [kind])).rows[0]?.status;
  const [verification, restore, reconciliation] = [await latest("backup_verification"), await latest("restore_test"), await latest("document_reconciliation")];
  if (verification || restore) {
    set("restore-verification-failed", verification === "failed" || restore === "failed",
      `${verification === "failed" ? "Backup verification" : "Restore test"} did not pass.`);
  }
  if (reconciliation) set("reconciliation-failed", reconciliation === "failed", "Some records are missing, changed or unchecked.");

  const job = (await client.query("SELECT status FROM backup_jobs WHERE status<>'running' ORDER BY started_at DESC LIMIT 1")).rows[0];
  if (job) set("backup-failed", job.status !== "succeeded", "See the scheduled backup history.");
  const due = (await client.query(`SELECT clock_timestamp() - COALESCE((SELECT max(started_at) FROM backup_jobs WHERE status='succeeded'),s.configured_at)
    > make_interval(secs => ((s.interval_minutes+s.grace_minutes)*60)::double precision) AS overdue FROM backup_schedule s`)).rows[0];
  if (due) set("backup-overdue", due.overdue, "No successful backup within the configured interval.");
  return found;
}

async function notify(client, source, title, message) {
  await client.query("SELECT app_notify_admins('security',$1,$2,'/operations',$3)", [title, message, source]);
}

async function open(client, key, detail, openedAt) {
  const existing = await client.query(
    "UPDATE operational_alerts SET last_seen_at=clock_timestamp(),occurrences=occurrences+1,detail=$2 WHERE alert_key=$1 AND resolved_at IS NULL", [key, detail]);
  if (existing.rowCount) return false;
  const id = (await client.query("INSERT INTO operational_alerts(alert_key,title,detail,opened_at) VALUES($1,$2,$3,COALESCE($4::timestamptz,clock_timestamp())) ON CONFLICT DO NOTHING RETURNING id",
    [key, titles[key], detail, openedAt ?? null])).rows[0]?.id;
  // Another monitor opened it at the same moment, and has notified.
  if (!id) return false;
  await notify(client, `alert:${id}`, titles[key], detail || titles[key]);
  return true;
}

async function resolve(client, key) {
  const closed = await client.query("UPDATE operational_alerts SET resolved_at=clock_timestamp() WHERE alert_key=$1 AND resolved_at IS NULL RETURNING id", [key]);
  if (!closed.rowCount) return false;
  await notify(client, `alert:${closed.rows[0].id}:recovered`, `Recovered: ${titles[key]}`, "The condition is no longer observed.");
  return true;
}

/** Run by the scheduler, because a stopped monitor cannot report itself. */
export async function watchMonitor(client, env = process.env) {
  const stale = staleSeconds(env);
  const age = (await client.query("SELECT extract(epoch FROM clock_timestamp()-beat_at) AS age FROM service_heartbeats WHERE service='monitor'")).rows[0]?.age;
  if (age === undefined) return null;
  if (Number(age) > stale) return await open(client, "monitor-stopped", `No heartbeat for more than ${stale} seconds. Other alerts may be out of date.`) ? "monitor-stopped" : null;
  return await resolve(client, "monitor-stopped") ? "monitor-recovered" : null;
}

/** One pass. Returns what was opened, resolved and is currently failing. */
export async function monitorOnce(config, { test = false } = {}) {
  const env = test ? { ...process.env, ...testStorageEnvironment(process.env) } : process.env;
  let client = null;
  try {
    client = await connect(databaseRoleUrl("operations", config.database));
    client.on("error", () => {});
    await client.query("SELECT 1");
  } catch {
    client = null;
  }
  try {
    const conditions = await observe(env, config, client);
    const failing = Object.entries(conditions).filter(([, value]) => value.failing).map(([key]) => key);
    const outage = readState(config.stateDirectory, "database-outage.json", null);
    if (!client) {
      // Nothing can be stored or notified while the database is down, so it is written
      // beside the backups and recorded once the database returns.
      const since = outage?.since ?? new Date().toISOString();
      writeState(config.stateDirectory, "database-outage.json", { since });
      failing.unshift("database-unavailable");
      writeState(config.stateDirectory, "active-alerts.json", { checkedAt: new Date().toISOString(), failing });
      return { database: false, failing, opened: [], resolved: [] };
    }
    const opened = [];
    const resolved = [];
    if (outage) {
      if (await open(client, "database-unavailable", "It was unreachable; the alert is recorded after its return.", outage.since)) opened.push("database-unavailable");
    }
    conditions["database-unavailable"] = { failing: false, detail: "" };
    for (const [key, value] of Object.entries(conditions)) {
      if (value.failing) {
        if (await open(client, key, value.detail)) opened.push(key);
      } else if (await resolve(client, key)) resolved.push(key);
    }
    if (outage) fs.rmSync(path.join(config.stateDirectory, "database-outage.json"), { force: true });
    await client.query("INSERT INTO monitor_state(last_run_at) VALUES(clock_timestamp()) ON CONFLICT(singleton) DO UPDATE SET last_run_at=EXCLUDED.last_run_at");
    writeState(config.stateDirectory, "active-alerts.json", { checkedAt: new Date().toISOString(), failing });
    return { database: true, failing, opened, resolved };
  } finally {
    await client?.end().catch(() => {});
  }
}
