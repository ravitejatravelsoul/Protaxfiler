// Shared parts of the local backup, verification and restore commands.
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";

export const format = 1;
const magic = Buffer.from("PTFB1");

/** A refusal with a message that is safe to print; nothing has been partially applied. */
export class RecoveryError extends Error {
  constructor(message) {
    super(message);
    this.name = "RecoveryError";
  }
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const fingerprint = (purpose, key) => sha256(Buffer.concat([Buffer.from(`${purpose}:`), key])).slice(0, 16);

const inside = (parent, child) => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/** Keys are 32 random bytes as hex, kept apart from the backups and from the project. */
export function readKey(file, label, backupDirectory) {
  if (!file) throw new RecoveryError(`A ${label} key file is required.`);
  if (backupDirectory && inside(backupDirectory, file)) throw new RecoveryError(`The ${label} key must not be stored with the backup.`);
  if (inside(process.cwd(), file)) throw new RecoveryError(`The ${label} key must be kept outside the project directory.`);
  let text;
  try {
    text = fs.readFileSync(file, "utf8").trim();
  } catch {
    throw new RecoveryError(`The ${label} key file cannot be read.`);
  }
  if (!/^[0-9a-f]{64}$/i.test(text)) throw new RecoveryError(`The ${label} key file is not a 32-byte hex key.`);
  return Buffer.from(text, "hex");
}

export function writeNewKey(file) {
  if (inside(process.cwd(), file)) throw new RecoveryError("Keys must be kept outside the project directory.");
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, `${randomBytes(32).toString("hex")}\n`, { flag: "wx", mode: 0o600 });
}

/** AES-256-GCM. The artifact's name is authenticated, so files cannot be swapped. */
export function seal(key, name, bytes) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(name));
  return Buffer.concat([magic, iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}

export function open(key, name, sealed) {
  if (sealed.length < magic.length + 28 || !sealed.subarray(0, magic.length).equals(magic)) {
    throw new RecoveryError(`${name} is not a backup artifact or is truncated.`);
  }
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(magic.length, magic.length + 12));
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(magic.length + 12, sealed.length - 16)), decipher.final()]);
  } catch {
    throw new RecoveryError(`${name} failed authentication: the key is wrong or the file was modified.`);
  }
}

/** The MFA encryption key of an installation: the setting, or the file in its data directory. */
export function applicationMfaKey(env = process.env) {
  if (env.MFA_ENCRYPTION_KEY) return Buffer.from(env.MFA_ENCRYPTION_KEY, "base64url");
  const file = path.join(env.PROTAXFILER_DATA_DIR ?? path.join(os.homedir(), ".protaxfiler"), "mfa.encryption-key");
  try {
    return fs.readFileSync(file);
  } catch {
    throw new RecoveryError("The application's MFA encryption key was not found. Set PROTAXFILER_DATA_DIR or MFA_ENCRYPTION_KEY.");
  }
}

export function localAdminUrl(database) {
  if (process.env.NODE_ENV === "production" || process.env.ENABLE_LOCAL_WORKFLOWS !== "true") {
    throw new RecoveryError("Recovery commands only run with ENABLE_LOCAL_WORKFLOWS=true outside production.");
  }
  const base = process.argv.includes("--test") ? process.env.DATABASE_TEST_MIGRATION_URL : process.env.DATABASE_MIGRATION_URL;
  if (!base) throw new RecoveryError("The local PostgreSQL migration URL is required.");
  const url = new URL(base);
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw new RecoveryError("Refusing to use a database that is not on this machine.");
  if (database) url.pathname = `/${database}`;
  return url.toString();
}

export const databaseName = (url) => decodeURIComponent(new URL(url).pathname.slice(1));

export async function connect(url) {
  const client = new pg.Client({ connectionString: url, application_name: "protaxfiler-recovery" });
  await client.connect();
  return client;
}

const container = () => process.env.PROTAXFILER_PG_CONTAINER || "postgres-postgres-1";

/** Runs a PostgreSQL client tool inside the local server's container, so versions always match. */
export function pgTool(command, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", ["exec", "-i", container(), command, "-U", "postgres", ...args], { windowsHide: true });
    const out = [];
    let errors = "";
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => { if (errors.length < 4000) errors += chunk; });
    child.on("error", () => reject(new RecoveryError("Docker is required to run the PostgreSQL backup tools.")));
    child.on("close", (code) => code === 0 ? resolve(Buffer.concat(out))
      : reject(new RecoveryError(`${command} failed: ${errors.split("\n").find(Boolean) ?? `exit ${code}`}`)));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** The tools must talk to the very server the connection string names. */
export async function assertSameServer(client) {
  const query = "SELECT system_identifier::text FROM pg_control_system()";
  const viaUrl = (await client.query(query)).rows[0].system_identifier;
  const viaTool = String(await pgTool("psql", ["-d", "postgres", "-Atc", query])).trim();
  if (viaUrl !== viaTool) throw new RecoveryError(`Container ${container()} is not the server in the connection string.`);
}

