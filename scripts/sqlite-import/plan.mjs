// Reads a SQLite-mode snapshot and decides, row by row, what can be imported and why
// anything else cannot. Nothing here writes to PostgreSQL or to the source.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const roles = ["customer", "tax_preparer", "tax_reviewer", "administrator", "super_administrator"];
const staffRoles = roles.slice(1);
const filingStatuses = ["Draft", "In Progress", "Awaiting Customer Documents", "Submitted", "In Preparation", "Ready for Quality Review",
  "In Quality Review", "Ready for Customer Review", "Needs Preparation Changes", "Customer Acknowledged Review", "On Hold", "Cancelled"];
const requestCategories = ["W-2", "1099", "1098", "Mortgage interest", "Charitable contributions", "Other supporting document"];
const documentCategories = [...requestCategories, "Prepared return"];
const mimeTypes = ["application/pdf", "image/jpeg", "image/png"];
const preferenceCategories = ["application", "documents", "messages", "support", "billing", "referrals", "appointments"];

// Required source columns. A source that lacks one is refused before anything is read.
const schema = {
  users: ["id", "email", "name", "role", "referral_code", "is_active", "created_at"],
  profiles: ["user_id", "data_json"],
  applications: ["id", "customer_id", "tax_year", "filing_type", "filing_scope", "status", "progress", "questionnaire_json", "taxpayer_json",
    "submitted_at", "assigned_preparer_id", "assigned_reviewer_id", "created_at", "updated_at"],
  application_household: ["id", "application_id", "member_type", "first_name", "last_name", "relationship", "tax_year", "details_json"],
  application_events: ["id", "application_id", "actor_id", "event_type", "from_status", "to_status", "details_json", "created_at"],
  document_requests: ["id", "application_id", "requested_by", "category", "instructions", "status", "fulfilled_by_document_id", "fulfilled_at"],
  documents: ["id", "application_id", "customer_id", "category", "tax_year", "safe_name", "object_name", "mime_type", "byte_size", "sha256",
    "status", "review_note", "version_number", "replaces_document_id", "request_id", "uploaded_by", "reviewed_by", "reviewed_at", "deleted_at"],
  preparation_tasks: ["id", "application_id", "assigned_to", "title", "details", "status", "created_by"],
  messages: ["id", "application_id", "sender_id", "body", "visibility", "created_at"],
  user_notifications: ["id", "user_id", "category", "title", "message", "href", "source_key", "read_at"],
  notification_preferences: ["user_id", "category", "enabled"],
  leads: ["id", "name", "email", "phone", "service", "note", "source", "referral_code", "status", "assigned_staff_id", "appointment_at",
    "appointment_timezone", "internal_note"],
  support_requests: ["id", "customer_id", "subject", "body", "status", "category", "priority", "assigned_staff_id", "due_at", "resolved_at", "satisfaction_rating"],
  support_messages: ["id", "request_id", "author_id", "visibility", "body"],
  referral_campaigns: ["id", "name", "enabled", "reward_type", "reward_value", "qualifying_event", "starts_at", "ends_at", "max_rewards", "terms"],
  referrals: ["id", "campaign_id", "referrer_id", "referred_user_id", "status", "qualified_at"],
  referral_ledger: ["id", "referral_id", "user_id", "entry_type", "amount", "idempotency_key", "note", "created_by"],
  referral_redemptions: ["id", "user_id", "ledger_entry_id", "amount", "idempotency_key"],
  invoices: ["id", "customer_id", "application_id", "amount_cents", "description", "status", "created_by", "created_at", "paid_at"],
  settings: ["key"],
  audit_logs: ["id", "actor_id", "action", "target_id", "details_json", "created_at"],
};
// Credentials and short-lived secrets are never carried over.
const neverMigrated = ["auth_sessions", "password_resets", "email_verifications", "mfa_credentials", "mfa_recovery_codes",
  "auth_rate_limits", "email_capture"];

