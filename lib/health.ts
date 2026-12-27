import fs from "node:fs";
import path from "node:path";
import { documentStore } from "@/lib/document-storage";
import { pgQuery } from "@/lib/postgres";
import { scannerStatus } from "@/lib/scanner.mjs";

// Dependency checks shared by the public health endpoint and the administrator view.
// They report states and dates only: never addresses, credentials or customer data.

const maximumSignatureAgeHours = () => Number(process.env.PROTAXFILER_SIGNATURE_MAX_AGE_HOURS) || 72;

function expectedMigration(): number {
  const files = fs.readdirSync(path.join(/*turbopackIgnore: true*/ process.cwd(), "postgres", "migrations"));
  return Math.max(...files.filter((name) => name.endsWith(".sql")).map((name) => Number(name.slice(0, 4))));
}

export async function dependencyHealth() {
  const [database, storage, scanner] = await Promise.all([
    pgQuery<{ version: number | null; backup_verified_within_day: boolean; reconciliation_clean: boolean }>(
      "SELECT (SELECT max(version) FROM schema_migrations) AS version,s.* FROM app_readiness_summary() s")
      .then((result) => result.rows[0], () => null),
    Promise.resolve().then(() => documentStore()).then(async (store) => {
      await store.check();
      return { available: true, kind: store.kind };
    }).catch(() => ({ available: false, kind: process.env.DOCUMENT_STORAGE === "s3" ? "s3" as const : "filesystem" as const })),
    scannerStatus(),
  ]);
  const expected = expectedMigration();
  const signatureAgeHours = scanner.signatureDate ? Math.max(0, Math.round((Date.now() - Date.parse(scanner.signatureDate)) / 3_600_000)) : null;
  return {
    database: { connected: database !== null },
    migrations: { applied: database?.version ?? null, expected, current: database?.version === expected },
    storage,
    scanner: {
      reachable: scanner.reachable, engine: scanner.engine, signatureVersion: scanner.signatureVersion,
      signatureDate: scanner.signatureDate, signatureAgeHours,
      signaturesFresh: signatureAgeHours !== null && signatureAgeHours <= maximumSignatureAgeHours(),
    },
    backup: { verifiedWithinDay: database?.backup_verified_within_day ?? false },
    documents: { reconciliationClean: database?.reconciliation_clean ?? false },
  };
}
