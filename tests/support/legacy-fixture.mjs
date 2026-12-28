// Builds an isolated synthetic SQLite-mode dataset (database plus private documents)
// that exercises every imported domain, including records that must be refused.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export const password = "Synthetic-Imported-Password-2026!";
export const emails = (run) => Object.fromEntries(
  ["maria", "noah", "liam", "suspended", "olive", "quinn", "preparer", "reviewer", "admin"]
    .map((name) => [name, `legacy-${name}-${run}@synthetic.protaxfiler.test`]));

const pdf = (label) => Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Synthetic (${label}) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @param {{ directory: string, run: string, operatorEmail: string, bulk?: number }} options */
export function buildLegacyDataset({ directory, run, operatorEmail, bulk = 0 }) {
  const file = path.join(directory, "legacy.sqlite");
  const documentsDirectory = path.join(directory, "private-documents");
  fs.mkdirSync(path.join(documentsDirectory, "objects"), { recursive: true });
  const db = new Database(file);
  const migrations = path.join(process.cwd(), "migrations");
  db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
  for (const name of fs.readdirSync(migrations).filter((item) => item.endsWith(".sql")).sort()) {
    db.exec(fs.readFileSync(path.join(migrations, name), "utf8"));
    db.prepare("INSERT OR IGNORE INTO schema_migrations(version) VALUES (?)").run(Number(name.slice(0, 4)));
  }
  const insert = (table, row) => db.prepare(
    `INSERT INTO ${table}(${Object.keys(row).join(",")}) VALUES(${Object.keys(row).map(() => "?").join(",")})`).run(...Object.values(row));
  const at = (minute) => `2025-03-01 ${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00`;
  const address = emails(run);

  db.transaction(() => {
    // Identities. "duplicate" reuses the operator's address and must be refused.
    const user = (id, email, name, role, extra = {}) => insert("users",
      { id, email, name, role, password_hash: "scrypt$legacy$legacy", email_verified_at: at(1), created_at: at(1), ...extra });
    user("maria", address.maria, "Maria Legacy", "customer", { referral_code: `MARIA-${run}`.toUpperCase() });
    user("noah", address.noah, "Noah Legacy", "customer");
    user("liam", address.liam, "Liam Legacy", "customer");
    user("suspended", address.suspended, "Sasha Suspended", "customer", { is_active: 0 });
    user("olive", address.olive, "Olive Unreconciled", "customer");
    user("quinn", address.quinn, "Quinn Legacy", "customer");
    user("preparer", address.preparer, "Pat Preparer", "tax_preparer");
    user("reviewer", address.reviewer, "Robin Reviewer", "tax_reviewer");
    user("admin", address.admin, "Avery Administrator", "administrator");
    user("duplicate", operatorEmail, "Duplicate Person", "customer");
    insert("profiles", { user_id: "maria", data_json: JSON.stringify({ firstName: "Maria", lastName: "Legacy", occupation: "Synthetic designer", phone: "555-0100" }) });
    insert("profiles", { user_id: "duplicate", data_json: "{}" });

    const filing = (id, customer, year, status, extra = {}) => insert("applications", {
      id, customer_id: customer, tax_year: year, status, progress: 60, filing_type: "Original return", filing_scope: "Federal",
      questionnaire_json: JSON.stringify({ filingStatus: "Single", incomeSources: ["W-2 wages"], notes: `Legacy notes ${year}` }),
      taxpayer_json: "{}", assigned_preparer_id: "preparer", assigned_reviewer_id: "reviewer", created_at: at(2), updated_at: at(90), ...extra,
    });
    filing("maria-2025", "maria", 2025, "Customer Acknowledged Review", { submitted_at: at(10) });
    filing("maria-2024", "maria", 2024, "In Preparation");
    // With a whole-profile copy as old versions stored it, which the import must not carry over.
    filing("noah-2025", "noah", 2025, "Awaiting Customer Documents",
      { taxpayer_json: JSON.stringify({ firstName: "Noah", phone: "555-0142", address: "9 Excluded Synthetic Way" }) });
    filing("noah-2023", "noah", 2023, "Completed");
    insert("application_household", { id: "spouse", application_id: "maria-2025", member_type: "spouse", first_name: "Sam", last_name: "Legacy", relationship: "Spouse", tax_year: 2025 });
    for (const [id, application, actor, type, from, to, minute] of [
      ["e1", "maria-2025", "maria", "filing.created", null, "Draft", 2],
      ["e2", "maria-2025", "maria", "filing.submitted", "In Progress", "Submitted", 10],
      ["e3", "maria-2025", "maria", "customer.review_acknowledged", "Ready for Customer Review", "Customer Acknowledged Review", 90],
      ["e4", "noah-2025", "preparer", "document.requested", null, null, 20],
      ["e5", "noah-2023", "preparer", "filing.status_changed", "In Preparation", "Completed", 30],
    ]) insert("application_events", { id, application_id: application, actor_id: actor, event_type: type, from_status: from, to_status: to, details_json: "{}", created_at: at(minute) });

    insert("document_requests", { id: "request-done", application_id: "maria-2025", requested_by: "preparer", category: "W-2", instructions: "Send a clearer synthetic W-2.", status: "fulfilled", fulfilled_at: at(40), created_at: at(20) });
    insert("document_requests", { id: "request-open", application_id: "noah-2025", requested_by: "preparer", category: "1099", instructions: "Send the synthetic 1099.", status: "open", created_at: at(20) });

    const document = (id, customer, application, year, category, status, version, extra = {}, content = pdf(`${run} ${id}`)) => {
      const objectName = `${randomUUID()}.blob`;
      const { missing, tamper, ...columns } = extra;
      if (!missing) fs.writeFileSync(path.join(documentsDirectory, "objects", objectName), tamper ? pdf("tampered after upload, much longer than before") : content);
      insert("documents", {
        id, application_id: application, customer_id: customer, category, tax_year: year, safe_name: `${category} v${version}`,
        object_name: objectName, mime_type: "application/pdf", byte_size: content.length, sha256: hash(content), status,
        version_number: version, uploaded_by: customer, scan_engine: "legacy-unverified", created_at: at(20 + version), ...columns,
      });
    };
    document("w2-v1", "maria", "maria-2025", 2025, "W-2", "superseded", 1);
    document("w2-v2", "maria", "maria-2025", 2025, "W-2", "approved", 2,
      { replaces_document_id: "w2-v1", request_id: "request-done", reviewed_by: "preparer", reviewed_at: at(45) });
    db.prepare("UPDATE document_requests SET fulfilled_by_document_id='w2-v2' WHERE id='request-done'").run();
    document("return-v1", "maria", "maria-2025", 2025, "Prepared return", "approved", 1,
      { uploaded_by: "preparer", reviewed_by: "reviewer", reviewed_at: at(80), review_note: "Synthetic quality note." });
    const shared = pdf(`${run} shared content`);
    document("pending", "maria", "maria-2024", 2024, "Other supporting document", "pending_security_scan", 1, {}, shared);
    document("copy", "noah", "noah-2025", 2025, "Other supporting document", "pending_review", 1, {}, shared);
    document("missing", "noah", "noah-2025", 2025, "W-2", "approved", 1, { missing: true });
    document("tampered", "noah", "noah-2025", 2025, "1098", "approved", 1, { tamper: true });
    document("deleted", "noah", "noah-2025", 2025, "1099", "approved", 1, { deleted_at: at(50) });
    document("completed-year", "noah", "noah-2023", 2023, "W-2", "approved", 1);
    // Corrupted legacy data that today's triggers would refuse.
    db.exec("DROP TRIGGER documents_tenant_insert; DROP TRIGGER invoice_tenant_insert;");
    document("wrong-owner", "noah", "maria-2025", 2025, "W-2", "approved", 1);

    insert("preparation_tasks", { id: "task", application_id: "maria-2024", assigned_to: "preparer", title: "Synthetic reconciliation", details: "Check the synthetic W-2.", status: "in_progress", created_by: "preparer" });
    insert("messages", { id: "m1", application_id: "maria-2025", sender_id: "maria", recipient_id: "preparer", body: "Legacy question about the synthetic W-2.", created_at: at(60) });
    insert("messages", { id: "m2", application_id: "maria-2025", sender_id: "preparer", recipient_id: "maria", body: "Legacy answer from the preparer.", created_at: at(61) });
    insert("messages", { id: "m3", application_id: "maria-2025", sender_id: "preparer", recipient_id: "admin", body: "Legacy internal staff remark.", visibility: "internal", created_at: at(62) });
    insert("user_notifications", { id: "n1", user_id: "maria", category: "documents", title: "Legacy document reviewed", message: "A synthetic document was reviewed.", href: "/documents", source_key: "document-review:w2-v2", created_at: at(46) });
    insert("notification_preferences", { user_id: "maria", category: "referrals", enabled: 0 });

    const lead = (id, email, status, extra = {}) => insert("leads",
      { id, name: `${id} Prospect`, email, service: "General inquiry", note: `Synthetic inquiry ${id}.`, status, created_at: at(5), ...extra });
    lead("booked", `lead-booked-${run}@synthetic.protaxfiler.test`, "Qualified",
      { assigned_staff_id: "preparer", appointment_at: "2031-04-01T14:00:00.000Z", appointment_timezone: "America/New_York", internal_note: "Legacy internal lead note." });
    lead("fresh", `lead-fresh-${run}@synthetic.protaxfiler.test`, "New");
    lead("clash", `lead-clash-${run}@synthetic.protaxfiler.test`, "Contacted",
      { assigned_staff_id: "preparer", appointment_at: "2031-04-01T14:15:00.000Z", appointment_timezone: "America/New_York" });

    insert("support_requests", { id: "case", customer_id: "maria", subject: "Legacy support subject", body: "Synthetic legacy support body.", category: "documents", priority: "high", status: "in_progress", assigned_staff_id: "preparer", due_at: at(200), created_at: at(70) });
    insert("support_messages", { id: "s1", request_id: "case", author_id: "preparer", visibility: "customer", body: "Legacy support reply.", created_at: at(71) });
    insert("support_messages", { id: "s2", request_id: "case", author_id: "admin", visibility: "internal", body: "Legacy internal support note.", created_at: at(72) });

    insert("invoices", { id: "open", customer_id: "maria", application_id: "maria-2025", amount_cents: 20000, description: "Legacy preparation fee", created_by: "admin", created_at: at(100) });
    insert("invoices", { id: "paid", customer_id: "noah", amount_cents: 10000, description: "Legacy paid fee", status: "paid", paid_at: at(130), created_by: "admin", created_at: at(101) });
    insert("invoices", { id: "void", customer_id: "maria", amount_cents: 5000, description: "Legacy voided fee", status: "void", created_at: at(102) });
    insert("invoices", { id: "paid-without-date", customer_id: "noah", amount_cents: 700, description: "Inconsistent fee", status: "paid", created_at: at(103) });
    insert("invoices", { id: "cross-customer", customer_id: "noah", application_id: "maria-2025", amount_cents: 900, description: "Wrong owner fee", created_at: at(104) });

    insert("referral_campaigns", { id: "fixed", name: "Legacy fixed campaign", enabled: 1, reward_type: "fixed", reward_value: 25, qualifying_event: "invoice_paid", terms: "Synthetic terms." });
    insert("referral_campaigns", { id: "completed", name: "Legacy completion campaign", enabled: 1, reward_type: "percentage", reward_value: 7.5, qualifying_event: "application_completed", terms: "Synthetic terms." });
    const referral = (id, referrer, referred, status) => insert("referrals",
      { id, campaign_id: "fixed", referrer_id: referrer, referred_user_id: referred, referral_code: "LEGACY", status, created_at: at(110) });
    referral("to-noah", "maria", "noah", "approved");
    referral("to-liam", "maria", "liam", "approved");
    referral("from-olive", "olive", "quinn", "approved");
    const entry = (id, referralId, userId, type, amount, key) => insert("referral_ledger",
      { id, referral_id: referralId, user_id: userId, entry_type: type, amount, idempotency_key: key, note: `Legacy ${type}.`, created_by: "admin", created_at: at(120) });
    entry("credit-noah", "to-noah", "maria", "credit", 25, "to-noah:approved-credit-v1");
    entry("credit-liam", "to-liam", "maria", "credit", 10.5, "to-liam:approved-credit-v1");
    entry("redeem-liam", "to-liam", "maria", "redemption", 10.5, "credit-liam:local-redemption-v1");
    insert("referral_redemptions", { id: "r1", user_id: "maria", ledger_entry_id: "credit-liam", amount: 10.5, idempotency_key: "credit-liam:local-redemption-v1", created_by: "maria" });
    entry("credit-olive", "from-olive", "olive", "credit", 25, "from-olive:approved-credit-v1");
    entry("olive-adjust", "from-olive", "olive", "adjustment", 3.333, "olive-adjust");

    insert("audit_logs", { actor_id: "admin", action: "invoice.created", target_id: "open", details_json: JSON.stringify({ amountCents: 20000 }), created_at: at(100) });
    insert("audit_logs", { actor_id: "maria", action: "document.uploaded", target_id: "w2-v2", created_at: at(40) });
    insert("audit_logs", { actor_id: null, action: "lead.created", target_id: "fresh", created_at: at(5) });
    insert("settings", { key: "theme", value_json: "\"blue\"" });

    // Credentials and sessions that must never be carried over.
    insert("auth_sessions", { token_hash: "legacy-session", user_id: "maria", expires_at: 4_000_000_000 });
    insert("password_resets", { user_id: "maria", token_hash: "legacy-reset", expires_at: 4_000_000_000 });
    insert("mfa_credentials", { user_id: "maria", secret_ciphertext: "legacy-secret", enabled_at: at(3) });
    insert("mfa_recovery_codes", { id: "code", user_id: "maria", code_hash: "legacy-code" });

    // Volume, for list paging beyond the former 200 and 500 record limits.
    for (let index = 0; index < bulk; index += 1) {
      const id = `bulk-${String(index).padStart(4, "0")}`;
      user(id, `${id}-${run}@synthetic.protaxfiler.test`, `Bulk Person ${String(index).padStart(4, "0")}`, "customer");
      filing(`${id}-2022`, id, 2022, "In Progress", { assigned_preparer_id: null, assigned_reviewer_id: null });
      lead(`${id}-lead`, `${id}-lead-${run}@synthetic.protaxfiler.test`, "New");
      insert("invoices", { id: `${id}-invoice`, customer_id: id, amount_cents: 100 + index, description: `Bulk invoice ${String(index).padStart(4, "0")}`, created_by: "admin", created_at: at(200) });
      insert("referrals", { id: `${id}-referral`, campaign_id: "fixed", referrer_id: "quinn", referred_user_id: id, referral_code: "LEGACY", status: "pending", created_at: at(210) });
      insert("support_requests", { id: `${id}-case`, customer_id: id, subject: `Bulk case ${String(index).padStart(4, "0")}`, body: "Synthetic.", created_at: at(220) });
      insert("user_notifications", { id: `${id}-notice`, user_id: "maria", category: "application", title: `Bulk notice ${index}`, message: "Synthetic.", href: "/dashboard", source_key: `${id}-notice`, created_at: at(230) });
      insert("audit_logs", { actor_id: "admin", action: "bulk.synthetic", target_id: id, created_at: at(240) });
    }
    if (bulk) for (let index = 0; index < 60; index += 1) user(`staff-${index}`, `staff-${index}-${run}@synthetic.protaxfiler.test`, `Bulk Staff ${String(index).padStart(2, "0")}`, "tax_preparer");
  })();
  db.close();
  return { file, documentsDirectory };
}

/** Hash of every file of a dataset, to prove an import leaves it untouched. */
export function datasetFingerprint({ file, documentsDirectory }) {
  const digest = createHash("sha256").update(fs.readFileSync(file));
  for (const name of fs.readdirSync(path.join(documentsDirectory, "objects")).sort()) {
    digest.update(name).update(fs.readFileSync(path.join(documentsDirectory, "objects", name)));
  }
  return digest.digest("hex");
}
