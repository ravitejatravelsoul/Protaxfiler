// Prepares a staging installation. Safe to run again: roles and grants are reasserted,
// migrations already applied are skipped, and existing keys and accounts are kept.
// With --prepare it stops after the roles and buckets: a replacement installation needs
// those before a backup can be restored into it.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import fs from "node:fs";
import pg from "pg";
import { deploymentEnvironment } from "../../lib/deployment.mjs";
import { initialiseKeyring } from "../../scripts/recovery/keys.mjs";

const env = process.env;
if (deploymentEnvironment(env) !== "staging") throw new Error("This setup is for staging only.");
for (const name of ["DATABASE_MIGRATION_URL", "APP_DB_PASSWORD", "WORKER_DB_PASSWORD", "OPS_DB_PASSWORD", "BOOTSTRAP_ADMIN_EMAIL", "BOOTSTRAP_ADMIN_PASSWORD"]) {
  if (!env[name]) throw new Error(`${name} is required.`);
}
const prepare = process.argv.includes("--prepare");
const run = (script) => execFileSync(process.execPath, [script], { stdio: "inherit", env });
const client = new pg.Client({ connectionString: prepare
  ? Object.assign(new URL(env.DATABASE_MIGRATION_URL), { pathname: "/postgres" }).toString() : env.DATABASE_MIGRATION_URL });
await client.connect();
try {
  const role = async (name, password, options) => {
    const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [name])).rowCount;
    await client.query(`${exists ? "ALTER" : "CREATE"} ROLE ${name} LOGIN ${options} PASSWORD ${client.escapeLiteral(password)}`);
  };
  const restricted = "NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT";
  await role("protaxfiler_app", env.APP_DB_PASSWORD, `${restricted} NOBYPASSRLS`);
  await role("protaxfiler_worker", env.WORKER_DB_PASSWORD, `${restricted} NOBYPASSRLS`);
  // Operations must read every row to back it up, and writes only its own records.
  await role("protaxfiler_ops", env.OPS_DB_PASSWORD, "NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT BYPASSRLS");
  if (!prepare) {
    run("scripts/migrate-postgres.mjs");
    // A restored database admits only the application until this is repeated for the others.
    const name = (await client.query("SELECT quote_ident(current_database()) AS name")).rows[0].name;
    await client.query(`GRANT CONNECT ON DATABASE ${name} TO protaxfiler_app,protaxfiler_worker,protaxfiler_ops`);
    await client.query(`
      GRANT pg_read_all_data TO protaxfiler_ops;
      GRANT INSERT, UPDATE ON backup_schedule,backup_jobs,monitor_state,operational_alerts,operational_checks TO protaxfiler_ops;
      GRANT EXECUTE ON FUNCTION app_notify_admins(text,text,text,text,text), app_heartbeat(text,text) TO protaxfiler_ops;
      GRANT EXECUTE ON FUNCTION app_claim_email(integer), app_finish_email(uuid,text,text,integer), app_heartbeat(text,text) TO protaxfiler_worker;
      GRANT USAGE ON SCHEMA public TO protaxfiler_worker;
      UPDATE deployment_policy SET synthetic_only=true, email_outbox=true;`);

    if (!(await client.query("SELECT 1 FROM users WHERE role='super_administrator'")).rowCount) {
      const salt = randomBytes(16);
      const hash = `scrypt$${salt.toString("hex")}$${scryptSync(env.BOOTSTRAP_ADMIN_PASSWORD, salt, 64).toString("hex")}`;
      const id = randomUUID();
      await client.query("INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,$3,'Staging Owner','super_administrator',now())",
        [id, env.BOOTSTRAP_ADMIN_EMAIL, hash]);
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
