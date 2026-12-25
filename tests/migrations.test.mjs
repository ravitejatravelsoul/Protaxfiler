import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import Database from "better-sqlite3";

const migrationsDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");

test("ordered migrations build the local workflow schema and indexes", () => {
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
    const files = fs.readdirSync(migrationsDirectory)
      .filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(file))
      .sort();
    assert.deepEqual(files, ["0001_initial_schema.sql", "0002_initial_indexes.sql", "0003_secure_tax_workflows.sql", "0004_business_platform.sql"]);

    for (const file of files) {
      const version = Number(file.slice(0, 4));
      db.transaction(() => {
        db.exec(fs.readFileSync(path.join(migrationsDirectory, file), "utf8"));
        db.prepare("INSERT INTO schema_migrations(version) VALUES (?)").run(version);
      })();
    }

    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
    for (const table of ["users", "profiles", "applications", "documents", "messages", "audit_logs", "leads", "referrals", "referral_ledger", "invoices", "support_requests", "support_messages", "settings", "auth_sessions", "password_resets", "mfa_credentials", "mfa_recovery_codes", "application_household", "application_events", "document_requests", "preparation_tasks", "referral_redemptions", "user_notifications", "notification_preferences"]) {
      assert.ok(tables.has(table), `missing table ${table}`);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get().count, 4);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  } finally {
    db.close();
  }
});

test("secure workflow tables enforce tenant relationships and one-time referral redemption", () => {
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
    const files = fs.readdirSync(migrationsDirectory)
      .filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(file))
      .sort();
    for (const file of files) {
      db.exec(fs.readFileSync(path.join(migrationsDirectory, file), "utf8"));
    }

    const insertUser = db.prepare("INSERT INTO users (id,email,password_hash,name,role,email_verified_at,referral_code) VALUES (?,?,? ,? ,?,CURRENT_TIMESTAMP,?)");
    insertUser.run("customer-a", "a@example.test", "test-hash", "Customer A", "customer", "REF-A");
    insertUser.run("customer-b", "b@example.test", "test-hash", "Customer B", "customer", "REF-B");
    insertUser.run("preparer-a", "preparer@example.test", "test-hash", "Preparer", "tax_preparer", null);
    insertUser.run("reviewer-a", "reviewer@example.test", "test-hash", "Reviewer", "tax_reviewer", null);

    const insertApplication = db.prepare("INSERT INTO applications (id,customer_id,tax_year,filing_type,assigned_preparer_id,assigned_reviewer_id) VALUES (?,?,?,'Original return','preparer-a','reviewer-a')");
    insertApplication.run("app-a-2025", "customer-a", 2025);
    insertApplication.run("app-b-2025", "customer-b", 2025);
    assert.throws(() => insertApplication.run("app-a-2025-duplicate", "customer-a", 2025), /UNIQUE constraint failed/);

    db.prepare("INSERT INTO application_household (id,application_id,member_type,first_name,last_name,relationship,tax_year) VALUES ('dep-a','app-a-2025','dependent','Synthetic','Child','child',2025)").run();
    assert.throws(() => db.prepare("INSERT INTO application_household (id,application_id,member_type,first_name,last_name,relationship,tax_year) VALUES ('bad-dep','app-a-2025','other','Synthetic','Other','other',2025)").run(), /CHECK constraint failed/);

    db.prepare("INSERT INTO documents (id,application_id,customer_id,category,tax_year,safe_name,object_name,mime_type,byte_size,sha256,uploaded_by,scan_engine,scanned_at) VALUES ('doc-a','app-a-2025','customer-a','W-2',2025,'W-2 v1','doc-a.blob','application/pdf',100,'hash','customer-a','Microsoft Defender',CURRENT_TIMESTAMP)").run();
    assert.throws(() => db.prepare("INSERT INTO documents (id,application_id,customer_id,category,tax_year,safe_name,object_name,mime_type,byte_size,sha256) VALUES ('doc-cross','app-a-2025','customer-b','W-2',2025,'W-2','doc-cross.blob','application/pdf',100,'hash')").run(), /document application\/customer\/tax-year mismatch/);
    assert.throws(() => db.prepare("INSERT INTO documents (id,application_id,customer_id,category,tax_year,safe_name,object_name,mime_type,byte_size,sha256) VALUES ('doc-wrong-year','app-a-2025','customer-a','W-2',2024,'W-2','doc-wrong-year.blob','application/pdf',100,'hash')").run(), /document application\/customer\/tax-year mismatch/);

    db.prepare("INSERT INTO referral_campaigns (id,name,enabled,reward_type,reward_value,qualifying_event,terms) VALUES ('campaign','Synthetic campaign',1,'fixed',25,'application_completed','Test only')").run();
    db.prepare("INSERT INTO referrals (id,campaign_id,referrer_id,referred_user_id,referral_code,status) VALUES ('referral','campaign','customer-a','customer-b','REF-A','approved')").run();
    db.prepare("INSERT INTO referral_ledger (id,referral_id,user_id,entry_type,amount,idempotency_key,note,created_by) VALUES ('credit','referral','customer-a','credit',25,'referral:credit','Synthetic credit','preparer-a')").run();
    db.prepare("INSERT INTO referral_redemptions (id,user_id,ledger_entry_id,amount,idempotency_key,created_by) VALUES ('redemption','customer-a','credit',25,'credit:redemption','customer-a')").run();
    assert.throws(() => db.prepare("INSERT INTO referral_redemptions (id,user_id,ledger_entry_id,amount,idempotency_key,created_by) VALUES ('redemption-duplicate','customer-a','credit',25,'credit:redemption-duplicate','customer-a')").run(), /UNIQUE constraint failed/);
    db.prepare("INSERT INTO audit_logs (actor_id,action,target_id) VALUES ('customer-a','test.event','target')").run();
    assert.throws(() => db.prepare("UPDATE audit_logs SET action='tampered' WHERE action='test.event'").run(), /audit logs are append-only/);
    assert.throws(() => db.prepare("DELETE FROM audit_logs WHERE action='test.event'").run(), /audit logs are append-only/);
    db.prepare("INSERT INTO user_notifications (id,user_id,category,title,message,href,source_key) VALUES ('notice-a','customer-a','documents','Document reviewed','An update is available.','/documents','test:notice-a')").run();
    assert.throws(() => db.prepare("INSERT INTO user_notifications (id,user_id,category,title,message,href,source_key) VALUES ('notice-b','customer-b','documents','Document reviewed','An update is available.','/documents','test:notice-a')").run(), /UNIQUE constraint failed/);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  } finally {
    db.close();
  }
});

