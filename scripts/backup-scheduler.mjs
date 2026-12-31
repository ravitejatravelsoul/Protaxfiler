// The local backup scheduler and alert monitor.
//
//   node --env-file=.env.local scripts/backup-scheduler.mjs run    --config <file> [--tick-seconds n] [--no-monitor]
// With --no-monitor, scripts/monitor.mjs watches from a separate process.
//   node --env-file=.env.local scripts/backup-scheduler.mjs once   --config <file> [--force]
//   node --env-file=.env.local scripts/backup-scheduler.mjs monitor --config <file>
//   node --env-file=.env.local scripts/backup-scheduler.mjs status --config <file>
// Add --test to use the test database and buckets.
import { setTimeout as delay } from "node:timers/promises";
import { assertStagingConfiguration } from "../lib/deployment.mjs";
import { argument } from "./local-database.mjs";
import { readSchedule } from "./operations/config.mjs";
import { recordHeartbeat, touchHeartbeat } from "./operations/heartbeat.mjs";
import { readState } from "./operations/journal.mjs";
import { monitorOnce, watchMonitor } from "./operations/monitor-lib.mjs";
import { reconcileDue, runDue } from "./operations/scheduler-lib.mjs";
import { connect, databaseRoleUrl, RecoveryError } from "./recovery/lib.mjs";

const command = process.argv[2];
const test = process.argv.includes("--test");
const flags = test ? ["--test"] : [];
const report = (value) => console.log(JSON.stringify({ at: new Date().toISOString(), ...value }));

try {
  assertStagingConfiguration("operations");
  const config = { ...readSchedule(argument("config")), database: argument("database") };
  if (command === "once") {
    const result = await runDue(config, { force: process.argv.includes("--force"), flags });
    report(result);
    report({ monitor: await monitorOnce(config, { test }) });
    if (result.outcome === "failed" || result.outcome === "database-unavailable") process.exitCode = 1;
  } else if (command === "monitor") {
    report({ monitor: await monitorOnce(config, { test }) });
  } else if (command === "run") {
    const tick = Math.max(1, Number(argument("tick-seconds") ?? 60)) * 1000;
    // Monitoring keeps running while a long backup does.
    let job = null;
    let comparison = null;
    let comparedAt = 0;
    for (;;) {
      job ??= runDue(config, { flags }).then((result) => { if (result.outcome !== "not-due") report(result); })
        .catch((error) => report({ outcome: "error", error: error.code ?? error.name })).finally(() => { job = null; });
      // A comparison that could not run is tried again after five minutes, not on every tick.
      if (!comparison && Date.now() - comparedAt > Math.min(300_000, (config.reconcileIntervalMinutes ?? 0) * 60_000)) {
        comparison = reconcileDue(config, { flags }).then((result) => {
          if (result.outcome === "not-due") return;
          comparedAt = Date.now();
          report({ reconciliation: result });
        }).catch((error) => report({ outcome: "error", error: error.code ?? error.name })).finally(() => { comparison = null; });
      }
      touchHeartbeat();
      try {
        const client = await connect(databaseRoleUrl("operations", config.database));
        try {
          await recordHeartbeat(client, "scheduler");
          // The monitor watches this process, so this process watches the monitor.
          if (process.argv.includes("--no-monitor")) {
            const change = await watchMonitor(client);
            if (change) report({ watch: change });
          }
        } finally {
          await client.end();
        }
        if (!process.argv.includes("--no-monitor")) {
          const result = await monitorOnce(config, { test });
          if (result.opened.length || result.resolved.length || !result.database) report({ monitor: result });
        }
      } catch (error) {
        report({ outcome: "monitor-error", error: error.code ?? error.name });
      }
      await delay(tick);
    }
  } else if (command === "status") {
    const client = await connect(databaseRoleUrl("operations", config.database));
    try {
      report({
        jobs: (await client.query("SELECT started_at,status,attempts,secondary_status,failure FROM backup_jobs ORDER BY started_at DESC LIMIT 10")).rows,
        alerts: (await client.query("SELECT alert_key,opened_at,occurrences,resolved_at FROM operational_alerts WHERE resolved_at IS NULL ORDER BY opened_at")).rows,
        notYetRecorded: readState(config.stateDirectory, "scheduler-journal.json", []).length,
      });
    } finally {
      await client.end();
    }
  } else throw new RecoveryError("Use: run | once | monitor | status.");
} catch (error) {
  console.error(error instanceof RecoveryError ? error.message : `The scheduler failed: ${error.code ?? error.name}`);
  process.exitCode = 1;
}
