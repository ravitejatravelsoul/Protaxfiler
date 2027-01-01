import { execFileSync } from "node:child_process";
import { randomUUID, scryptSync, randomBytes } from "node:crypto";
import pg from "pg";
import { assertDatabaseLogin, databaseMode, postgresClientConfig } from "../../lib/postgres-config.mjs";
import { freshDataFindings, publicTableCounts, seededPublicContent } from "../../lib/production/zero-demo-audit.mjs";

async function assertOnlyMigrationContent(client, counts) {
  if (!counts.some(({ table }) => table === "content_items")) return;
  const titles = seededPublicContent.map(([title]) => title);
  const bodies = seededPublicContent.map(([, body]) => body);
  const unexpectedContent = await client.query(`
    SELECT count(*)::int AS count FROM public.content_items content
    WHERE content.updated_by IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM unnest($1::text[], $2::text[]) seed(title,body)
      WHERE seed.title=content.title AND seed.body=content.body
    )
  `, [titles, bodies]);
  if (unexpectedContent.rows[0].count) {
    throw new Error("Production initialization refuses unapproved public content.");
  }
}

async function removeMigrationContent(client, counts) {
  if (!counts.some(({ table }) => table === "content_items")) return;
  const titles = seededPublicContent.map(([title]) => title);
  const bodies = seededPublicContent.map(([, body]) => body);
  await client.query(`
    DELETE FROM public.content_items content
    USING unnest($1::text[], $2::text[]) seed(title,body)
    WHERE content.title=seed.title AND content.body=seed.body AND content.updated_by IS NULL
  `, [titles, bodies]);
}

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

const initialGuard = new pg.Client(postgresClientConfig(env.DATABASE_MIGRATION_URL, "protaxfiler-production-init-guard", env));
await initialGuard.connect();
try {
  const counts = await publicTableCounts(initialGuard);
  const findings = freshDataFindings(counts, { allowNonEmpty: ["content_items"] });
  if (findings.length) {
    throw new Error(`Production initialization requires an empty or migration-only database; ${findings.map((item) => item.table).join(", ")} is populated.`);
  }
  if (counts.some(({ table }) => table === "production_initialization")) {
    const initialized = await initialGuard.query("SELECT 1 FROM production_initialization WHERE id=true");
    if (initialized.rowCount) throw new Error("Production initialization has already been completed.");
  }
  await assertOnlyMigrationContent(initialGuard, counts);
} finally {
  await initialGuard.end();
}

const migrationEnv = { ...env };
delete migrationEnv.BOOTSTRAP_ADMIN_EMAIL;
delete migrationEnv.BOOTSTRAP_ADMIN_NAME;
delete migrationEnv.BOOTSTRAP_ADMIN_PASSWORD;
execFileSync(process.execPath, ["scripts/migrate-postgres.mjs"], { stdio: "inherit", env: migrationEnv });

const preparation = new pg.Client(postgresClientConfig(env.DATABASE_MIGRATION_URL, "protaxfiler-production-init-preflight", env));
await preparation.connect();
try {
  const counts = await publicTableCounts(preparation);
  const findings = freshDataFindings(counts, { allowNonEmpty: ["content_items"] });
  if (findings.length) {
    throw new Error(`Production initialization requires a fresh database; ${findings.map((item) => item.table).join(", ")} is populated.`);
  }
  await assertOnlyMigrationContent(preparation, counts);
  await removeMigrationContent(preparation, counts);
  const remaining = freshDataFindings(await publicTableCounts(preparation));
  if (remaining.length) {
    throw new Error(`Production initialization found data after removing migration-only public content: ${remaining.map((item) => item.table).join(", ")}.`);
  }
} finally {
  await preparation.end();
}

execFileSync(process.execPath, ["scripts/production/audit-zero-demo-data.mjs"], {
  stdio: "inherit",
  env: { ...migrationEnv, PRODUCTION_ZERO_DEMO_REQUIRE_FRESH: "true" },
});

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
  const finalCounts = await publicTableCounts(client);
  const postBootstrapFindings = freshDataFindings(finalCounts, { allowNonEmpty: ["users", "audit_logs"] });
  if (postBootstrapFindings.length) {
    throw new Error(`Production bootstrap left unexpected data in: ${postBootstrapFindings.map((item) => item.table).join(", ")}.`);
  }
  const accounts = await client.query(`
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE role='super_administrator')::int AS administrators
    FROM users
  `);
  if (accounts.rows[0].total !== 1 || accounts.rows[0].administrators !== 1) {
    throw new Error("Production bootstrap must create exactly one authorized administrator.");
  }
  await client.query("COMMIT");
  for (const { table, count } of finalCounts) console.log(`TABLE ${table} rows=${count}`);
  console.log("BOOTSTRAP users=1 super_administrators=1 other_users=0; privileged access requires MFA enrollment.");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
