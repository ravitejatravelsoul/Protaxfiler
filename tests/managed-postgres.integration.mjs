import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { postgresClientConfig } from "../lib/postgres-config.mjs";
import { freshDataFindings, publicTableCounts } from "../lib/production/zero-demo-audit.mjs";

const project = `ptf-managed-db-test-${randomBytes(4).toString("hex")}`;
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-managed-db-test-"));
const envFile = path.join(directory, "compose.env");
const caFile = path.join(directory, "server.crt");
const port = 54000 + randomBytes(2).readUInt16BE() % 1000;
const password = () => randomBytes(32).toString("base64url");
const credentials = {
  PTF_MANAGED_POSTGRES_ADMIN_PASSWORD: password(),
  PTF_MANAGED_MIGRATOR_PASSWORD: password(),
  PTF_MANAGED_APP_PASSWORD: password(),
  PTF_MANAGED_WORKER_PASSWORD: password(),
  PTF_MANAGED_OPERATIONS_PASSWORD: password(),
  PTF_MANAGED_BACKUP_PASSWORD: password(),
  PTF_MANAGED_POSTGRES_PORT: String(port),
};
const writeEnv = () => fs.writeFileSync(envFile, `${Object.entries(credentials).map(([key, value]) => `${key}=${value}`).join("\n")}\n`, { mode: 0o600 });
const compose = (...args) => {
  const result = spawnSync("docker", [
    "compose", "-p", project, "--env-file", envFile, "-f", "infra/postgres/managed-test.compose.yml", ...args,
  ], { encoding: "utf8", windowsHide: true, timeout: 180_000 });
  if (result.status !== 0) throw new Error(`Managed PostgreSQL test container failed: ${(result.stderr || result.stdout).trim().slice(0, 1000)}`);
  return result.stdout.trim();
};

