// Acceptance tests for the SQLite-to-PostgreSQL import, run against a new empty database.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import Database from "better-sqlite3";
import pg from "pg";
import { stableId } from "../scripts/sqlite-import/plan.mjs";
import { createImportTarget } from "./support/import-target.mjs";
import { buildLegacyDataset, datasetFingerprint } from "./support/legacy-fixture.mjs";

const dataset = "acceptance";
let target;
let fixture;
let fingerprint;
let dryRun;
let imported;

const rows = async (sql, values = []) => (await target.database.query(sql, values)).rows;
const total = async (sql, values = []) => Number((await rows(sql, values))[0].total ?? 0);
const id = (table, legacy) => stableId(dataset, table, legacy);
const businessTables = ["users", "profiles", "applications", "documents", "invoices", "invoice_entries", "referrals", "referral_ledger",
  "leads", "support_requests", "application_messages", "user_notifications", "import_id_map"];
const counts = async () => Object.fromEntries(await Promise.all(businessTables.map(async (table) => [table, await total(`SELECT count(*) AS total FROM ${table}`)])));
const storedFiles = (folder) => {
  const directory = path.join(target.dataDirectory, "private-documents-postgres", folder);
  return fs.existsSync(directory) ? fs.readdirSync(directory) : [];
};

/** Runs SQL as the restricted application role with a transaction-local actor. */
async function asActor(actorId, sql, values = []) {
  const client = new pg.Client({ connectionString: target.appUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id',$1,true)", [actorId]);
    const result = await client.query(sql, values);
    await client.query("COMMIT");
    return result.rows;
  } finally {
    await client.end();
  }
}

describe("SQLite to PostgreSQL import", { concurrency: false }, () => {
  before(async () => {
    target = await createImportTarget();
    fixture = buildLegacyDataset({ directory: target.directory, run: target.run, operatorEmail: target.operatorEmail });
    fingerprint = datasetFingerprint(fixture);
  });
  after(async () => { await target?.drop(); });

  test("the command refuses unconfirmed, unrecognised or non-synthetic sources", async () => {
    const before = await counts();
    const bad = path.join(target.directory, "bad.sqlite");
    fs.copyFileSync(fixture.file, bad);
    const source = new Database(bad);
    source.exec("UPDATE users SET email='someone@example.com' WHERE id='noah'");
    source.close();
    const real = target.importData("refused-real", { ...fixture, file: bad });
    assert.equal(real.status, 1);
    assert.match(real.stderr, /outside the reserved \.test domain/);
    const schema = new Database(bad);
    schema.exec("DELETE FROM schema_migrations WHERE version=4");
    schema.close();
    assert.match(target.importData("refused-schema", { ...fixture, file: bad }).stderr, /Unsupported source schema version/);
    assert.deepEqual(await counts(), before);
  });

  test("a dry run reports the outcome and writes nothing", async () => {
    const before = await counts();
    const result = target.importData(dataset, fixture, ["--dry-run", "--accept-legacy-paid-status"]);
    assert.equal(result.status, 0, result.stderr);
    dryRun = result.report;
    assert.equal(dryRun.mode, "dry-run");
    assert.deepEqual(await counts(), before);
    assert.equal(await total("SELECT count(*) AS total FROM import_batches WHERE dataset=$1", [dataset]), 0);
    assert.deepEqual([...storedFiles("objects"), ...storedFiles("quarantine")], []);
  });

  test("a forced failure part-way through rolls back the database and files", async () => {
    const before = await counts();
    await target.database.query(`CREATE FUNCTION test_force_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced import failure'; END $$`);
    await target.database.query("CREATE TRIGGER test_force_failure BEFORE INSERT ON referral_ledger FOR EACH ROW EXECUTE FUNCTION test_force_failure()");
    const result = target.importData(dataset, fixture, ["--accept-legacy-paid-status"]);
    await target.database.query("DROP TRIGGER test_force_failure ON referral_ledger");
    await target.database.query("DROP FUNCTION test_force_failure()");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /forced import failure/);
    assert.deepEqual(await counts(), before);
    assert.deepEqual([...storedFiles("objects"), ...storedFiles("quarantine")], []);
    assert.deepEqual(await rows("SELECT status FROM import_batches WHERE dataset=$1", [dataset]), [{ status: "failed" }]);
    // The notification triggers the import pauses are active again.
    assert.equal(await total("SELECT count(*) AS total FROM pg_trigger WHERE tgname LIKE '%_notify' AND tgenabled<>'O'"), 0);
  });

  test("a missing scanner stops the import", async () => {
    const env = target.env.PROTAXFILER_CLAMSCAN_PATH;
    const daemon = target.env.PROTAXFILER_CLAMD_ADDRESS;
    target.env.PROTAXFILER_CLAMD_ADDRESS = "";
    target.env.PROTAXFILER_CLAMSCAN_PATH = path.join(target.directory, "no-such-scanner");
    const result = target.importData(dataset, fixture);
    if (env === undefined) delete target.env.PROTAXFILER_CLAMSCAN_PATH;
    else target.env.PROTAXFILER_CLAMSCAN_PATH = env;
    target.env.PROTAXFILER_CLAMD_ADDRESS = daemon ?? "";
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no trusted malware scanner/);
    assert.equal(await total("SELECT count(*) AS total FROM users"), 1);
    assert.deepEqual(storedFiles("objects"), []);
  });

  test("the corrected retry imports and reconciles, with every refusal explained", async () => {
    // What a killed run would leave: one correct file in storage, with no database row.
    const orphan = path.join(target.dataDirectory, "private-documents-postgres", "objects", `${id("documents", "w2-v2")}.blob`);
    const source = new Database(fixture.file, { readonly: true });
    const { object_name: objectName } = source.prepare("SELECT object_name FROM documents WHERE id='w2-v2'").get();
    source.close();
    fs.mkdirSync(path.dirname(orphan), { recursive: true });
    fs.copyFileSync(path.join(fixture.documentsDirectory, "objects", objectName), orphan);
    const result = target.importData(dataset, fixture, ["--accept-legacy-paid-status"]);
    assert.equal(result.status, 0, result.stderr);
    imported = result.report;
    assert.deepEqual(imported.imported, dryRun.imported);
    assert.deepEqual(imported.excluded, dryRun.excluded);
    assert.deepEqual(imported.imported, {
      users: 9, profiles: 1, applications: 3, application_household: 1, document_requests: 2, documents: 5, return_reviews: 1,
      preparation_tasks: 1, application_messages: 3, application_events: 4, user_notifications: 1, notification_preferences: 1,
      leads: 3, lead_events: 1, appointments: 1, support_requests: 1, support_messages: 2, invoices: 3, invoice_entries: 5,
      referral_campaigns: 2, referrals: 2, referral_ledger: 3, audit_logs: 3,
    });
    assert.deepEqual(imported.excluded.map((item) => `${item.table}:${item.legacyId}`).sort(), [
      "application_events:e5", "applications:noah-2023", "appointments:clash", "documents:completed-year", "documents:deleted",
      "documents:missing", "documents:tampered", "documents:wrong-owner", "invoices:cross-customer", "invoices:paid-without-date",
      "profiles:duplicate", "referral_ledger:credit-olive", "referral_ledger:olive-adjust", "referrals:from-olive", "settings:theme",
      "users:duplicate",
    ]);
    assert.ok(imported.excluded.every((item) => item.reason.length > 10));
    assert.equal(imported.reconciliation.recordCounts, "matched");
    // The old profile copy is left behind; the filing and its history are not.
    assert.deepEqual(imported.excludedProfileCopies, { filings: 1, fields: { firstName: 1, phone: 1, address: 1 } });
    assert.doesNotMatch(JSON.stringify(imported), /555-0142|Excluded Synthetic Way/);
    assert.equal(await total("SELECT count(*) AS total FROM applications WHERE taxpayer_json<>'{}'::jsonb"), 0);
    assert.equal(await total("SELECT count(*) AS total FROM applications WHERE tax_year=2025 AND status='Awaiting Customer Documents'"), 1);
    assert.equal(imported.intentionallyNotMigrated.auth_sessions, 1);
    assert.equal(imported.intentionallyNotMigrated.mfa_credentials, 1);
    assert.equal(await total("SELECT count(*) AS total FROM import_batches WHERE status='completed'"), 1);
    assert.equal(datasetFingerprint(fixture), fingerprint, "the source database and files are unchanged");
  });

  test("identities and relationships are mapped deterministically, without credentials", async () => {
    const [maria] = await rows("SELECT * FROM users WHERE id=$1", [id("users", "maria")]);
    assert.equal(maria.email, `legacy-maria-${target.run}@synthetic.protaxfiler.test`);
    assert.equal(maria.password_hash, "disabled$imported");
    assert.equal(maria.email_verified_at, null);
    assert.equal(maria.activation_required, true);
    assert.equal(maria.mfa_reenrollment_required, true);
    assert.equal(maria.is_active, true);
    assert.deepEqual(await rows("SELECT role,is_active FROM users WHERE role<>'customer' AND activation_required ORDER BY role"), [
      { role: "administrator", is_active: false }, { role: "tax_preparer", is_active: false }, { role: "tax_reviewer", is_active: false }]);
    for (const table of ["auth_sessions", "password_resets", "mfa_recovery_codes", "identity_verification_policies"]) {
      assert.equal(await total(`SELECT count(*) AS total FROM ${table}`), 0, table);
    }
    assert.equal(await total("SELECT count(*) AS total FROM mfa_credentials"), 0);
    const [filing] = await rows("SELECT * FROM applications WHERE id=$1", [id("applications", "maria-2025")]);
    assert.equal(filing.customer_id, maria.id);
    assert.equal(filing.assigned_preparer_id, id("users", "preparer"));
    assert.equal(await total("SELECT count(*) AS total FROM import_id_map WHERE source_table='users'"), 9);
    assert.deepEqual(await rows("SELECT target_id FROM import_id_map WHERE source_table='applications' AND legacy_id='maria-2025'"), [{ target_id: filing.id }]);
    assert.deepEqual(await rows("SELECT target_id FROM audit_logs WHERE action='invoice.created'"), [{ target_id: id("invoices", "open") }]);
    // Importing history created no new notifications and reconstructed no customer receipt.
    assert.equal(await total("SELECT count(*) AS total FROM user_notifications"), 1);
    assert.deepEqual(await rows("SELECT stage,decision FROM return_reviews"), [{ stage: "quality", decision: "approved" }]);
    assert.equal(await total("SELECT count(*) AS total FROM appointments WHERE ends_at-starts_at=interval '30 minutes'"), 1);
    assert.deepEqual(await rows("SELECT qualifying_event,enabled,reward_value FROM referral_campaigns ORDER BY name"), [
      { qualifying_event: "application_completed", enabled: false, reward_value: 750 },
      { qualifying_event: "invoice_paid", enabled: false, reward_value: 2500 }]);
  });

  test("documents keep ownership, versions and integrity, and were scanned again", async () => {
    const documents = await rows("SELECT d.*,a.customer_id AS owner,a.tax_year AS filing_year FROM documents d JOIN applications a ON a.id=d.application_id");
    assert.equal(documents.length, 5);
    assert.deepEqual(storedFiles("objects").sort(), documents.map((item) => item.object_name).sort());
    assert.deepEqual(storedFiles("quarantine"), []);
    for (const item of documents) {
      const bytes = fs.readFileSync(path.join(target.dataDirectory, "private-documents-postgres", "objects", item.object_name));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), item.sha256);
      assert.equal(bytes.length, item.byte_size);
      assert.equal(item.customer_id, item.owner);
      assert.equal(item.tax_year, item.filing_year);
      assert.ok(["Microsoft Defender", "ClamAV"].includes(item.scan_engine), item.scan_engine);
    }
    const byId = new Map(documents.map((item) => [item.id, item]));
    assert.equal(byId.get(id("documents", "w2-v2")).replaces_document_id, id("documents", "w2-v1"));
    assert.equal(byId.get(id("documents", "w2-v2")).request_id, id("document_requests", "request-done"));
    assert.equal(byId.get(id("documents", "pending")).status, "pending_review");
    assert.equal(byId.get(id("documents", "pending")).sha256, byId.get(id("documents", "copy")).sha256);
    assert.ok(imported.adjusted.some((item) => item.reason.startsWith("Identical content")));
  });

  test("invoice and referral balances match the source exactly", async () => {
    const balance = (legacy) => total("SELECT COALESCE(sum(amount_cents),0) AS total FROM invoice_entries WHERE invoice_id=$1", [id("invoices", legacy)]);
    assert.equal(await balance("open"), 20000);
    assert.equal(await balance("paid"), 0);
    assert.equal(await balance("void"), 0);
    assert.equal(await total("SELECT sum(amount_cents) AS total FROM invoice_entries"), 20000);
    assert.equal(await total("SELECT sum(amount_cents) AS total FROM referral_ledger WHERE user_id=$1", [id("users", "maria")]), 2500);
    assert.equal(await total("SELECT count(*) AS total FROM referral_ledger WHERE user_id=$1", [id("users", "olive")]), 0);
    assert.deepEqual(imported.reconciliation.referralBalances, [{ userId: id("users", "maria"), sourceCents: 2500, postgresCents: 2500 }]);
  });

  test("a repeated import is refused and changes nothing", async () => {
    const before = await counts();
    const files = storedFiles("objects");
    assert.match(target.importData(dataset, fixture).stderr, /this dataset was already imported/);
    assert.match(target.importData("renamed-copy", fixture).stderr, /this source file was already imported/);
    const changed = path.join(target.directory, "changed.sqlite");
    fs.copyFileSync(fixture.file, changed);
    const source = new Database(changed);
    source.exec("UPDATE users SET name='Changed Name' WHERE id='noah'");
    source.close();
    assert.match(target.importData(dataset, { ...fixture, file: changed }).stderr, /this dataset was already imported/);
    // A different dataset name maps to new ids, but every existing account is detected as a duplicate.
    const other = target.importData("second-name", { ...fixture, file: changed }, ["--dry-run"]);
    assert.equal(other.status, 0, other.stderr);
    assert.equal(other.report.imported.users, undefined);
    assert.equal(other.report.imported.invoices, undefined);
    assert.deepEqual(await counts(), before);
    assert.deepEqual(storedFiles("objects"), files);
  });

  test("imported records stay isolated by customer and year, and import history is private", async () => {
    const maria = id("users", "maria");
    const noah = id("users", "noah");
    // Before activation a session cannot exist, but row security must hold on its own.
    assert.deepEqual((await asActor(noah, "SELECT id FROM applications")).map((row) => row.id), [id("applications", "noah-2025")]);
    assert.equal((await asActor(noah, "SELECT id FROM documents WHERE application_id=$1", [id("applications", "maria-2025")])).length, 0);
    assert.equal((await asActor(noah, "SELECT id FROM invoices WHERE customer_id=$1", [maria])).length, 0);
    assert.equal((await asActor(noah, "SELECT id FROM referral_ledger")).length, 0);
    assert.equal((await asActor(noah, "SELECT id FROM support_requests")).length, 0);
    assert.equal((await asActor(maria, "SELECT id FROM leads")).length, 0);
    assert.deepEqual((await asActor(maria, "SELECT DISTINCT tax_year FROM documents ORDER BY 1")).map((row) => row.tax_year), [2024, 2025]);
    // A suspended imported preparer has no role at all.
    assert.equal((await asActor(id("users", "preparer"), "SELECT id FROM applications")).length, 0);
    await assert.rejects(asActor(maria, "SELECT * FROM import_batches"), { code: "42501" });
    await assert.rejects(asActor(maria, "SELECT * FROM import_id_map"), { code: "42501" });
  });

  test("adjustments, cancellation and reward reversal work on imported records", async () => {
    const [{ id: operator }] = await rows("SELECT id FROM users WHERE email=$1", [target.operatorEmail]);
    await target.database.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext,enabled_at) VALUES($1,'test-only',now())", [operator]);
    const sessionHash = createHash("sha256").update(randomUUID()).digest("hex");
    await target.database.query("INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)",
      [sessionHash, operator, Math.floor(Date.now() / 1000) + 3600]);
    await target.database.query("INSERT INTO financial_step_up_grants(session_hash,user_id,expires_at) VALUES($1,$2,now()+interval '5 minutes')",
      [sessionHash, operator]);
    const invoice = id("invoices", "open");
    const balance = () => total("SELECT sum(amount_cents) AS total FROM invoice_entries WHERE invoice_id=$1", [invoice]);
    const credit = () => total("SELECT sum(amount_cents) AS total FROM referral_ledger WHERE user_id=$1", [id("users", "maria")]);
    await assert.rejects(asActor(operator, "SELECT app_adjust_invoice($1,$2,'discount',1500,'Synthetic discount')", [randomUUID(), invoice]), { code: "42501" });
    await asActor(operator, "SELECT app_adjust_invoice_commercial($1,$2,'discount',1500,'Synthetic discount',$3)", [randomUUID(), invoice, sessionHash]);
    assert.equal(await balance(), 18500);
    const redeem = () => asActor(id("users", "maria"), "SELECT app_redeem_credit($1,$2,2500)", [randomUUID(), invoice]);
    // An imported customer holds no role until MFA is enrolled again.
    await assert.rejects(redeem(), { code: "PT404" });
    await target.database.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext,enabled_at) VALUES($1,'test-only',now())", [id("users", "maria")]);
    await redeem();
    assert.equal(await balance(), 16000);
    const referral = id("referrals", "to-noah");
    await assert.rejects(asActor(operator, "SELECT app_reverse_referral($1,'too early')", [referral]), { code: "PT409" });
    await asActor(operator, "SELECT app_cancel_invoice_commercial($1,'Synthetic cancellation',$2)", [invoice, sessionHash]);
    assert.equal(await balance(), 0);
    assert.equal(await credit(), 2500);
    await asActor(operator, "SELECT app_reverse_referral($1,'Synthetic reversal')", [referral]);
    assert.equal(await credit(), 0);
  });
});
