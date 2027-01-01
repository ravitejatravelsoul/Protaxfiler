// The background worker: delivers queued email.
//
//   node scripts/worker.mjs run      keeps delivering
//   node scripts/worker.mjs once     delivers what is due, then stops
//   node scripts/worker.mjs requeue  tries permanently failed messages again (administrator connection)
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { assertStagingConfiguration, deploymentEnvironment } from "../lib/deployment.mjs";
import { deliverNext } from "../lib/email/delivery.mjs";
import { createTransport } from "../lib/email/transport.mjs";
import { recordHeartbeat, touchHeartbeat } from "./operations/heartbeat.mjs";

const env = process.env;
if (deploymentEnvironment(env) === "production" && env.PROTAXFILER_FAULT_DIR) {
  throw new Error("Fault injection is not available in production.");
}
const command = process.argv[2] ?? "run";
const log = (value) => console.log(JSON.stringify({ at: new Date().toISOString(), ...value }));
if (deploymentEnvironment(env) === "production") throw new Error("The worker does not run in production: external email delivery is not approved.");
// Requeuing is an operator action on the administrator connection: the worker role cannot do it.
if (command !== "requeue") assertStagingConfiguration("worker", env);

const databaseUrl = command === "requeue" ? env.DATABASE_MIGRATION_URL
  : env.WORKER_DATABASE_URL ?? (deploymentEnvironment(env) !== "staging" ? env.DATABASE_MIGRATION_URL : undefined);
if (!databaseUrl) throw new Error(`${command === "requeue" ? "DATABASE_MIGRATION_URL" : "WORKER_DATABASE_URL"} is required.`);

async function open() {
  const client = new pg.Client({ connectionString: databaseUrl, application_name: "protaxfiler-worker", connectionTimeoutMillis: 5000, query_timeout: 20_000 });
  client.on("error", () => {});
  await client.connect();
  return client;
}

/**
 * Staging tests only: stop dead between sending and recording, the worst moment to fail.
 * The request is a file, consumed as it fires.
 */
async function faultAfterSend(message) {
  const file = env.PROTAXFILER_FAULT_DIR && path.join(env.PROTAXFILER_FAULT_DIR, "crash-after-send");
  if (file && fs.existsSync(file) && fs.readFileSync(file, "utf8").trim() === message.id) {
    fs.rmSync(file);
    log({ event: "fault-injected", fault: "crash-after-send", outboxId: message.id });
    process.exit(70);
  }
}

if (command === "requeue") {
  const client = await open();
  const result = await client.query("UPDATE email_outbox SET status='pending',attempts=0,next_attempt_at=clock_timestamp() WHERE status='failed' AND link IS NOT NULL");
  log({ requeued: result.rowCount });
  await client.end();
} else {
  const transport = createTransport(env);
  const options = {
    transport, baseUrl: env.APP_BASE_URL ?? "http://localhost:3000",
    leaseSeconds: Number(env.EMAIL_LEASE_SECONDS ?? 60), retryBaseSeconds: Number(env.EMAIL_RETRY_BASE_SECONDS ?? 30),
    afterSend: faultAfterSend,
  };
  let client = null;
  for (;;) {
    touchHeartbeat();
    let outcome = null;
    try {
      client ??= await open();
      await recordHeartbeat(client, "worker");
      outcome = await deliverNext({ client, ...options });
      if (outcome) log({ delivery: outcome });
    } catch (error) {
      log({ event: "worker-error", error: error.code ?? error.name });
      await client?.end().catch(() => {});
      client = null;
      if (command === "once") { process.exitCode = 1; break; }
    }
    if (outcome) continue;
    if (command === "once") break;
    await delay(transport.idleDelayMs ?? 1000);
  }
  await client?.end();
}
