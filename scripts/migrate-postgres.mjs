import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { assertDatabaseLogin, databaseMode, databaseRoles, postgresClientConfig, rewriteMigrationRoles } from "../lib/postgres-config.mjs";

const testDatabase = process.argv.includes("--test");
const connectionString = testDatabase
  ? process.env.DATABASE_TEST_MIGRATION_URL
  : process.env.DATABASE_MIGRATION_URL;

if (!connectionString) {
  throw new Error(testDatabase
    ? "DATABASE_TEST_MIGRATION_URL is required."
    : "DATABASE_MIGRATION_URL is required.");
}

const roles = databaseRoles();
assertDatabaseLogin(connectionString, "migration");
const client = new pg.Client(postgresClientConfig(connectionString, "protaxfiler-migrations"));
await client.connect();
try {
  if (databaseMode() === "local") {
    for (const role of [roles.worker, roles.operations, roles.backup]) {
      if (!(await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role])).rowCount) {
        await client.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
      }
    }
  }
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version integer PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  await client.query(`GRANT SELECT ON schema_migrations TO "${roles.app}"`);
  const directory = path.join(process.cwd(), "postgres", "migrations");
  const migrations = (await readdir(directory)).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name)).sort();
  for (const name of migrations) {
    const version = Number(name.slice(0, 4));
    const existing = await client.query("SELECT 1 FROM schema_migrations WHERE version=$1", [version]);
    if (existing.rowCount) continue;
    const sql = rewriteMigrationRoles(await readFile(path.join(directory, name), "utf8"));
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations(version) VALUES($1)", [version]);
      await client.query("COMMIT");
      console.log(`Applied PostgreSQL migration ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  await client.end();
}
