import Database from "better-sqlite3";
import { randomBytes, scryptSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deploymentEnvironment } from "@/lib/deployment.mjs";

const dataDirectory = process.env.PROTAXFILER_DATA_DIR ?? path.join(os.homedir(), ".protaxfiler");
const dbPath = process.env.PROTAXFILER_DB_PATH ?? path.join(dataDirectory, "protaxfiler.sqlite");

function initializeSQLiteDatabase(): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
const migrationsDirectory = path.join(process.cwd(), "migrations");
const migrationFiles = fs.readdirSync(migrationsDirectory)
  .filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(file))
  .sort();
for (const file of migrationFiles) {
  const version = Number(file.slice(0, 4));
  const applied = db.prepare("SELECT 1 FROM schema_migrations WHERE version=?").get(version);
  if (applied) continue;
  const sql = fs.readFileSync(path.join(migrationsDirectory, file), "utf8");
  db.transaction(() => {
    db.exec(sql);
    db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(version);
  })();
}

const applicationColumns = db.prepare("PRAGMA table_info(applications)").all() as Array<{ name: string }>;
if (!applicationColumns.some((column) => column.name === "assigned_preparer_id")) {
  db.exec("ALTER TABLE applications ADD COLUMN assigned_preparer_id TEXT REFERENCES users(id)");
}
for (const [column, definition] of [
  ["filing_type", "TEXT NOT NULL DEFAULT 'Original return'"],
  ["filing_scope", "TEXT NOT NULL DEFAULT 'Federal and state'"],
  ["questionnaire_json", "TEXT NOT NULL DEFAULT '{}'"],
  ["created_at", "TEXT"],
  ["updated_at", "TEXT"],
] as const) {
  if (!applicationColumns.some((existing) => existing.name === column)) {
    db.exec(`ALTER TABLE applications ADD COLUMN ${column} ${definition}`);
  }
}
if (applicationColumns.some((column) => column.name === "assigned_preparer")) {
  db.exec(`
    UPDATE applications
    SET assigned_preparer_id=(
      SELECT id FROM users
      WHERE users.name=applications.assigned_preparer AND users.role='tax_preparer'
      LIMIT 1
    )
    WHERE assigned_preparer_id IS NULL AND assigned_preparer IS NOT NULL
  `);
}
db.exec("UPDATE applications SET created_at=COALESCE(created_at,CURRENT_TIMESTAMP), updated_at=COALESCE(updated_at,CURRENT_TIMESTAMP)");
const userColumns = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
if (!userColumns.some((column) => column.name === "email_verified_at")) {
  db.exec("ALTER TABLE users ADD COLUMN email_verified_at TEXT");
}
if (!userColumns.some((column) => column.name === "referral_code")) {
  db.exec("ALTER TABLE users ADD COLUMN referral_code TEXT");
}
const auditColumns = db.prepare("PRAGMA table_info(audit_logs)").all() as Array<{ name: string }>;
if (!auditColumns.some((column) => column.name === "details_json")) {
  db.exec("ALTER TABLE audit_logs ADD COLUMN details_json TEXT NOT NULL DEFAULT '{}'");
}
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_referral_code_idx ON users(referral_code) WHERE referral_code IS NOT NULL");
db.exec("CREATE INDEX IF NOT EXISTS applications_assigned_idx ON applications(assigned_preparer_id, status)");
const hasLegacySeed = db.prepare("SELECT COUNT(*) AS total FROM users").get() as { total: number };
if (hasLegacySeed.total === 0 && deploymentEnvironment() !== "production" && process.env.ENABLE_DEMO_SEED !== "false") {
  const insertUser = db.prepare("INSERT INTO users (id,email,password_hash,name,role,email_verified_at,referral_code) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP,?)");
  const demoSalt = randomBytes(16);
  const demoHash = `scrypt$${demoSalt.toString("hex")}$${scryptSync("demo", demoSalt, 64).toString("hex")}`;
  insertUser.run("customer-demo", "demo@protaxfiler.test", demoHash, "Maria Thompson", "customer", "DEMO-MARIA");
  insertUser.run("preparer-demo", "preparer@protaxfiler.test", demoHash, "Jordan Lee", "tax_preparer", null);
  insertUser.run("reviewer-demo", "reviewer@protaxfiler.test", demoHash, "Casey Park", "tax_reviewer", null);
  insertUser.run("admin-demo", "admin@protaxfiler.test", demoHash, "Alex Morgan", "administrator", null);
  db.prepare("INSERT INTO profiles (user_id, data_json) VALUES (?, ?)").run("customer-demo", JSON.stringify({ firstName: "Maria", lastName: "Thompson", occupation: "Designer" }));
  db.prepare("INSERT INTO applications (id,customer_id,tax_year,status,progress,assigned_preparer_id) VALUES (?,?,?,?,?,?)")
    .run("app-2025", "customer-demo", 2025, "In Preparation", 68, "preparer-demo");
  db.prepare("INSERT INTO referral_campaigns (id,name,enabled,reward_type,reward_value,qualifying_event,terms) VALUES (?,?,?,?,?,?,?)")
    .run("demo-campaign", "Welcome referral campaign", 1, "fixed", 25, "application_completed", "Fictional local demo campaign. No cash payouts.");
}

db.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP) WHERE id LIKE '%-demo'").run();
db.prepare("UPDATE users SET referral_code='DEMO-MARIA' WHERE id='customer-demo' AND referral_code IS NULL").run();

  return db;
}

export const db: Database.Database = process.env.DATABASE_URL
  ? new Proxy({} as Database.Database, {
      get() {
        throw new Error("SQLite access is disabled while DATABASE_URL selects PostgreSQL runtime mode.");
      },
    })
  : initializeSQLiteDatabase();

export { dataDirectory };
