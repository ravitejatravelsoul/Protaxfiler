// Scheduled backups. A job holds a database advisory lock, so two never overlap, and the
// lock is released by the server if the process dies. Every backup is verified, then copied
// to the secondary destination when one is configured.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { connect, databaseRoleUrl, RecoveryError } from "../recovery/lib.mjs";
import { capacity } from "./capacity.mjs";
import { directoryDestination, s3Destination } from "./destination.mjs";
import { readState, writeState } from "./journal.mjs";

const lockName = "protaxfiler-backup";

/** Each step runs in its own process, so a crash or a memory fault cannot take the scheduler with it. */
function runScript(script, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { windowsHide: true, env: process.env });
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { if (errors.length < 2000) errors += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(JSON.parse(output))
      : reject(new RecoveryError(errors.trim().split("\n")[0] || `The command stopped unexpectedly (${code}).`)));
  });
}
const backupCommand = (args) => runScript("scripts/backup.mjs", args);

async function attempt(config, flags) {
  const database = config.database ? ["--database", config.database] : [];
  const created = await backupCommand(["create", "--out", config.outputDirectory, "--keyring", config.keyring, ...database, ...flags]);
  await backupCommand(["verify", "--backup", created.backup, "--keyring", config.keyring, ...database, ...flags]);
  return created;
}

async function replayJournal(client, config) {
  const pending = readState(config.stateDirectory, "scheduler-journal.json", []);
  for (const entry of pending) {
    await client.query("INSERT INTO backup_jobs(id,started_at,finished_at,status,attempts,failure) VALUES($1,$2,$2,'failed',0,$3) ON CONFLICT(id) DO NOTHING",
      [entry.id, entry.at, entry.failure]);
  }
  if (pending.length) writeState(config.stateDirectory, "scheduler-journal.json", []);
}

/**
 * Runs a backup if one is due, or regardless with `force`.
 * @returns {{ outcome: "succeeded" | "failed" | "not-due" | "already-running" | "database-unavailable" }}
 */