writeEnv();
let started = false;
try {
  started = true;
  try {
    compose("up", "-d", "--build", "--wait");
  } catch (error) {
    const logs = spawnSync("docker", [
      "compose", "-p", project, "--env-file", envFile, "-f", "infra/postgres/managed-test.compose.yml", "logs", "--no-color", "postgres",
    ], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
    throw new Error(`${error.message}\n${logs.stdout.trim()}\n${logs.stderr.trim()}`);
  }
  const container = compose("ps", "-q", "postgres");
  const copied = spawnSync("docker", ["cp", `${container}:/var/lib/postgresql/tls/server.crt`, caFile], {
    encoding: "utf8", windowsHide: true, timeout: 30_000,
  });
  if (copied.status !== 0) throw new Error(`Could not retrieve the isolated PostgreSQL test CA: ${copied.stderr.trim()}`);

  const url = (role, secret) => {
    const connection = new URL(`postgresql://${role}:${encodeURIComponent(secret)}@localhost:${port}/protaxfiler`);
    connection.searchParams.set("sslmode", "verify-full");
    connection.searchParams.set("sslrootcert", caFile);
    return connection.toString();
  };
  const env = {
    ...process.env,
    PROTAXFILER_ENV: "staging",
    PROTAXFILER_DATABASE_MODE: "managed",
    PROTAXFILER_DATABASE_HOSTS: "localhost",
    DATABASE_MIGRATION_ROLE: "ptf_managed_migrator",
    DATABASE_APP_ROLE: "ptf_managed_app",
    DATABASE_WORKER_ROLE: "ptf_managed_worker",
    DATABASE_OPERATIONS_ROLE: "ptf_managed_operations",
    DATABASE_BACKUP_ROLE: "ptf_managed_backup",
    DATABASE_MIGRATION_URL: url("ptf_managed_migrator", credentials.PTF_MANAGED_MIGRATOR_PASSWORD),
    DATABASE_URL: url("ptf_managed_app", credentials.PTF_MANAGED_APP_PASSWORD),
    WORKER_DATABASE_URL: url("ptf_managed_worker", credentials.PTF_MANAGED_WORKER_PASSWORD),
    DATABASE_OPERATIONS_URL: url("ptf_managed_operations", credentials.PTF_MANAGED_OPERATIONS_PASSWORD),
    DATABASE_BACKUP_URL: url("ptf_managed_backup", credentials.PTF_MANAGED_BACKUP_PASSWORD),
    PGSSLROOTCERT: caFile,
  };
  const migrated = spawnSync(process.execPath, ["scripts/migrate-postgres.mjs"], {
    env, encoding: "utf8", windowsHide: true, timeout: 120_000,
  });
  assert.equal(migrated.status, 0, `${migrated.stdout}\n${migrated.stderr}`);

  const roles = ["ptf_managed_migrator", "ptf_managed_app", "ptf_managed_worker", "ptf_managed_operations", "ptf_managed_backup"];
  const migrator = new pg.Client(postgresClientConfig(env.DATABASE_MIGRATION_URL, "managed-postgres-test", env));
  await migrator.connect();
  try {
    const latest = await migrator.query("SELECT max(version)::int AS version FROM schema_migrations");
    const latestMigrationVersion = Math.max(...fs.readdirSync(path.join(process.cwd(), "postgres", "migrations"))
      .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
      .map((name) => Number(name.slice(0, 4))));
    assert.equal(latest.rows[0]?.version, latestMigrationVersion, migrated.stdout);
    const flags = await migrator.query("SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=ANY($1)", [roles]);
    assert.equal(flags.rowCount, roles.length);
    assert.ok(flags.rows.every((role) => !role.rolsuper && !role.rolbypassrls));
    const owner = await migrator.query(`SELECT r.rolname FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.proname='app_email_delivery_metrics'`);
    assert.equal(owner.rows[0]?.rolname, "ptf_managed_migrator", `migration output: ${migrated.stdout}`);
    const tls = await migrator.query("SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()");
    assert.equal(tls.rows[0]?.ssl, true);
    const dump = spawnSync("docker", [
      "exec", container, "pg_dump", "--data-only", "--enable-row-security", "-U", "ptf_managed_backup", "-d", "protaxfiler",
    ], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
    assert.equal(dump.status, 0, `restricted backup-role pg_dump failed: ${dump.stderr}`);
  } finally {
    await migrator.end();
  }
  const backup = new pg.Client(postgresClientConfig(env.DATABASE_BACKUP_URL, "managed-zero-demo-count-test", env));
  await backup.connect();
  try {
    const counts = await publicTableCounts(backup);
    assert.ok(counts.some(({ table }) => table === "applications"));
    assert.deepEqual(freshDataFindings(counts, { allowNonEmpty: ["content_items"] }), []);
    assert.ok(counts.find(({ table }) => table === "content_items").count > 0, "migration-seeded preview content is identified for production cleanup");
  } finally {
    await backup.end();
  }

  const connectAs = async (connectionString, name, operation) => {
    const client = new pg.Client(postgresClientConfig(connectionString, name, env));
    await client.connect();
    try {
      const tls = await client.query("SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()");
      assert.equal(tls.rows[0]?.ssl, true);
      return await operation(client);
    } finally {
      await client.end();
    }
  };
  await connectAs(env.DATABASE_URL, "managed-app-test", async (client) => {
    assert.equal((await client.query("SELECT count(*)::int AS n FROM users")).rows[0].n, 0);
  });
  await connectAs(env.WORKER_DATABASE_URL, "managed-worker-test", async (client) => {
    await client.query("SELECT app_heartbeat('worker','managed-test')");
  });
  await connectAs(env.DATABASE_OPERATIONS_URL, "managed-operations-test", async (client) => {
    await client.query("SELECT app_heartbeat('scheduler','managed-test')");
    await client.query("SELECT app_heartbeat('monitor','managed-test')");
    await assert.rejects(client.query("SELECT count(*) FROM email_outbox"), { code: "42501" });
  });
  await connectAs(env.DATABASE_BACKUP_URL, "managed-backup-test", async (client) => {
    assert.equal((await client.query("SELECT count(*)::int AS n FROM email_outbox")).rows[0].n, 0);
    await assert.rejects(client.query("INSERT INTO email_outbox(dedupe_key,recipient,template,title,link,expires_at) VALUES('x','x@invalid','x','x','/',now()+interval '1 day')"), { code: "42501" });
  });
  await connectAs(env.DATABASE_URL, "managed-health-test", async (client) => {
    assert.equal((await client.query("SELECT app_external_services_healthy(60) AS healthy")).rows[0].healthy, true);
  });
  console.log("PASS: managed-role migrations, verified TLS, RLS restrictions, least-privilege backup reads and external health checks.");
} finally {
  if (started) compose("down", "-v", "--remove-orphans");
  fs.rmSync(directory, { recursive: true, force: true });
}
