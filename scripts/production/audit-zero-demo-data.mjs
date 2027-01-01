import pg from "pg";
import { assertDatabaseLogin, databaseRoles, postgresClientConfig } from "../../lib/postgres-config.mjs";

const env = process.env;
if (env.PROTAXFILER_ENV !== "production" || env.PROTAXFILER_DATABASE_MODE !== "managed") {
  throw new Error("The zero-demo-data audit requires an explicitly configured managed production database.");
}
if (!env.DATABASE_BACKUP_URL) throw new Error("DATABASE_BACKUP_URL is required for the read-only audit.");
assertDatabaseLogin(env.DATABASE_BACKUP_URL, "backup", env);
const roles = databaseRoles(env);
const client = new pg.Client(postgresClientConfig(env.DATABASE_BACKUP_URL, "protaxfiler-zero-demo-audit", env));
const findings = [];
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const markers = [
  "customer-demo",
  "preparer-demo",
  "reviewer-demo",
  "admin-demo",
  "demo-campaign",
  "app-2025",
  "demo@protaxfiler.test",
  "fictional local demo campaign",
  "protaxfiler-synthetic",
];

await client.connect();
try {
  const tables = await client.query(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema='public' AND table_type='BASE TABLE'
    ORDER BY table_name
  `);
  for (const { table_name: table } of tables.rows) {
    const result = await client.query(
      `SELECT count(*)::text AS count FROM public.${quote(table)}
       WHERE lower(to_jsonb(public.${quote(table)})::text) LIKE ANY($1::text[])`,
      [markers.map((marker) => `%${marker}%`)]
    );
    const count = Number(result.rows[0]?.count ?? 0);
    if (count) findings.push({ table, kind: "known demo or synthetic marker", count });
  }

  const emailColumns = await client.query(`
    SELECT table_name,column_name FROM information_schema.columns
    WHERE table_schema='public' AND data_type IN ('text','character varying')
      AND column_name IN ('email','recipient')
    ORDER BY table_name,column_name
  `);
  for (const { table_name: table, column_name: column } of emailColumns.rows) {
    const result = await client.query(
      `SELECT count(*)::text AS count FROM public.${quote(table)}
       WHERE lower(${quote(column)}) ~ $1`,
      ["@(example\\.(com|org|net)|protaxfiler\\.test|test|invalid)$"]
    );
    const count = Number(result.rows[0]?.count ?? 0);
    if (count) findings.push({ table, kind: "reserved test email address", count });
  }
} finally {
  await client.end();
}

if (findings.length) {
  for (const finding of findings) {
    console.error(`FAIL ${finding.table}: ${finding.count} ${finding.kind} record(s).`);
  }
  throw new Error("Production contains demo or synthetic data; release is blocked.");
}

console.log(`Zero-demo-data audit passed using the restricted ${roles.backup} role.`);
