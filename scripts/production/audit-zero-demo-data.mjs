import pg from "pg";
import { assertDatabaseLogin, databaseRoles, postgresClientConfig } from "../../lib/postgres-config.mjs";
import { createDocumentStore, storageConfig } from "../../lib/object-store.mjs";
import { freshDataFindings, publicTableCounts } from "../../lib/production/zero-demo-audit.mjs";

const env = process.env;
if (env.PROTAXFILER_ENV !== "production" || env.PROTAXFILER_DATABASE_MODE !== "managed") {
  throw new Error("The zero-demo-data audit requires an explicitly configured managed production database.");
}
if (!env.DATABASE_BACKUP_URL) throw new Error("DATABASE_BACKUP_URL is required for the read-only audit.");
if (!env.S3_AUDIT_ACCESS_KEY_ID || !env.S3_AUDIT_SECRET_ACCESS_KEY) {
  throw new Error("Read-only S3_AUDIT_ACCESS_KEY_ID and S3_AUDIT_SECRET_ACCESS_KEY credentials are required for storage inventory.");
}
if (env.PRODUCTION_ZERO_DEMO_REQUIRE_FRESH && !["true", "false"].includes(env.PRODUCTION_ZERO_DEMO_REQUIRE_FRESH)) {
  throw new Error("PRODUCTION_ZERO_DEMO_REQUIRE_FRESH must be true or false.");
}
assertDatabaseLogin(env.DATABASE_BACKUP_URL, "backup", env);
const roles = databaseRoles(env);
const client = new pg.Client(postgresClientConfig(env.DATABASE_BACKUP_URL, "protaxfiler-zero-demo-audit", env));
const storageEnv = {
  ...env,
  DOCUMENT_STORAGE: env.DOCUMENT_STORAGE || "s3",
  S3_ACCESS_KEY_ID: env.S3_AUDIT_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY: env.S3_AUDIT_SECRET_ACCESS_KEY,
};
if (storageConfig(storageEnv).kind !== "s3") throw new Error("Production storage inventory requires private S3-compatible storage.");
const store = createDocumentStore(storageEnv, "");
const findings = [];
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const markers = [
  "demo",
  "synthetic",
  "fixture",
  "sample",
  "test-customer",
  "test-payment",
  "test-transaction",
  "customer-demo",
  "preparer-demo",
  "reviewer-demo",
  "admin-demo",
  "demo-campaign",
  "app-2025",
  "demo@protaxfiler.test",
  "fictional local demo campaign",
  "protaxfiler-synthetic",
  "local demo",
  "this prototype",
  "fictional data only",
  "production security and legal reviews are still required",
];

await client.connect();
try {
  const tableCounts = await publicTableCounts(client);
  for (const { table, count } of tableCounts) {
    console.log(`TABLE ${table} rows=${count}`);
  }
  if (env.PRODUCTION_ZERO_DEMO_REQUIRE_FRESH === "true") {
    for (const finding of freshDataFindings(tableCounts)) {
      findings.push({ table: finding.table, kind: "unexpected row in fresh production database", count: finding.count });
    }
  }

  for (const { table } of tableCounts) {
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
      ["(^|[.+_-])(demo|test|testing|sample|synthetic|fixture|fake|dummy|example)([.+_-]|@)|@(example\\.(com|org|net)|protaxfiler\\.test|test|invalid|localhost)$"]
    );
    const count = Number(result.rows[0]?.count ?? 0);
    if (count) findings.push({ table, kind: "reserved test email address", count });
  }
} finally {
  await client.end();
}

await store.check();
const inventory = await store.inventory();
for (const area of ["quarantine", "documents"]) {
  const summary = inventory[area];
  console.log(`STORAGE ${area} objects=${summary.objects} bytes=${summary.bytes}`);
  if (env.PRODUCTION_ZERO_DEMO_REQUIRE_FRESH === "true" && summary.objects > 0) {
    findings.push({ table: `storage:${area}`, kind: "objects present in fresh production storage", count: summary.objects });
  }
}
console.log("Storage inventory omits object keys; private/public access policy must be verified in the provider console.");

if (findings.length) {
  for (const finding of findings) {
    console.error(`FAIL ${finding.table}: ${finding.count} ${finding.kind} record(s).`);
  }
  throw new Error("Production contains demo or synthetic data; release is blocked.");
}

console.log(`Zero-demo-data audit passed using the restricted ${roles.backup} role.`);
