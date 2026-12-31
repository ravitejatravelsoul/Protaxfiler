// The independent monitor: checks services, storage, backups and heartbeats and raises
// alerts. It runs apart from the scheduler and worker it watches.
//
//   node scripts/monitor.mjs --config <schedule file> [--tick-seconds n] [--test]
import { setTimeout as delay } from "node:timers/promises";
import { assertStagingConfiguration } from "../lib/deployment.mjs";
import { argument } from "./local-database.mjs";
import { readSchedule } from "./operations/config.mjs";
import { recordHeartbeat, touchHeartbeat } from "./operations/heartbeat.mjs";
import { monitorOnce } from "./operations/monitor-lib.mjs";
import { connect, databaseRoleUrl } from "./recovery/lib.mjs";

assertStagingConfiguration("operations");
const config = { ...readSchedule(argument("config")), database: argument("database") };
const tick = Math.max(1, Number(argument("tick-seconds") ?? 60)) * 1000;
const test = process.argv.includes("--test");
const report = (value) => console.log(JSON.stringify({ at: new Date().toISOString(), ...value }));

for (;;) {
  touchHeartbeat();
  try {
    const result = await monitorOnce(config, { test });
    if (result.opened.length || result.resolved.length || !result.database) report({ monitor: result });
    if (result.database) {
      const client = await connect(databaseRoleUrl("operations", config.database));
      try {
        await recordHeartbeat(client, "monitor");
      } finally {
        await client.end();
      }
    }
  } catch (error) {
    report({ outcome: "monitor-error", error: error.code ?? error.name });
  }
  await delay(tick);
}
