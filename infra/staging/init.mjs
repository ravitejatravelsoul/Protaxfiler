// Prepares a staging installation. Safe to run again: roles and grants are reasserted,
// migrations already applied are skipped, and existing keys and accounts are kept.
// With --prepare it stops after the roles and buckets: a replacement installation needs
// those before a backup can be restored into it.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import fs from "node:fs";
import pg from "pg";
import { deploymentEnvironment } from "../../lib/deployment.mjs";
import { databaseMode, databaseRoles, postgresClientConfig } from "../../lib/postgres-config.mjs";
import { stagingEmailAllowed } from "../../lib/staging-access.mjs";
import { initialiseKeyring } from "../../scripts/recovery/keys.mjs";

const env = process.env;
if (deploymentEnvironment(env) !== "staging") throw new Error("This setup is for staging only.");
const roles = databaseRoles(env);
const managed = databaseMode(env) === "managed";
for (const name of ["DATABASE_MIGRATION_URL", "BOOTSTRAP_ADMIN_EMAIL", "BOOTSTRAP_ADMIN_PASSWORD"]) {
  if (!env[name]) throw new Error(`${name} is required.`);
}
if (!managed) {
  for (const name of ["APP_DB_PASSWORD", "WORKER_DB_PASSWORD", "OPS_DB_PASSWORD", "BACKUP_DB_PASSWORD"]) {
    if (!env[name]) throw new Error(`${name} is required.`);
  }
}
if (!stagingEmailAllowed(env.BOOTSTRAP_ADMIN_EMAIL, env)) {
  throw new Error("BOOTSTRAP_ADMIN_EMAIL must be included in STAGING_ALLOWED_EMAILS.");
}
const prepare = process.argv.includes("--prepare");
const run = (script) => execFileSync(process.execPath, [script], { stdio: "inherit", env });
const migrationUrl = new URL(env.DATABASE_MIGRATION_URL);
if (prepare && !managed) migrationUrl.pathname = "/postgres";
const client = new pg.Client(postgresClientConfig(migrationUrl.toString(), "protaxfiler-staging-init", env));
await client.connect();
try {
  const role = async (name, password, options) => {
    const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [name])).rowCount;
    if (managed) {
      if (!exists) throw new Error(`Managed PostgreSQL role ${name} must be provisioned before staging setup.`);
      return;
    }
    await client.query(`${exists ? "ALTER" : "CREATE"} ROLE "${name}" LOGIN ${options} PASSWORD ${client.escapeLiteral(password)}`);
  };
  const restricted = "NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT";
  await role(roles.app, env.APP_DB_PASSWORD, `${restricted} NOBYPASSRLS`);
  await role(roles.worker, env.WORKER_DB_PASSWORD, `${restricted} NOBYPASSRLS`);
  await role(roles.operations, env.OPS_DB_PASSWORD, `${restricted} NOBYPASSRLS`);
  await role(roles.backup, env.BACKUP_DB_PASSWORD, `${restricted} NOBYPASSRLS`);
  if (!prepare) {
    run("scripts/migrate-postgres.mjs");
    await client.query(`
      UPDATE deployment_policy SET synthetic_only=true, email_outbox=true;`);

    if (!(await client.query("SELECT 1 FROM users WHERE role='super_administrator'")).rowCount) {
      const salt = randomBytes(16);
      const hash = `scrypt$${salt.toString("hex")}$${scryptSync(env.BOOTSTRAP_ADMIN_PASSWORD, salt, 64).toString("hex")}`;
      const id = randomUUID();
      await client.query("INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,$3,'Staging Owner','super_administrator',now())",
        [id, env.BOOTSTRAP_ADMIN_EMAIL, hash]);
      await client.query("SELECT set_config('app.user_id',$1,false)", [id]);
      await client.query("INSERT INTO audit_logs(actor_id,action,target_id) VALUES($1,'staff.provisioned_staging_setup',$2)", [id, id]);
      console.log("Created the first staging administrator. MFA is enrolled at first sign-in.");
    }
  }
} finally {
  await client.end();
}
run("scripts/init-storage.mjs");
const keyring = "/var/ptf/keys/keyring.json";
// A replacement brings its keyring with it; a new one could not read the backup.
if (!prepare && !fs.existsSync(keyring)) {
  initialiseKeyring(keyring);
  console.log("Created the staging backup keyring.");
}