export function checkSourceSchema(source) {
  const problems = [];
  const tables = new Set(source.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
  if (!tables.has("schema_migrations")) return ["The source has no schema_migrations table."];
  const versions = source.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map((row) => row.version);
  if (versions.join() !== "1,2,3,4") problems.push(`Unsupported source schema version (found ${versions.join(", ") || "none"}; expected 1, 2, 3, 4).`);
  for (const [table, columns] of Object.entries(schema)) {
    if (!tables.has(table)) { problems.push(`Missing table ${table}.`); continue; }
    const present = new Set(source.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
    const missing = columns.filter((column) => !present.has(column));
    if (missing.length) problems.push(`Table ${table} is missing: ${missing.join(", ")}.`);
  }
  return problems;
}

/** A stable UUID for (dataset, table, legacy id), so reruns map the same record to the same id. */
export function stableId(dataset, table, legacyId) {
  const hash = createHash("sha256").update(`protaxfiler-import\0${dataset}\0${table}\0${legacyId}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

class Exclude extends Error {}
const exclude = (reason) => { throw new Exclude(reason); };

const when = (value, field = "timestamp") => {
  const text = String(value ?? "");
  const date = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(text) ? `${text.replace(" ", "T")}Z` : text);
  if (!text || Number.isNaN(date.getTime())) exclude(`Invalid ${field}.`);
  return date.toISOString();
};
const optionalWhen = (value, field) => (value ? when(value, field) : null);
const text = (value, max, field) => (typeof value === "string" && value.length >= 1 && value.length <= max ? value : exclude(`${field} must be 1 to ${max} characters.`));
const oneOf = (value, allowed, field) => (allowed.includes(value) ? value : exclude(`Unsupported ${field}: ${JSON.stringify(value)}.`));
const jsonObject = (value, field) => {
  try {
    const parsed = JSON.parse(value ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch { /* reported below */ }
  return exclude(`${field} is not a JSON object.`);
};
const synthetic = (email) => /^[^@\s]+@[^@\s]+\.test$/.test(email);

/** Whole cents, or null when the legacy floating-point dollars are not an exact number of cents. */
export function exactCents(dollars) {
  if (typeof dollars !== "number" || !Number.isFinite(dollars)) return null;
  const cents = Math.round(dollars * 100);
  return Math.abs(dollars * 100 - cents) < 1e-6 ? cents : null;
}

const validSignature = (bytes, mime) => (mime === "application/pdf" ? bytes.subarray(0, 5).toString("latin1") === "%PDF-"
  : mime === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff);

/**
 * @param source read-only better-sqlite3 handle on a snapshot
 * @param options { dataset, operatorId, documentsDirectory, acceptLegacyPaid, existing, scan }
 */
export async function planImport(source, { dataset, operatorId, documentsDirectory, acceptLegacyPaid, existing, scan }) {
  const rows = {};
  const excluded = [];
  const adjusted = [];
  const sourceCounts = {};
  const ids = new Map(); // `${table}:${legacyId}` -> new id, imported records only
  const all = (table, order = "rowid") => {
    const result = source.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all();
    sourceCounts[table] = result.length;
    return result;
  };
  const get = (table, legacyId) => (legacyId === null || legacyId === undefined ? undefined : ids.get(`${table}:${legacyId}`));
  const note = (table, legacyId, reason) => adjusted.push({ table, legacyId: String(legacyId), reason });
  const add = (target, table, legacyId, values) => {
    (rows[target] ??= []).push({ sourceTable: table, legacyId: String(legacyId), values });
    if (values.id) ids.set(`${table}:${legacyId}`, values.id);
  };
  const drop = (table, legacyId, reason) => excluded.push({ table, legacyId: String(legacyId), reason });
  const each = async (table, list, key, handle) => {
    for (const row of list) {
      try {
        await handle(row);
      } catch (error) {
        if (!(error instanceof Exclude)) throw error;
        drop(table, key(row), error.message);
      }
    }
  };
  const byId = (row) => row.id;
  const uuid = (table, legacyId) => stableId(dataset, table, legacyId);
  const key = (suffix) => `import:${dataset}:${suffix}`;

  const sourceUsers = all("users");
  const nonSynthetic = sourceUsers.filter((user) => !synthetic(String(user.email).toLowerCase())).length
    + source.prepare("SELECT email FROM leads").all().filter((lead) => !synthetic(String(lead.email).toLowerCase())).length;
  if (nonSynthetic) {
    throw new Error(`Refusing this dataset: ${nonSynthetic} email address(es) are outside the reserved .test domain, so it is not demonstrably synthetic.`);
  }

  // Identities -------------------------------------------------------------------
  const people = new Map();
  const codes = new Set(existing.referralCodes);
  await each("users", sourceUsers, byId, (user) => {
    const email = String(user.email).trim().toLowerCase();
    oneOf(user.role, roles, "role");
    text(user.name, 160, "name");
    if (existing.emails.has(email)) exclude("Duplicate: an account with this email address already exists in PostgreSQL.");
    let code = user.referral_code ? String(user.referral_code).toUpperCase() : null;
    if (code && codes.has(code)) {
      code = randomBytes(7).toString("hex").toUpperCase();
      note("users", user.id, "Referral code was already in use; a new one was assigned.");
    }
    if (code) codes.add(code);
    const staff = user.role !== "customer";
    if (staff && user.is_active) note("users", user.id, "Staff account imported suspended; a super-administrator must reactivate it.");
    const id = uuid("users", user.id);
    add("users", "users", user.id, {
      id, email, name: user.name, role: user.role, referral_code: code,
      // Legacy password hashes are not carried over, and the address must be proven again.
      password_hash: "disabled$imported", email_verified_at: null, activation_required: true, mfa_reenrollment_required: true,
      is_active: staff ? false : Boolean(user.is_active), created_at: when(user.created_at),
    });
    people.set(user.id, { id, name: user.name, role: user.role });
  });
  const person = (legacyId, what) => people.get(legacyId) ?? exclude(`${what} was not imported.`);
  const optionalStaff = (table, rowId, legacyId, allowed, what) => {
    if (!legacyId) return null;
    const found = people.get(legacyId);
    if (found && allowed.includes(found.role)) return found.id;
    note(table, rowId, `${what} was removed: that account was not imported or does not have the required role.`);
    return null;
  };

  await each("profiles", all("profiles"), (row) => row.user_id, (row) => {
    const owner = person(row.user_id, "The account");
    add("profiles", "profiles", row.user_id, { user_id: owner.id, data_json: JSON.stringify(jsonObject(row.data_json, "data_json")) });
  });

  // Applications -----------------------------------------------------------------
  const approvedReturns = new Set(source.prepare("SELECT application_id FROM documents WHERE category='Prepared return' AND status='approved' AND deleted_at IS NULL")
    .all().map((row) => row.application_id));
  const applications = new Map();
  // Old whole-profile copies are not carried over. Only field names and counts are reported.
  const legacyProfileCopies = { filings: 0, fields: {} };
  await each("applications", all("applications"), byId, (row) => {
    const customer = person(row.customer_id, "The customer");
    if (customer.role !== "customer") exclude("The owner is not a customer account.");
    oneOf(row.status, filingStatuses, "filing status (no PostgreSQL workflow produces it)");
    if (["Ready for Customer Review", "Customer Acknowledged Review"].includes(row.status) && !approvedReturns.has(row.id)) {
      exclude("Inconsistent: the status needs an approved prepared return and none is recorded.");
    }
    const preparer = optionalStaff("applications", row.id, row.assigned_preparer_id, ["tax_preparer"], "Preparer assignment");
    let reviewer = optionalStaff("applications", row.id, row.assigned_reviewer_id, ["tax_reviewer"], "Reviewer assignment");
    if (preparer && preparer === reviewer) { reviewer = null; note("applications", row.id, "Reviewer assignment was removed: preparer and reviewer must differ."); }
    const id = uuid("applications", row.id);
    add("applications", "applications", row.id, {
      id, customer_id: customer.id, tax_year: row.tax_year, filing_type: row.filing_type, filing_scope: row.filing_scope,
      status: row.status, progress: row.progress,
      questionnaire_json: JSON.stringify(jsonObject(row.questionnaire_json, "questionnaire_json")),
      taxpayer_json: "{}",
      submitted_at: optionalWhen(row.submitted_at), assigned_preparer_id: preparer, assigned_reviewer_id: reviewer,
      created_at: when(row.created_at), updated_at: when(row.updated_at),
    });
    const copied = Object.keys(jsonObject(row.taxpayer_json, "taxpayer_json"));
    if (copied.length) {
      legacyProfileCopies.filings += 1;
      for (const name of copied) {
        const field = /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name) ? name : "other";
        legacyProfileCopies.fields[field] = (legacyProfileCopies.fields[field] ?? 0) + 1;
      }
    }
    applications.set(row.id, { id, customerId: customer.id, legacyCustomerId: row.customer_id, taxYear: row.tax_year });
  });
  const application = (legacyId) => applications.get(legacyId) ?? exclude("The tax application was not imported.");

  await each("application_household", all("application_household"), byId, (row) => {
    const filing = application(row.application_id);
    if (filing.taxYear !== row.tax_year) exclude("Household tax year does not match the application.");
    add("application_household", "application_household", row.id, {
      id: uuid("application_household", row.id), application_id: filing.id, tax_year: row.tax_year,
      member_type: oneOf(row.member_type, ["spouse", "dependent"], "member type"), first_name: row.first_name, last_name: row.last_name,
      relationship: row.relationship, details_json: JSON.stringify(jsonObject(row.details_json, "details_json")),
      created_at: when(row.created_at), updated_at: when(row.updated_at),
    });
  });

  // Document requests, then documents --------------------------------------------
  const requests = new Map();
  await each("document_requests", all("document_requests"), byId, (row) => {
    const filing = application(row.application_id);
    const id = uuid("document_requests", row.id);
    add("document_requests", "document_requests", row.id, {
      id, application_id: filing.id, requested_by: person(row.requested_by, "The requesting staff account").id,
      category: oneOf(row.category, requestCategories, "request category"), instructions: text(row.instructions, 1000, "instructions"),
      status: oneOf(row.status, ["open", "fulfilled", "cancelled"], "request status"),
      fulfilled_by_document_id: null, fulfilled_at: optionalWhen(row.fulfilled_at), created_at: when(row.created_at),
    });
    requests.set(row.id, { id, legacyApplicationId: row.application_id, legacyDocument: row.fulfilled_by_document_id });
  });

  const documents = new Map();
  const files = [];
  const hashes = new Map();
  const replaced = new Set();
  await each("documents", all("documents", "version_number,rowid"), byId, async (row) => {
    if (row.deleted_at) exclude("Deleted in the source.");
    const filing = application(row.application_id);
    if (row.customer_id !== filing.legacyCustomerId) exclude("Document owner does not match the application's customer.");
    if (row.tax_year !== filing.taxYear) exclude("Document tax year does not match the application.");
    oneOf(row.category, documentCategories, "document category");
    oneOf(row.mime_type, mimeTypes, "file type");
    const status = oneOf(row.status, ["pending_security_scan", "pending_review", "approved", "rejected", "superseded"], "document status");
    const uploader = person(row.uploaded_by, "The uploading account");
    const reviewer = row.reviewed_by ? person(row.reviewed_by, "The reviewing account") : null;
    if (row.category === "Prepared return" && reviewer && reviewer.id === uploader.id) exclude("Inconsistent: a prepared return was reviewed by its uploader.");
    if (path.basename(String(row.object_name)) !== row.object_name || !/^[\w.-]+$/.test(row.object_name) || row.object_name.startsWith(".")) {
      exclude("Stored file name is not a plain file name.");
    }
    const file = path.join(documentsDirectory, "objects", row.object_name);
    let stat;
    try { stat = fs.lstatSync(file); } catch { exclude("The stored file is missing."); }
    if (!stat.isFile()) exclude("The stored file is not a regular file.");
    if (stat.size !== row.byte_size || stat.size > 10 * 1024 * 1024 || stat.size < 1) exclude("The stored file size does not match its record.");
    const bytes = fs.readFileSync(file);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== row.sha256) exclude("The stored file does not match its recorded SHA-256.");
    if (!validSignature(bytes, row.mime_type)) exclude("The file content does not match its type.");

    // Legacy scan columns are never trusted: every file is scanned again.
    const result = await scan(bytes);
    if (result.verdict === "infected") exclude("The malware scanner detected a threat.");
    if (result.verdict !== "clean") throw new Error("Import stopped: no trusted malware scanner could confirm a clean result.");

    let replaces = null;
    if (row.replaces_document_id) {
      const prior = documents.get(row.replaces_document_id);
      if (!prior || prior.legacyApplicationId !== row.application_id) note("documents", row.id, "Link to the replaced version was removed: that version was not imported.");
      else {
        if (status !== "rejected" && replaced.has(prior.id)) exclude("Inconsistent: two live replacements of the same version.");
        replaces = prior.id;
        if (status !== "rejected") replaced.add(prior.id);
      }
    }
    let requestId = null;
    if (row.request_id) {
      const request = requests.get(row.request_id);
      if (request && request.legacyApplicationId === row.application_id) requestId = request.id;
      else note("documents", row.id, "Link to the document request was removed: that request was not imported.");
    }
    if (status === "pending_security_scan") note("documents", row.id, "Was awaiting a scan; scanned during import and now awaits review.");
    const duplicate = hashes.get(sha256);
    if (duplicate) note("documents", row.id, `Identical content to document ${duplicate}; stored as a separate record and file.`);
    else hashes.set(sha256, row.id);

    const id = uuid("documents", row.id);
    add("documents", "documents", row.id, {
      id, application_id: filing.id, customer_id: filing.customerId, tax_year: row.tax_year, category: row.category, safe_name: row.safe_name,
      object_name: `${id}.blob`, mime_type: row.mime_type, byte_size: row.byte_size, sha256,
      status: status === "pending_security_scan" ? "pending_review" : status, review_note: row.review_note,
      version_number: row.version_number, replaces_document_id: replaces, request_id: requestId, uploaded_by: uploader.id,
      scan_engine: result.engine, scanned_at: new Date().toISOString(), reviewed_by: reviewer?.id ?? null,
      reviewed_at: optionalWhen(row.reviewed_at), created_at: when(row.created_at),
    });
    documents.set(row.id, { id, legacyApplicationId: row.application_id });
    files.push({ legacyId: row.id, objectName: `${id}.blob`, sha256, byteSize: row.byte_size, bytes });

    // Recorded quality decisions on prepared returns. Customer receipts are not reconstructed:
    // the source does not record which version a receipt referred to.
    if (row.category === "Prepared return" && reviewer && row.reviewed_at && ["approved", "rejected"].includes(row.status)) {
      add("return_reviews", "return_reviews", row.id, {
        id: uuid("return_reviews", row.id), application_id: filing.id, document_id: id, version_number: row.version_number, sha256,
        actor_id: reviewer.id, stage: "quality", decision: row.status === "approved" ? "approved" : "changes_requested",
        note: row.review_note ?? "", checklist_verified: false, created_at: when(row.reviewed_at),
      });
    }
  });
  for (const [legacyId, request] of requests) {
    if (!request.legacyDocument) continue;
    const found = documents.get(request.legacyDocument);
    if (found) rows.document_requests.find((row) => row.legacyId === String(legacyId)).values.fulfilled_by_document_id = found.id;
    else note("document_requests", legacyId, "Fulfilling document was not imported; the request keeps its recorded status.");
  }

  // Work records -----------------------------------------------------------------
  await each("preparation_tasks", all("preparation_tasks"), byId, (row) => {
    add("preparation_tasks", "preparation_tasks", row.id, {
      id: uuid("preparation_tasks", row.id), application_id: application(row.application_id).id,
      assigned_to: optionalStaff("preparation_tasks", row.id, row.assigned_to, staffRoles, "Task assignment"),
      title: text(row.title, 160, "title"), details: row.details.length <= 1000 ? row.details : exclude("details exceed 1000 characters."),
      status: oneOf(row.status, ["open", "in_progress", "completed", "blocked"], "task status"),
      created_by: person(row.created_by, "The creating account").id, created_at: when(row.created_at), updated_at: when(row.updated_at),
    });
  });
  await each("messages", all("messages", "created_at,rowid"), byId, (row) => {
    const sender = person(row.sender_id, "The sender");
    add("application_messages", "messages", row.id, {
      id: uuid("messages", row.id), application_id: application(row.application_id).id, sender_id: sender.id, sender_name: sender.name,
      sender_role: sender.role, body: text(row.body, 4000, "body"), visibility: oneOf(row.visibility, ["customer", "internal"], "visibility"),
      created_at: when(row.created_at),
    });
  });
  await each("user_notifications", all("user_notifications"), byId, (row) => {
    const owner = person(row.user_id, "The recipient");
    if (!String(row.href).startsWith("/")) exclude("Notification link is not an application path.");
    add("user_notifications", "user_notifications", row.id, {
      id: uuid("user_notifications", row.id), user_id: owner.id, category: oneOf(row.category, [...preferenceCategories, "security"], "category"),
      title: row.title, message: row.message, href: row.href, source_key: key(`${row.source_key}:${owner.id}`),
      read_at: optionalWhen(row.read_at), created_at: when(row.created_at),
    });
  });
  await each("notification_preferences", all("notification_preferences"), (row) => `${row.user_id}/${row.category}`, (row) => {
    add("notification_preferences", "notification_preferences", `${row.user_id}/${row.category}`, {
      user_id: person(row.user_id, "The account").id, category: oneOf(row.category, preferenceCategories, "category"), enabled: Boolean(row.enabled),
    });
  });

  // CRM --------------------------------------------------------------------------
  const booked = [];
  await each("leads", all("leads"), byId, (row) => {
    const id = uuid("leads", row.id);
    const staff = optionalStaff("leads", row.id, row.assigned_staff_id, staffRoles, "Lead assignment");
    const createdAt = when(row.created_at);
    add("leads", "leads", row.id, {
      id, name: text(row.name, 160, "name"), email: String(row.email).toLowerCase(), phone: (row.phone ?? "").slice(0, 40),
      service: row.service, note: text(row.note, 4000, "note"), source: row.source,
      status: oneOf(row.status, ["New", "Contacted", "Qualified", "Closed", "Converted"], "lead status"),
      assigned_staff_id: staff, created_at: createdAt, updated_at: createdAt,
    });
    const history = (suffix, eventType, eventNote) => add("lead_events", "lead_events", `${row.id}/${suffix}`, {
      id: uuid("lead_events", `${row.id}/${suffix}`), lead_id: id, actor_id: null, event_type: eventType, note: eventNote, created_at: createdAt,
    });
    if (row.internal_note) history("note", "lead.imported_note", row.internal_note);
    if (row.referral_code) history("referral", "lead.imported_referral_code", row.referral_code);
    if (!row.appointment_at) return;
    try {
      const start = when(row.appointment_at, "appointment time");
      if (["Closed", "Converted"].includes(row.status)) {
        history("appointment", "lead.imported_appointment", `${start} ${row.appointment_timezone ?? ""}`.trim());
        return;
      }
      if (!staff) exclude("An appointment needs an imported staff assignee.");
      try { new Intl.DateTimeFormat("en-US", { timeZone: row.appointment_timezone || "?" }); } catch { exclude("Appointment time zone is invalid."); }
      const from = Date.parse(start);
      const to = from + 30 * 60_000;
      if (booked.some((item) => item.staff === staff && from < item.to && to > item.from)) exclude("Overlaps another appointment for the same staff member.");
      booked.push({ staff, from, to });
      add("appointments", "appointments", row.id, {
        id: uuid("appointments", row.id), lead_id: id, staff_id: staff, starts_at: start, ends_at: new Date(to).toISOString(),
        timezone: row.appointment_timezone, status: "scheduled", created_at: createdAt,
      });
      note("appointments", row.id, "The source records no duration; the standard 30-minute slot was applied.");
    } catch (error) {
      if (!(error instanceof Exclude)) throw error;
      drop("appointments", row.id, error.message);
    }
  });

  // Support ----------------------------------------------------------------------
  const cases = new Map();
  await each("support_requests", all("support_requests"), byId, (row) => {
    const customer = person(row.customer_id, "The customer");
    if (customer.role !== "customer") exclude("The case owner is not a customer account.");
    const id = uuid("support_requests", row.id);
    const createdAt = when(row.created_at);
    add("support_requests", "support_requests", row.id, {
      id, customer_id: customer.id, customer_name: customer.name, subject: text(row.subject, 160, "subject"), body: text(row.body, 4000, "body"),
      category: oneOf(row.category, ["general", "account", "documents", "filing", "billing"], "support category"),
      priority: oneOf(row.priority, ["low", "normal", "high", "urgent"], "priority"),
      status: oneOf(row.status, ["open", "in_progress", "resolved", "closed"], "support status"),
      assigned_staff_id: optionalStaff("support_requests", row.id, row.assigned_staff_id, staffRoles, "Case assignment"),
      resolved_at: optionalWhen(row.resolved_at), created_at: createdAt, updated_at: createdAt,
    });
    if (row.due_at || row.satisfaction_rating) note("support_requests", row.id, "Due date and satisfaction rating have no PostgreSQL field and were not imported.");
    cases.set(row.id, id);
  });
  await each("support_messages", all("support_messages", "created_at,rowid"), byId, (row) => {
    const author = person(row.author_id, "The author");
    add("support_messages", "support_messages", row.id, {
      id: uuid("support_messages", row.id), request_id: cases.get(row.request_id) ?? exclude("The support case was not imported."),
      author_id: author.id, author_name: author.name, visibility: oneOf(row.visibility, ["customer", "internal"], "visibility"),
      body: text(row.body, 4000, "body"), created_at: when(row.created_at),
    });
  });

  // Invoices ---------------------------------------------------------------------
  const invoiceBalances = new Map(); // new customer id -> cents owed according to the source
  await each("invoices", all("invoices"), byId, (row) => {
    const customer = person(row.customer_id, "The customer");
    if (customer.role !== "customer") exclude("The invoice owner is not a customer account.");
    const amount = row.amount_cents;
    if (!Number.isInteger(amount) || amount <= 0 || amount > 100_000_000) exclude("The amount is not a positive whole number of cents within limits.");
    let filingId = null;
    if (row.application_id) {
      const filing = applications.get(row.application_id);
      if (filing && filing.customerId !== customer.id) exclude("Inconsistent: the invoice and its application belong to different customers.");
      if (!filing) note("invoices", row.id, "The tax application was not imported; the invoice has no filing link.");
      filingId = filing?.id ?? null;
    }
    const status = oneOf(row.status, ["outstanding", "paid", "void"], "invoice status");
    if (status === "paid" && !row.paid_at) exclude("Inconsistent: marked paid without a payment date.");
    if (status !== "paid" && row.paid_at) exclude("Inconsistent: has a payment date but is not marked paid.");
    if (status === "paid" && !acceptLegacyPaid) {
      exclude("Marked paid, but SQLite mode keeps no payment record. Re-run with --accept-legacy-paid-status only if the source status is authoritative.");
    }
    const createdAt = when(row.created_at);
    const paidAt = optionalWhen(row.paid_at);
    const description = text(row.description, 240, "description");
    let author = row.created_by ? people.get(row.created_by)?.id : null;
    if (!author) { author = operatorId; note("invoices", row.id, "The source creator is unknown; entries are attributed to the import operator."); }
    const id = uuid("invoices", row.id);
    add("invoices", "invoices", row.id, {
      id, customer_id: customer.id, customer_name: customer.name, application_id: filingId, description, created_by: author, created_at: createdAt,
      cancelled_at: status === "void" ? createdAt : null,
      cancel_reason: status === "void" ? "Void in the legacy system; the cancellation date was not recorded." : null,
    });
    const entry = (suffix, kind, cents, entryDescription, at) => add("invoice_entries", "invoice_entries", `${row.id}/${suffix}`, {
      id: uuid("invoice_entries", `${row.id}/${suffix}`), invoice_id: id, kind, amount_cents: cents, description: entryDescription,
      idempotency_key: key(`invoice:${row.id}:${suffix}`), created_by: author, created_at: at,
    });
    entry("charge", "charge", amount, description, createdAt);
    if (status === "paid") {
      entry("payment", "payment", -amount, "Legacy paid status; no payment transaction was recorded in the source.", paidAt);
      note("invoices", row.id, "Paid status accepted by the operator and recorded as one payment entry.");
    }
    if (status === "void") entry("cancellation", "cancellation", -amount, "Void in the legacy system.", createdAt);
    invoiceBalances.set(customer.id, (invoiceBalances.get(customer.id) ?? 0) + (status === "outstanding" ? amount : 0));
  });

  // Referrals and the credit ledger ----------------------------------------------
  const campaigns = new Map();
  await each("referral_campaigns", all("referral_campaigns"), byId, (row) => {
    const type = oneOf(row.reward_type, ["fixed", "percentage"], "reward type");
    // Fixed rewards are dollars -> cents; percentages are percent -> basis points.
    const value = exactCents(row.reward_value);
    if (value === null || value <= 0 || (type === "percentage" && value > 10_000)) exclude("Reward value cannot be represented exactly.");
    const id = uuid("referral_campaigns", row.id);
    add("referral_campaigns", "referral_campaigns", row.id, {
      id, name: text(row.name, 100, "name"), terms: text(row.terms, 2000, "terms"), reward_type: type, reward_value: value,
      qualifying_event: oneOf(row.qualifying_event, ["application_completed", "invoice_paid", "account_verified", "return_acknowledged"], "qualifying event"),
      max_rewards: row.max_rewards, enabled: false, created_by: operatorId, created_at: when(row.created_at),
    });
    if (row.enabled) note("referral_campaigns", row.id, "Imported disabled; an administrator must review and enable it.");
    if (row.starts_at || row.ends_at) note("referral_campaigns", row.id, "Start and end dates have no PostgreSQL field and were not imported.");
    campaigns.set(row.id, id);
  });

  const sourceReferrals = all("referrals");
  const ledger = all("referral_ledger");
  const redemptions = all("referral_redemptions");
  const referralById = new Map(sourceReferrals.map((row) => [row.id, row]));
  const referralProblem = (row) => {
    if (!campaigns.has(row.campaign_id)) return "The campaign was not imported.";
    if (!people.has(row.referrer_id)) return "The referrer was not imported.";
    if (!row.referred_user_id || !people.has(row.referred_user_id)) return "No imported account is recorded as referred.";
    if (row.referred_user_id === row.referrer_id) return "Self-referral.";
    if (!["pending", "qualified", "approved", "rejected", "reversed"].includes(row.status)) return "Unsupported referral status.";
    return null;
  };

  // A ledger is imported for a user only when all of it can be explained; never partially.
  const ledgerUsers = new Set([...ledger.map((row) => row.user_id), ...sourceReferrals.filter((row) => ["approved", "reversed"].includes(row.status)).map((row) => row.referrer_id)]);
  const rejectedLedgers = new Map();
  const creditBalances = new Map();
  for (const userId of ledgerUsers) {
    const entries = ledger.filter((row) => row.user_id === userId);
    let problem = people.has(userId) ? null : "The account was not imported.";
    let balance = 0;
    for (const entry of entries) {
      const cents = exactCents(entry.amount);
      const referral = referralById.get(entry.referral_id);
      if (!["credit", "redemption", "reversal"].includes(entry.entry_type)) problem ??= `Ledger entry ${entry.id} is an unexplained ${entry.entry_type}.`;
      else if (cents === null || cents === 0) problem ??= `Ledger entry ${entry.id} is not a whole number of cents.`;
      else if (!referral || referral.referrer_id !== userId || referralProblem(referral)) problem ??= `Ledger entry ${entry.id} has no importable referral.`;
      else balance += entry.entry_type === "credit" ? Math.abs(cents) : -Math.abs(cents);
    }
    for (const referral of sourceReferrals.filter((row) => row.referrer_id === userId)) {
      const of = (type) => entries.filter((row) => row.referral_id === referral.id && row.entry_type === type);
      const credits = of("credit").length;
      const reversals = of("reversal").length;
      const expected = referral.status === "approved" ? [1, 0] : referral.status === "reversed" ? [1, 1] : [0, 0];
      if (credits !== expected[0] || reversals !== expected[1]) problem ??= `Referral ${referral.id} status "${referral.status}" does not match its ledger entries.`;
      if (reversals === 1 && credits === 1 && exactCents(of("reversal")[0].amount) !== null
        && Math.abs(exactCents(of("reversal")[0].amount)) !== exactCents(of("credit")[0].amount)) problem ??= `Referral ${referral.id} was reversed for a different amount.`;
    }
    const redeemed = entries.filter((row) => row.entry_type === "redemption");
    const records = redemptions.filter((row) => row.user_id === userId);
    const matched = records.every((record) => {
      const credit = entries.find((row) => row.id === record.ledger_entry_id && row.entry_type === "credit");
      return credit && credit.amount === record.amount && redeemed.some((row) => row.idempotency_key === record.idempotency_key && row.amount === record.amount);
    });
    if (!matched || records.length !== redeemed.length) problem ??= "Redemption entries do not match the redemption records.";
    if (balance < 0) problem ??= "The balance is negative.";
    if (problem) rejectedLedgers.set(userId, `${problem} Source balance ${(balance / 100).toFixed(2)} was not imported.`);
    else if (entries.length) creditBalances.set(people.get(userId).id, balance);
  }

  const referrals = new Map();
  await each("referrals", sourceReferrals, byId, (row) => {
    const problem = referralProblem(row);
    if (problem) exclude(problem);
    if (rejectedLedgers.has(row.referrer_id) && ["approved", "reversed"].includes(row.status)) exclude("The referrer's credit ledger could not be reconciled.");
    const referrer = people.get(row.referrer_id);
    const referred = people.get(row.referred_user_id);
    const id = uuid("referrals", row.id);
    add("referrals", "referrals", row.id, {
      id, campaign_id: campaigns.get(row.campaign_id), referrer_id: referrer.id, referrer_name: referrer.name, referred_id: referred.id,
      referred_name: referred.name, status: row.status, created_at: when(row.created_at), qualified_at: optionalWhen(row.qualified_at),
    });
    referrals.set(row.id, id);
  });

  await each("referral_ledger", ledger, byId, (row) => {
    if (rejectedLedgers.has(row.user_id)) exclude(rejectedLedgers.get(row.user_id));
    const referralId = referrals.get(row.referral_id) ?? exclude("The referral was not imported.");
    const cents = Math.abs(exactCents(row.amount));
    const [kind, signed] = { credit: ["award", cents], redemption: ["redemption", -cents], reversal: ["award_reversal", -cents] }[row.entry_type];
    let author = row.created_by ? people.get(row.created_by)?.id : null;
    if (!author) { author = operatorId; note("referral_ledger", row.id, "The source author is unknown; attributed to the import operator."); }
    add("referral_ledger", "referral_ledger", row.id, {
      id: uuid("referral_ledger", row.id), user_id: people.get(row.user_id).id, referral_id: referralId, kind, amount_cents: signed, note: row.note,
      // The reversal function finds an award by this key.
      idempotency_key: kind === "award" ? `${referralId}:award` : kind === "award_reversal" ? `${referralId}:award-reversal` : key(`ledger:${row.id}`),
      created_by: author, created_at: when(row.created_at),
    });
  });
  if (redemptions.length) {
    for (const record of redemptions) {
      if (rejectedLedgers.has(record.user_id) || !people.has(record.user_id)) drop("referral_redemptions", record.id, "The account's credit ledger was not imported.");
    }
  }

  // Settings and audit history ---------------------------------------------------
  for (const row of all("settings")) drop("settings", row.key, "SQLite mode has no content management; unrecognised setting.");

  // Only primary records: derived rows (reviews, appointments) reuse their parent's legacy id.
  const referable = ["users", "applications", "documents", "document_requests", "preparation_tasks", "messages", "leads",
    "support_requests", "support_messages", "invoices", "referral_campaigns", "referrals"];
  const mapped = new Map([...ids].filter(([name]) => referable.includes(name.slice(0, name.indexOf(":"))))
    .map(([name, value]) => [name.slice(name.indexOf(":") + 1), value]));
  const translate = (value) => (typeof value === "string" && mapped.has(value) ? mapped.get(value) : value);
  const details = (value) => JSON.stringify(Object.fromEntries(Object.entries(jsonObject(value, "details_json")).map(([name, item]) => [name, translate(item)])));

  await each("application_events", all("application_events", "created_at,rowid"), byId, (row) => {
    add("application_events", "application_events", row.id, {
      id: uuid("application_events", row.id), application_id: application(row.application_id).id, actor_id: get("users", row.actor_id) ?? null,
      event_type: row.event_type, from_status: row.from_status, to_status: row.to_status, details_json: details(row.details_json),
      created_at: when(row.created_at),
    });
  });
  await each("audit_logs", all("audit_logs", "id"), byId, (row) => {
    add("audit_logs", "audit_logs", row.id, {
      actor_id: get("users", row.actor_id) ?? null, action: row.action, target_id: row.target_id === null ? null : String(translate(row.target_id)),
      details_json: details(row.details_json), created_at: when(row.created_at),
    });
  });

  const notMigrated = {};
  for (const table of neverMigrated) {
    const present = source.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if (present) notMigrated[table] = source.prepare(`SELECT count(*) AS total FROM ${table}`).get().total;
  }
  return { rows, files, excluded, adjusted, sourceCounts, notMigrated, legacyProfileCopies, invoiceBalances, creditBalances };
}
