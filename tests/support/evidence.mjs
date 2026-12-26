// Prints the dry-run, failed-run, import and repeat reports for the synthetic dataset.
//   node --env-file=.env.local tests/support/evidence.mjs
import { buildLegacyDataset, datasetFingerprint } from "./legacy-fixture.mjs";
import { createImportTarget } from "./import-target.mjs";

const target = await createImportTarget();
try {
  const fixture = buildLegacyDataset({ directory: target.directory, run: target.run, operatorEmail: target.operatorEmail });
  const before = datasetFingerprint(fixture);
  const count = async () => (await target.database.query(`SELECT (SELECT count(*) FROM users)::int AS users,
    (SELECT count(*) FROM documents)::int AS documents,(SELECT count(*) FROM invoices)::int AS invoices,
    (SELECT count(*) FROM referral_ledger)::int AS ledger`)).rows[0];
  const dry = target.importData("evidence", fixture, ["--accept-legacy-paid-status", "--dry-run"]);
  console.log("DRY RUN", JSON.stringify({ status: dry.status, imported: dry.report?.imported, after: await count() }));
  await target.database.query(`CREATE FUNCTION forced_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced import failure'; END $$;
    CREATE TRIGGER forced_failure BEFORE INSERT ON referral_ledger FOR EACH ROW EXECUTE FUNCTION forced_failure()`);
  const failed = target.importData("evidence", fixture, ["--accept-legacy-paid-status"]);
  console.log("FORCED FAILURE", JSON.stringify({ status: failed.status, stderr: failed.stderr.trim(), after: await count() }));
  await target.database.query("DROP TRIGGER forced_failure ON referral_ledger; DROP FUNCTION forced_failure()");
  const real = target.importData("evidence", fixture, ["--accept-legacy-paid-status"]);
  const report = real.report;
  console.log("IMPORT", JSON.stringify({ status: real.status, sourceCounts: report.sourceCounts, imported: report.imported, documents: report.documents,
    invoiceBalances: report.reconciliation.invoiceBalances.map(({ sourceCents, postgresCents }) => [sourceCents, postgresCents]),
    referralBalances: report.reconciliation.referralBalances.map(({ sourceCents, postgresCents }) => [sourceCents, postgresCents]) }));
  console.log("EXCLUDED"); for (const item of report.excluded) console.log(`  ${item.table}:${item.legacyId} - ${item.reason}`);
  console.log("ADJUSTED"); for (const item of report.adjusted) console.log(`  ${item.table}:${item.legacyId} - ${item.reason}`);
  console.log("NOT MIGRATED", JSON.stringify(report.intentionallyNotMigrated));
  const repeat = target.importData("evidence-again", fixture, ["--accept-legacy-paid-status"]);
  console.log("REPEAT", JSON.stringify({ status: repeat.status, stderr: repeat.stderr.trim() }));
  console.log("SOURCE UNCHANGED", datasetFingerprint(fixture) === before);
} finally {
  await target.drop();
}
