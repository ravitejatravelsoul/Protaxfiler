// Generates this staging installation's secrets, one file per service, so that each
// service receives only what it needs. Existing files are kept: rotating is deliberate.
// The files are ignored by Git and excluded from the image.
//
//   node infra/staging/configure.mjs [--directory <dir>] [--base-url <url>] [--allowed-emails <list>]
//   node infra/staging/configure.mjs --replacement <name> --directory <dir> [--base-url <url>] [--allowed-emails <list>]
//       a replacement for a lost installation: every credential is new, and nothing can start
//       until a backup has been restored into it
//   node infra/staging/configure.mjs --activate --directory <dir>   (MFA key on standard input)
//       points the services at the restored data, and later restores away from it
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const argument = (name) => process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : undefined;
const directory = path.resolve(argument("directory") ?? path.join(import.meta.dirname, "secrets"));
const replacement = argument("replacement");
const bootstrapEmail = "owner@staging.protaxfiler.test";
const allowedEmails = (argument("allowed-emails") ??
  `${bootstrapEmail},preparer@synthetic.protaxfiler.test,reviewer@synthetic.protaxfiler.test,casey@synthetic.protaxfiler.test,robin@synthetic.protaxfiler.test,taylor@synthetic.protaxfiler.test`)
  .split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