test("application questionnaire and household records survive a database close and reopen", () => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "protaxfiler-persistence-"));
  const databasePath = path.join(temporaryDirectory, "workflow.sqlite");
  let db = new Database(databasePath);
  try {
    db.pragma("foreign_keys = ON");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
    const files = fs.readdirSync(migrationsDirectory)
      .filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(file))
      .sort();
    for (const file of files) db.exec(fs.readFileSync(path.join(migrationsDirectory, file), "utf8"));

    db.prepare("INSERT INTO users (id,email,password_hash,name,role,email_verified_at) VALUES ('customer-restart','restart@example.test','test-hash','Synthetic Restart','customer',CURRENT_TIMESTAMP)").run();
    db.prepare("INSERT INTO applications (id,customer_id,tax_year,status,progress,questionnaire_json) VALUES ('filing-restart','customer-restart',2025,'In Progress',40,?)")
      .run(JSON.stringify({ filingStatus: "Married filing jointly", incomeSources: ["W-2 wages"] }));
    db.prepare("INSERT INTO application_household (id,application_id,member_type,first_name,last_name,relationship,tax_year) VALUES ('spouse-restart','filing-restart','spouse','Taylor','Synthetic','spouse',2025)").run();
    db.close();

    db = new Database(databasePath);
    db.pragma("foreign_keys = ON");
    const filing = db.prepare("SELECT status,questionnaire_json FROM applications WHERE id='filing-restart'").get();
    assert.equal(filing.status, "In Progress");
    assert.deepEqual(JSON.parse(filing.questionnaire_json), { filingStatus: "Married filing jointly", incomeSources: ["W-2 wages"] });
    assert.equal(db.prepare("SELECT first_name FROM application_household WHERE id='spouse-restart'").get().first_name, "Taylor");
  } finally {
    if (db.open) db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
