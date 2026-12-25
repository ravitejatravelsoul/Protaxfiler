import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const testDatabase = process.argv.includes("--test");
const connectionString = testDatabase
  ? process.env.DATABASE_TEST_MIGRATION_URL
  : process.env.DATABASE_MIGRATION_URL;

if (!connectionString) {
  throw new Error(testDatabase
    ? "DATABASE_TEST_MIGRATION_URL is required."
    : "DATABASE_MIGRATION_URL is required.");
}

const client = new pg.Client({ connectionString, application_name: "protaxfiler-migrations" });
await client.connect();
try {
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version integer PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const directory = path.join(process.cwd(), "postgres", "migrations");
  const migrations = (await readdir(directory)).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name)).sort();
  for (const name of migrations) {
    const version = Number(name.slice(0, 4));
    const existing = await client.query("SELECT 1 FROM schema_migrations WHERE version=$1", [version]);
    if (existing.rowCount) continue;
    const sql = await readFile(path.join(directory, name), "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations(version) VALUES($1)", [version]);
      await client.query("GRANT USAGE ON SCHEMA public TO protaxfiler_app");
      await client.query("GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO protaxfiler_app");
      await client.query("GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO protaxfiler_app");
      await client.query("COMMIT");
      console.log(`Applied PostgreSQL migration ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  await client.query("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO protaxfiler_app");
  await client.query("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE,SELECT ON SEQUENCES TO protaxfiler_app");
} finally {
  await client.end();
}