if (process.argv.includes("--replacement") && !/^[a-z][a-z0-9]{0,19}$/.test(replacement ?? "")) throw new Error("--replacement needs a short lower-case name.");
if (!allowedEmails.includes(bootstrapEmail) || allowedEmails.some((email) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) {
  throw new Error("--allowed-emails must be a comma-separated list of exact email addresses including the bootstrap administrator.");
}
if (process.argv.includes("--activate")) {
  activate(fs.readFileSync(0, "utf8").trim());
  process.exit(0);
}
if (fs.existsSync(path.join(directory, "app.env"))) {
  console.log("Staging secrets already exist; nothing was changed.");
  process.exit(0);
}
const secret = (bytes = 32) => randomBytes(bytes).toString("base64url");
const passwords = { admin: secret(), app: secret(), worker: secret(), ops: secret(), backup: secret() };
const mfa = secret();
const kek = randomBytes(32).toString("hex");
const identity = () => ({ accessKey: randomBytes(12).toString("hex"), secretKey: randomBytes(32).toString("hex") });
const storage = { admin: identity(), application: identity(), backup: identity(), restore: identity() };
const pair = (prefix) => ({ quarantine: `${prefix}-quarantine`, documents: `${prefix}-documents` });
const buckets = pair(replacement ? `ptf-staging-${replacement}` : "ptf-staging");
const spare = pair("ptf-staging-restore");
const databaseName = replacement ? `protaxfiler_restore_${replacement}` : "protaxfiler";
// Until it is activated, a replacement's recovery identity writes to what the services will use.
const target = replacement ? { reads: spare, writes: buckets } : { reads: buckets, writes: spare };
const access = (verbs, names) => Object.values(names).flatMap((name) => verbs.map((verb) => `${verb}:${name}`));

const database = (user, password, name = databaseName) => `postgresql://${user}:${password}@postgres:5432/${name}`;
const common = {
  PROTAXFILER_ENV: "staging", ENABLE_LOCAL_WORKFLOWS: "true", ENABLE_DEMO_SEED: "false",
  PROTAXFILER_DATABASE_MODE: "local",
  DATABASE_MIGRATION_ROLE: "postgres", DATABASE_APP_ROLE: "protaxfiler_app",
  DATABASE_WORKER_ROLE: "protaxfiler_worker", DATABASE_OPERATIONS_ROLE: "protaxfiler_ops", DATABASE_BACKUP_ROLE: "protaxfiler_backup",
  PROTAXFILER_STACK_HOSTS: "postgres,storage,scanner,mail", APP_BASE_URL: argument("base-url") ?? "http://localhost:3200",
};
// A replacement has none until the restored one is given to it, and will not start without it.
const mfaKey = replacement ? {} : { MFA_ENCRYPTION_KEY: mfa };
const store = (who, names = buckets) => ({
  DOCUMENT_STORAGE: "s3", S3_ENDPOINT: "http://storage:8333", S3_REGION: "us-east-1", S3_SERVER_SIDE_ENCRYPTION: "AES256",
  S3_ACCESS_KEY_ID: who.accessKey, S3_SECRET_ACCESS_KEY: who.secretKey,
  S3_QUARANTINE_BUCKET: names.quarantine, S3_DOCUMENT_BUCKET: names.documents,
  PROTAXFILER_CLAMD_ADDRESS: "scanner:3310",
});
const files = {
  // Used only for a restore, by an operator: it can create databases, so no running service has it.
  "recovery.env": {
    ...common, ...store(storage.backup, target.reads), DATABASE_MIGRATION_URL: database("postgres", passwords.admin, "protaxfiler"), ...mfaKey,
    PROTAXFILER_PG_TOOLS: "local", WEED_S3_SSE_KEK: kek,
    S3_RESTORE_ACCESS_KEY_ID: storage.restore.accessKey, S3_RESTORE_SECRET_ACCESS_KEY: storage.restore.secretKey,
    S3_RESTORE_QUARANTINE_BUCKET: target.writes.quarantine, S3_RESTORE_DOCUMENT_BUCKET: target.writes.documents,
  },
  "postgres.env": { POSTGRES_DB: "protaxfiler", POSTGRES_USER: "postgres", POSTGRES_PASSWORD: passwords.admin },
  "storage.env": { WEED_S3_SSE_KEK: kek },
  "init.env": {
    ...common, DATABASE_MIGRATION_URL: database("postgres", passwords.admin),
    STAGING_ALLOWED_EMAILS: allowedEmails.join(","),
    APP_DB_PASSWORD: passwords.app, WORKER_DB_PASSWORD: passwords.worker, OPS_DB_PASSWORD: passwords.ops, BACKUP_DB_PASSWORD: passwords.backup,
    S3_ENDPOINT: "http://storage:8333", S3_ADMIN_ACCESS_KEY_ID: storage.admin.accessKey, S3_ADMIN_SECRET_ACCESS_KEY: storage.admin.secretKey,
    S3_QUARANTINE_BUCKET: buckets.quarantine, S3_DOCUMENT_BUCKET: buckets.documents,
    S3_RESTORE_QUARANTINE_BUCKET: spare.quarantine, S3_RESTORE_DOCUMENT_BUCKET: spare.documents,
    BOOTSTRAP_ADMIN_EMAIL: bootstrapEmail, BOOTSTRAP_ADMIN_PASSWORD: secret(18),
  },
  "app.env": {
    ...common, ...store(storage.application), DATABASE_URL: database("protaxfiler_app", passwords.app),
    SESSION_SECRET: secret(48), STAGING_ALLOWED_EMAILS: allowedEmails.join(","), ...mfaKey,
    PROTAXFILER_DATA_DIR: "/var/ptf/data", PROTAXFILER_DB_PATH: ":memory:",
  },
  "worker.env": {
    ...common, WORKER_DATABASE_URL: database("protaxfiler_worker", passwords.worker), EMAIL_TRANSPORT: "capture",
    SMTP_HOST: "mail", SMTP_PORT: "1025", MAIL_CAPTURE_API: "http://mail:8025",
    EMAIL_LEASE_SECONDS: "15", EMAIL_RETRY_BASE_SECONDS: "2", PROTAXFILER_FAULT_DIR: "/var/ptf/faults",
  },
  "operations.env": {
    ...common, ...store(storage.backup), DATABASE_OPERATIONS_URL: database("protaxfiler_ops", passwords.ops),
    DATABASE_BACKUP_URL: database("protaxfiler_backup", passwords.backup), ...mfaKey,
    PROTAXFILER_PG_TOOLS: "local", PROTAXFILER_DATA_DIR: "/var/ptf/state", PROTAXFILER_EXPECT_SERVICES: "worker,scheduler",
    PROTAXFILER_HEARTBEAT_STALE_SECONDS: "45",
  },
};
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
for (const [name, values] of Object.entries(files)) writeEnvironment(name, values);
// The storage container runs as another user, so its mounted identity file must be readable.
fs.writeFileSync(path.join(directory, "s3.json"), `${JSON.stringify({ identities: [
  { name: "admin", credentials: [storage.admin], actions: ["Admin", "Read", "Write", "List", "Tagging"] },
  { name: "application", credentials: [storage.application], actions: access(["Read", "Write", "List"], buckets) },
  // Backups read documents and cannot change them.
  { name: "backup", credentials: [storage.backup], actions: access(["Read", "List"], buckets) },
  { name: "restore", credentials: [storage.restore], actions: access(["Read", "Write", "List"], target.writes) },
] }, null, 2)}\n`, { mode: 0o644 });
console.log(`Wrote new staging secrets to ${directory}. They are not committed.`);

function writeEnvironment(name, values) {
  fs.writeFileSync(path.join(directory, name), `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n")}\n`, { mode: 0o600 });
}

function readEnvironment(name) {
  return Object.fromEntries(fs.readFileSync(path.join(directory, name), "utf8").split("\n").filter(Boolean)
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

function activate(key) {
  if (Buffer.from(key, "base64url").length !== 32) throw new Error("Pass the restored MFA key on standard input: 32 bytes, base64url.");
  const app = readEnvironment("app.env");
  if (app.MFA_ENCRYPTION_KEY) throw new Error("This installation is already active; nothing was changed.");
  for (const name of ["app.env", "operations.env"]) writeEnvironment(name, { ...readEnvironment(name), MFA_ENCRYPTION_KEY: key });
  // From here the restored data is the live data, so restores must go elsewhere: the restore
  // command refuses a database in use, and its storage identity loses access to these buckets.
  const recovery = readEnvironment("recovery.env");
  const url = new URL(recovery.DATABASE_MIGRATION_URL);
  url.pathname = new URL(app.DATABASE_URL).pathname;
  writeEnvironment("recovery.env", {
    ...recovery, MFA_ENCRYPTION_KEY: key, DATABASE_MIGRATION_URL: url.toString(),
    S3_QUARANTINE_BUCKET: recovery.S3_RESTORE_QUARANTINE_BUCKET, S3_DOCUMENT_BUCKET: recovery.S3_RESTORE_DOCUMENT_BUCKET,
    S3_RESTORE_QUARANTINE_BUCKET: recovery.S3_QUARANTINE_BUCKET, S3_RESTORE_DOCUMENT_BUCKET: recovery.S3_DOCUMENT_BUCKET,
  });
  const file = path.join(directory, "s3.json");
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  config.identities.find((item) => item.name === "restore").actions = [recovery.S3_QUARANTINE_BUCKET, recovery.S3_DOCUMENT_BUCKET]
    .flatMap((name) => ["Read", "Write", "List"].map((verb) => `${verb}:${name}`));
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  console.log("Activated: the services now use the restored database and documents. Restart storage to apply its identities.");
}