export async function runDue(config, { force = false, flags = [] } = {}) {
  let client;
  try {
    client = await connect(databaseRoleUrl("operations", config.database));
  } catch {
    const pending = readState(config.stateDirectory, "scheduler-journal.json", []);
    const latest = pending.at(-1);
    // One entry per interval, not one per tick, for the length of an outage.
    if (!latest || Date.now() - Date.parse(latest.at) >= config.intervalMinutes * 60_000) {
      pending.push({ id: randomUUID(), at: new Date().toISOString(), failure: "The database was unavailable, so no backup was taken." });
      writeState(config.stateDirectory, "scheduler-journal.json", pending);
    }
    return { outcome: "database-unavailable" };
  }
  // A lost connection releases the lock; the job's own queries then report the failure.
  client.on("error", () => {});
  try {
    if (!(await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS held", [lockName])).rows[0].held) return { outcome: "already-running" };
    await replayJournal(client, config);
    await client.query(`INSERT INTO backup_schedule(interval_minutes,grace_minutes,secondary_configured) VALUES($1,$2,$3)
      ON CONFLICT(singleton) DO UPDATE SET interval_minutes=EXCLUDED.interval_minutes,grace_minutes=EXCLUDED.grace_minutes,
      secondary_configured=EXCLUDED.secondary_configured`, [config.intervalMinutes, config.graceMinutes,
      Boolean(config.secondaryDirectory || config.secondaryS3 || config.additionalS3)]);
    // Holding the lock, anything still marked running belongs to a process that stopped.
    await client.query("UPDATE backup_jobs SET status='abandoned',finished_at=clock_timestamp(),failure='The scheduler stopped during this backup.' WHERE status='running'");
    const last = (await client.query("SELECT extract(epoch FROM clock_timestamp()-max(started_at)) AS age FROM backup_jobs WHERE status<>'abandoned'")).rows[0].age;
    // After downtime one backup runs, not one for every interval missed.
    if (!force && last !== null && Number(last) < config.intervalMinutes * 60) return { outcome: "not-due" };

    const id = randomUUID();
    await client.query("INSERT INTO backup_jobs(id,status) VALUES($1,'running')", [id]);
    fs.mkdirSync(config.outputDirectory, { recursive: true, mode: 0o700 });
    let created = null;
    let failure = null;
    let attempts = 0;
    // Refused before anything is written, so a full disk is not filled further.
    const expected = Number((await client.query("SELECT bytes FROM backup_jobs WHERE status='succeeded' ORDER BY started_at DESC LIMIT 1")).rows[0]?.bytes ?? 0) * 1.2;
    const room = [config.outputDirectory, config.secondaryDirectory].filter(Boolean)
      .flatMap((directory) => capacity(directory, config, expected).blocked);
    if (room.length) failure = `No backup was taken: ${room[0]}.`;
    while (!room.length && !created && attempts <= config.retries) {
      if (attempts) await delay(config.retryDelaySeconds * 1000);
      attempts += 1;
      try {
        created = await attempt(config, flags);
        failure = null;
      } catch (error) {
        failure = (error instanceof RecoveryError ? error.message : `The backup failed (${error.code ?? error.name}).`).slice(0, 300);
      }
    }
    const destinations = [
      ...(config.secondaryDirectory ? [{ name: "secondary", create: () => directoryDestination(config.secondaryDirectory) }] : []),
      ...(config.secondaryS3 ? [{ name: "secondary", create: () => s3Destination({
        bucket: config.secondaryS3.bucket, prefix: config.secondaryS3.prefix, maxBytes: config.maxRemoteBackupBytes,
        warnPercent: config.warnPercent,
      }) }] : []),
      ...(config.additionalS3 ? [{ name: "additional", create: () => s3Destination({
        bucket: config.additionalS3.bucket, prefix: config.additionalS3.prefix, maxBytes: config.maxRemoteBackupBytes,
        warnPercent: config.warnPercent, envPrefix: "BACKUP_B2",
      }) }] : []),
    ];
    let secondary = "not_configured";
    const copyFailures = [];
    if (created && destinations.length) {
      secondary = "verified";
      for (const item of destinations) {
        try {
          await item.create().store(created.backup, config.keyring);
        } catch (error) {
          secondary = "failed";
          copyFailures.push(`${item.name} backup copy failed (${error instanceof RecoveryError ? error.message : error.code ?? error.name})`);
        }
      }
    }
    if (copyFailures.length) failure = copyFailures.join("; ").slice(0, 300);
    // A backup whose second copy failed is not a success, though the primary is kept.
    const status = created && secondary !== "failed" ? "succeeded" : "failed";
    await client.query(`UPDATE backup_jobs SET finished_at=clock_timestamp(),status=$2,attempts=$3,backup_id=$4,bytes=$5,seconds=$6,
      secondary_status=$7,failure=$8 WHERE id=$1`, [id, status, attempts, created ? created.backup.split(/[\\/]/).at(-1) : null,
      created ? created.documentBytes + created.databaseBytes : null, created?.seconds ?? null, secondary, failure]);
    return { outcome: status, attempts, backup: created?.backup ?? null, secondary, failure };
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Compares document records with storage when the last comparison is old enough. It only
 * reports: this never passes --delete.
 * @returns {{ outcome: "passed" | "failed" | "not-due" | "database-unavailable" | "error" }}
 */
export async function reconcileDue(config, { flags = [] } = {}) {
  // The comparison always reads the configured database, so it does not follow --database.
  if (!config.reconcileIntervalMinutes || config.database) return { outcome: "not-due" };
  let client;
  try {
    client = await connect(databaseRoleUrl("operations", config.database));
  } catch {
    return { outcome: "database-unavailable" };
  }
  try {
    const age = (await client.query("SELECT extract(epoch FROM clock_timestamp()-max(checked_at)) AS age FROM operational_checks WHERE kind='document_reconciliation'")).rows[0].age;
    if (age !== null && Number(age) < config.reconcileIntervalMinutes * 60) return { outcome: "not-due" };
  } finally {
    await client.end().catch(() => {});
  }
  try {
    const report = await runScript("scripts/reconcile-documents.mjs", flags);
    const problems = report.missing.length + report.corrupted.length + report.onOtherAdapter;
    return { outcome: problems ? "failed" : "passed", records: report.records, verified: report.verified, problems, unreferenced: report.unreferenced.length };
  } catch {
    // Storage or the database went away; the monitor reports a comparison that stays overdue.
    return { outcome: "error" };
  }
}
