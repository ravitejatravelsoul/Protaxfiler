import Database from "better-sqlite3";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const dbPath = process.env.PROTAXFILER_DB_PATH ?? path.join(os.homedir(), ".protaxfiler", "protaxfiler.sqlite");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  tax_year INTEGER NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER DEFAULT 0,
  assigned_preparer TEXT,
  FOREIGN KEY(customer_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT,
  action TEXT NOT NULL,
  target_id TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

const count = db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number };
if (count.count === 0) {
  const insert = db.prepare("INSERT INTO users (id,email,password_hash,name,role) VALUES (?,?,?,?,?)");
  insert.run("customer-demo","demo@protaxfiler.test","demo","Maria Thompson","customer");
  insert.run("preparer-demo","preparer@protaxfiler.test","demo","Jordan Lee","tax_preparer");
  insert.run("admin-demo","admin@protaxfiler.test","demo","Alex Morgan","administrator");
  db.prepare("INSERT INTO applications (id,customer_id,tax_year,status,progress,assigned_preparer) VALUES (?,?,?,?,?,?)")
    .run("app-2025","customer-demo",2025,"In Preparation",68,"Jordan Lee");
}
