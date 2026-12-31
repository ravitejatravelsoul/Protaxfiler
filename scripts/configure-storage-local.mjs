// Creates random local object-storage credentials: a server identity file for SeaweedFS and
// the matching application settings in .env.local. Safe to run again; existing values are kept.
import { randomBytes } from "node:crypto";
import fs from "node:fs";

const identityFile = "infra/storage/s3.json";
const environmentFile = ".env.local";
const key = () => randomBytes(12).toString("hex");
const secret = () => randomBytes(32).toString("hex");

const bucketAccess = (quarantine, documents) => [quarantine, documents].flatMap((bucket) => [`Read:${bucket}`, `Write:${bucket}`, `List:${bucket}`]);

const existing = fs.existsSync(identityFile) ? JSON.parse(fs.readFileSync(identityFile, "utf8")) : null;
const identity = (name, actions) => ({
  name,
  credentials: existing?.identities.find((item) => item.name === name)?.credentials ?? [{ accessKey: key(), secretKey: secret() }],
  actions,
});
// The administrator creates buckets. The application can only read, write and list its own two.
const identities = [
  identity("admin", ["Admin", "Read", "Write", "List", "Tagging"]),
  identity("application", bucketAccess("ptf-quarantine", "ptf-documents")),
  identity("tests", bucketAccess("ptf-test-quarantine", "ptf-test-documents")),
  identity("backup-tests", bucketAccess("ptf-test-backups", "ptf-test-backups")),
  // Used only to restore a backup into an isolated installation; it cannot reach the other buckets.
  identity("restore", bucketAccess("ptf-restore-quarantine", "ptf-restore-documents")),
];
// The container runs as another user, so the mounted file has to be readable by it.
fs.writeFileSync(identityFile, `${JSON.stringify({ identities }, null, 2)}\n`, { mode: 0o644 });

// Key-encryption key for server-side encryption. Losing it makes stored objects unreadable.
const keyFile = "infra/storage/.env";
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, `S3_SSE_KEK=${secret()}\n`, { mode: 0o600, flag: "wx" });

const credentials = (name) => identities.find((item) => item.name === name).credentials[0];
const settings = {
  S3_ENDPOINT: "http://127.0.0.1:54390",
  S3_REGION: "us-east-1",
  S3_ACCESS_KEY_ID: credentials("application").accessKey,
  S3_SECRET_ACCESS_KEY: credentials("application").secretKey,
  S3_QUARANTINE_BUCKET: "ptf-quarantine",
  S3_DOCUMENT_BUCKET: "ptf-documents",
  S3_SERVER_SIDE_ENCRYPTION: "AES256",
  S3_TEST_ACCESS_KEY_ID: credentials("tests").accessKey,
  S3_TEST_SECRET_ACCESS_KEY: credentials("tests").secretKey,
  S3_TEST_QUARANTINE_BUCKET: "ptf-test-quarantine",
  S3_TEST_DOCUMENT_BUCKET: "ptf-test-documents",
  S3_BACKUP_TEST_BUCKET: "ptf-test-backups",
  BACKUP_S3_ENDPOINT: "http://127.0.0.1:54390",
  BACKUP_S3_REGION: "us-east-1",
  BACKUP_S3_ACCESS_KEY_ID: credentials("backup-tests").accessKey,
  BACKUP_S3_SECRET_ACCESS_KEY: credentials("backup-tests").secretKey,
  S3_ADMIN_ACCESS_KEY_ID: credentials("admin").accessKey,
  S3_ADMIN_SECRET_ACCESS_KEY: credentials("admin").secretKey,
  S3_RESTORE_ACCESS_KEY_ID: credentials("restore").accessKey,
  S3_RESTORE_SECRET_ACCESS_KEY: credentials("restore").secretKey,
  S3_RESTORE_QUARANTINE_BUCKET: "ptf-restore-quarantine",
  S3_RESTORE_DOCUMENT_BUCKET: "ptf-restore-documents",
  CLAMD_TEST_ADDRESS: "127.0.0.1:54391",
};
const current = fs.existsSync(environmentFile) ? fs.readFileSync(environmentFile, "utf8") : "";
const missing = Object.entries(settings).filter(([name]) => !new RegExp(`^${name}=`, "m").test(current));
if (missing.length) {
  fs.appendFileSync(environmentFile, `${current && !current.endsWith("\n") ? "\n" : ""}${missing.map(([name, value]) => `${name}=${value}`).join("\n")}\n`, { mode: 0o600 });
}
console.log(`Wrote ${identityFile}; added ${missing.length} setting(s) to ${environmentFile}. Neither file is committed.`);
console.log("To use object storage, also set DOCUMENT_STORAGE=s3 in .env.local.");
