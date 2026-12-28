// Generates this staging installation's secrets, one file per service, so that each
// service receives only what it needs. Existing files are kept: rotating is deliberate.
// The files are ignored by Git and excluded from the image.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const directory = path.join(import.meta.dirname, "secrets");
if (fs.existsSync(path.join(directory, "app.env"))) {
  console.log("Staging secrets already exist; nothing was changed.");
  process.exit(0);
}
const secret = (bytes = 32) => randomBytes(bytes).toString("base64url");
const passwords = { admin: secret(), app: secret(), worker: secret(), ops: secret() };
const mfa = secret();
const kek = randomBytes(32).toString("hex");
const identity = () => ({ accessKey: randomBytes(12).toString("hex"), secretKey: randomBytes(32).toString("hex") });
const storage = { admin: identity(), application: identity(), backup: identity(), restore: identity() };
const buckets = { quarantine: "ptf-staging-quarantine", documents: "ptf-staging-documents" };
const restore = { quarantine: "ptf-staging-restore-quarantine", documents: "ptf-staging-restore-documents" };
const access = (verbs, names) => Object.values(names).flatMap((name) => verbs.map((verb) => `${verb}:${name}`));

const database = (user, password) => `postgresql://${user}:${password}@postgres:5432/protaxfiler`;
const common = {
  PROTAXFILER_ENV: "staging", ENABLE_LOCAL_WORKFLOWS: "true", ENABLE_DEMO_SEED: "false",
  PROTAXFILER_STACK_HOSTS: "postgres,storage,scanner,mail", APP_BASE_URL: "http://localhost:3200",
};
const store = (who) => ({
  DOCUMENT_STORAGE: "s3", S3_ENDPOINT: "http://storage:8333", S3_REGION: "us-east-1", S3_SERVER_SIDE_ENCRYPTION: "AES256",
  S3_ACCESS_KEY_ID: who.accessKey, S3_SECRET_ACCESS_KEY: who.secretKey,
  S3_QUARANTINE_BUCKET: buckets.quarantine, S3_DOCUMENT_BUCKET: buckets.documents,
  PROTAXFILER_CLAMD_ADDRESS: "scanner:3310",
});
const files = {
  // Used only for a restore, by an operator: it can create databases, so no running service has it.
  "recovery.env": {
    ...common, ...store(storage.backup), DATABASE_MIGRATION_URL: database("postgres", passwords.admin), MFA_ENCRYPTION_KEY: mfa,
    PROTAXFILER_PG_TOOLS: "local", WEED_S3_SSE_KEK: kek,
    S3_RESTORE_ACCESS_KEY_ID: storage.restore.accessKey, S3_RESTORE_SECRET_ACCESS_KEY: storage.restore.secretKey,
    S3_RESTORE_QUARANTINE_BUCKET: restore.quarantine, S3_RESTORE_DOCUMENT_BUCKET: restore.documents,
  },
  "postgres.env": { POSTGRES_DB: "protaxfiler", POSTGRES_USER: "postgres", POSTGRES_PASSWORD: passwords.admin },
  "storage.env": { WEED_S3_SSE_KEK: kek },
  "init.env": {
    ...common, DATABASE_MIGRATION_URL: database("postgres", passwords.admin),
    APP_DB_PASSWORD: passwords.app, WORKER_DB_PASSWORD: passwords.worker, OPS_DB_PASSWORD: passwords.ops,
    S3_ENDPOINT: "http://storage:8333", S3_ADMIN_ACCESS_KEY_ID: storage.admin.accessKey, S3_ADMIN_SECRET_ACCESS_KEY: storage.admin.secretKey,
    S3_QUARANTINE_BUCKET: buckets.quarantine, S3_DOCUMENT_BUCKET: buckets.documents,
    S3_RESTORE_QUARANTINE_BUCKET: restore.quarantine, S3_RESTORE_DOCUMENT_BUCKET: restore.documents,
    BOOTSTRAP_ADMIN_EMAIL: "owner@staging.protaxfiler.test", BOOTSTRAP_ADMIN_PASSWORD: secret(18),
  },
  "app.env": { ...common, ...store(storage.application), DATABASE_URL: database("protaxfiler_app", passwords.app), SESSION_SECRET: secret(48), MFA_ENCRYPTION_KEY: mfa, PROTAXFILER_DATA_DIR: "/var/ptf/data", PROTAXFILER_DB_PATH: ":memory:" },
  "worker.env": {
    ...common, WORKER_DATABASE_URL: database("protaxfiler_worker", passwords.worker), EMAIL_TRANSPORT: "capture",
    SMTP_HOST: "mail", SMTP_PORT: "1025", MAIL_CAPTURE_API: "http://mail:8025",
    EMAIL_LEASE_SECONDS: "15", EMAIL_RETRY_BASE_SECONDS: "2", PROTAXFILER_FAULT_DIR: "/var/ptf/faults",
  },
  "operations.env": {
    ...common, ...store(storage.backup), DATABASE_MIGRATION_URL: database("protaxfiler_ops", passwords.ops), MFA_ENCRYPTION_KEY: mfa,
    PROTAXFILER_PG_TOOLS: "local", PROTAXFILER_DATA_DIR: "/var/ptf/state", PROTAXFILER_EXPECT_SERVICES: "worker,scheduler",
    PROTAXFILER_HEARTBEAT_STALE_SECONDS: "45",
  },
};
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
for (const [name, values] of Object.entries(files)) {
  fs.writeFileSync(path.join(directory, name), `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n")}\n`, { mode: 0o600 });
}
// The storage container runs as another user, so its mounted identity file must be readable.
fs.writeFileSync(path.join(directory, "s3.json"), `${JSON.stringify({ identities: [
  { name: "admin", credentials: [storage.admin], actions: ["Admin", "Read", "Write", "List", "Tagging"] },
  { name: "application", credentials: [storage.application], actions: access(["Read", "Write", "List"], buckets) },
  // Backups read documents and cannot change them.
  { name: "backup", credentials: [storage.backup], actions: access(["Read", "List"], buckets) },
  { name: "restore", credentials: [storage.restore], actions: access(["Read", "Write", "List"], restore) },
] }, null, 2)}\n`, { mode: 0o644 });
console.log(`Wrote new staging secrets to ${directory}. They are not committed.`);
