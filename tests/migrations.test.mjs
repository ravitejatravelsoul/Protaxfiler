import assert from "node:assert/strict";
import fs from "node:fs";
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
    assert.deepEqual(files, ["0001_initial_schema.sql", "0002_initial_indexes.sql"]);

    for (const file of files) {
      const version = Number(file.slice(0, 4));
      db.transaction(() => {
        db.exec(fs.readFileSync(path.join(migrationsDirectory, file), "utf8"));
        db.prepare("INSERT INTO schema_migrations(version) VALUES (?)").run(version);
      })();
    }

    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
    for (const table of ["users", "profiles", "applications", "documents", "messages", "audit_logs", "leads", "referrals", "referral_ledger", "invoices", "support_requests", "settings"]) {
      assert.ok(tables.has(table), `missing table ${table}`);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get().count, 2);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  } finally {
    db.close();
  }
});