export function repositoryMigrations() {
  const directory = path.join(process.cwd(), "postgres", "migrations");
  return fs.readdirSync(directory).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name)).sort().map((file) => ({
    version: Number(file.slice(0, 4)), file,
    // Line endings differ between checkouts; the statements are what must match.
    sha256: sha256(fs.readFileSync(path.join(directory, file), "utf8").replace(/\r\n/g, "\n")),
  }));
}

/** Exact counts and content digests of every table, plus the money and history totals. */
export async function reconciliation(client) {
  const tables = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname`)).rows;
  const records = {};
  for (const { relname } of tables) {
    const row = (await client.query(`SELECT count(*)::int AS rows,
      md5(COALESCE(string_agg(md5(t::text),'' ORDER BY md5(t::text)),'')) AS digest FROM public."${relname}" t`)).rows[0];
    records[relname] = row;
  }
  const one = async (sql) => (await client.query(sql)).rows[0];
  const financial = await one(`SELECT
    (SELECT count(*)::int FROM invoices) AS invoices,
    (SELECT count(*)::int FROM invoice_entries) AS "invoiceEntries",
    (SELECT COALESCE(sum(amount_cents),0)::text FROM invoice_entries) AS "invoiceBalanceCents",
    (SELECT md5(COALESCE(string_agg(invoice_id::text||':'||total,',' ORDER BY invoice_id),''))
       FROM (SELECT invoice_id,sum(amount_cents)::text AS total FROM invoice_entries GROUP BY invoice_id) b) AS "invoiceBalancesDigest",
    (SELECT count(*)::int FROM referral_ledger) AS "referralEntries",
    (SELECT COALESCE(sum(amount_cents),0)::text FROM referral_ledger) AS "referralCreditCents"`);
  const history = await one(`SELECT
    (SELECT count(*)::int FROM applications) AS applications,
    (SELECT COALESCE(jsonb_object_agg(status,total),'{}') FROM (SELECT status,count(*) AS total FROM applications GROUP BY status) s) AS statuses,
    (SELECT count(*)::int FROM application_events) AS events,
    (SELECT count(*)::int FROM filing_information) AS "filingRevisions",
    (SELECT count(*)::int FROM return_reviews) AS "returnReviews"`);
  return { records, financial, history };
}

/** Differences between two reconciliations, as readable names. */
export function differences(expected, actual) {
  const found = [];
  for (const group of ["records", "financial", "history"]) {
    for (const name of new Set([...Object.keys(expected[group]), ...Object.keys(actual[group])])) {
      if (JSON.stringify(sorted(expected[group][name])) !== JSON.stringify(sorted(actual[group][name]))) found.push(`${group}.${name}`);
    }
  }
  return found;
}
const sorted = (value) => value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;

/**
 * Reads and authenticates a whole backup. Throws unless every expected file is present,
 * unmodified and nothing else is there.
 */
export function readBackup(directory, key, { keepContents = false } = {}) {
  let header;
  try {
    header = JSON.parse(fs.readFileSync(path.join(directory, "header.json"), "utf8"));
  } catch {
    throw new RecoveryError("This is not a complete backup: header.json is missing or unreadable.");
  }
  if (header.format !== format) throw new RecoveryError(`Unsupported backup format ${header.format}.`);
  if (header.keyId !== fingerprint("backup", key)) throw new RecoveryError("This backup was encrypted with a different key.");
  const read = (name) => {
    let sealed;
    try {
      sealed = fs.readFileSync(path.join(directory, name));
    } catch {
      throw new RecoveryError(`The backup is incomplete: ${name} is missing.`);
    }
    return open(key, name, sealed);
  };
  const manifest = JSON.parse(read("manifest.enc").toString("utf8"));
  if (manifest.backupId !== header.backupId) throw new RecoveryError("The manifest belongs to a different backup.");

  const expected = new Set(["header.json", "manifest.enc", manifest.database.file, ...manifest.documents.map((item) => item.file)]);
  const present = fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())
    .map((item) => path.relative(directory, path.join(item.parentPath, item.name)).replaceAll("\\", "/"));
  const extra = present.filter((name) => !expected.has(name));
  if (extra.length) throw new RecoveryError(`The backup contains unexpected files: ${extra.slice(0, 3).join(", ")}.`);

  const check = (item) => {
    const bytes = read(item.file);
    if (bytes.length !== item.bytes || sha256(bytes) !== item.sha256) throw new RecoveryError(`${item.file} does not match the manifest.`);
    return keepContents ? bytes : null;
  };
  const database = check(manifest.database);
  const documents = manifest.documents.map((item) => ({ ...item, contents: check(item) }));
  return { header, manifest, database, documents };
}

/** Records the result of a check for the operations view. Never fails the command. */
export async function recordCheck(url, kind, status, subject, summary) {
  try {
    const client = await connect(url);
    try {
      await client.query("INSERT INTO operational_checks(kind,status,subject,summary) VALUES($1,$2,$3,$4::jsonb)", [kind, status, subject, JSON.stringify(summary)]);
    } finally {
      await client.end();
    }
  } catch (error) {
    console.error(`The result could not be recorded (${error.code ?? error.name}).`);
  }
}
