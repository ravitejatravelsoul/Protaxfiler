import { execFileSync } from "node:child_process";
import { randomUUID, scryptSync, randomBytes } from "node:crypto";
import pg from "pg";
import { assertDatabaseLogin, databaseMode, postgresClientConfig } from "../../lib/postgres-config.mjs";

const env = process.env;
if (env.PROTAXFILER_ENV !== "production" || databaseMode(env) !== "managed") {
  throw new Error("Production initialization requires PROTAXFILER_ENV=production and managed PostgreSQL.");
}
for (const name of ["ENABLE_DEMO_SEED", "ENABLE_LOCAL_WORKFLOWS"]) {
  if (env[name] !== "false") throw new Error(`${name} must be false before production initialization.`);
}
for (const name of ["DATABASE_MIGRATION_URL", "DATABASE_BACKUP_URL", "BOOTSTRAP_ADMIN_EMAIL", "BOOTSTRAP_ADMIN_NAME", "BOOTSTRAP_ADMIN_PASSWORD"]) {
  if (!env[name]) throw new Error(`${name} is required for the one-time production initialization.`);
}
if (env.STAGING_ALLOWED_EMAILS || env.PROTAXFILER_FAULT_DIR) {
  throw new Error("Staging access lists and fault-injection settings are forbidden during production initialization.");
}

const email = env.BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase();
const name = env.BOOTSTRAP_ADMIN_NAME.trim();
const password = env.BOOTSTRAP_ADMIN_PASSWORD;
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || /@(example\.(com|org|net)|protaxfiler\.test|test|invalid)$/i.test(email)) {
  throw new Error("BOOTSTRAP_ADMIN_EMAIL must be a real, owner-authorized address, not a reserved test address.");
}
if (name.length < 2 || name.length > 160) throw new Error("BOOTSTRAP_ADMIN_NAME must be the authorized administrator's name.");
if (password.length < 20) throw new Error("BOOTSTRAP_ADMIN_PASSWORD must contain at least 20 characters.");
assertDatabaseLogin(env.DATABASE_MIGRATION_URL, "migration", env);
assertDatabaseLogin(env.DATABASE_BACKUP_URL, "backup", env);

const migrationEnv = { ...env };
delete migrationEnv.BOOTSTRAP_ADMIN_EMAIL;
delete migrationEnv.BOOTSTRAP_ADMIN_NAME;
delete migrationEnv.BOOTSTRAP_ADMIN_PASSWORD;
execFileSync(process.execPath, ["scripts/migrate-postgres.mjs"], { stdio: "inherit", env: migrationEnv });
execFileSync(process.execPath, ["scripts/production/audit-zero-demo-data.mjs"], { stdio: "inherit", env: migrationEnv });

const client = new pg.Client(postgresClientConfig(env.DATABASE_MIGRATION_URL, "protaxfiler-production-init", env));
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('protaxfiler-production-initial-admin', 0))");
  const initialized = await client.query("SELECT 1 FROM production_initialization WHERE id=true");
  if (initialized.rowCount) throw new Error("Production initialization has already been completed.");
  const existingAccounts = await client.query("SELECT count(*)::int AS count FROM users");
  if (existingAccounts.rows[0].count !== 0) {
    throw new Error("Initial administrator setup requires an empty users table; no existing accounts were modified.");
  }

  const salt = randomBytes(16);
  const passwordHash = `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 64).toString("hex")}`;
  const administratorId = randomUUID();
  await client.query(
    "INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,$3,$4,'super_administrator',now())",
    [administratorId, email, passwordHash, name]
  );
  await client.query(
    "INSERT INTO audit_logs(actor_id,action,target_id) VALUES($1,'staff.provisioned_production_initial_admin',$2)",
    [administratorId, administratorId]
  );
  await client.query(
    "INSERT INTO production_initialization(id,administrator_id) VALUES(true,$1)",
    [administratorId]
  );
  await client.query("COMMIT");
  console.log("Created the one-time production administrator. Privileged access requires MFA enrollment.");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
