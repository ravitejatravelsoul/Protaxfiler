// Encrypted, consistent backup of a local PostgreSQL database and its private documents.
//
//   node --env-file=.env.local scripts/backup.mjs keys --out <key file>
//   node --env-file=.env.local scripts/backup.mjs keyring init|rotate|list|revoke --keyring <file> [--version n]
// Wherever --key-file is accepted, --keyring <file> may be given instead.
//   node --env-file=.env.local scripts/backup.mjs create --out <directory> --key-file <file> [--database <name>] [--test]
//   node --env-file=.env.local scripts/backup.mjs verify --backup <directory> --key-file <file> [--database <name>] [--test]
//   node --env-file=.env.local scripts/backup.mjs key-bundle --out <file> --recovery-key-file <file>
//
// The database is dumped from one exported snapshot, and the document inventory and the
// reconciliation figures are read from that same snapshot. Unscanned (quarantine) files
// are never backed up. A backup that cannot be completed is left as *.partial.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDocumentStore, testStorageEnvironment } from "../lib/object-store.mjs";
import { argument } from "./local-database.mjs";
import {
  applicationMfaKey, assertSameServer, connect, databaseName, databaseRoleUrl, fingerprint, format, openBackup, pgDump,
  readKey, reconciliation, RecoveryError, recordCheck, repositoryMigrations, seal, sha256, writeNewKey,
} from "./recovery/lib.mjs";
import { initialiseKeyring, listKeys, loadKeys, revokeKey, rotateKeyring } from "./recovery/keys.mjs";
import { encryptToFile } from "./recovery/stream.mjs";

const command = process.argv[2];
const started = Date.now();
const seconds = () => Number(((Date.now() - started) / 1000).toFixed(2));
/** The largest resident size this process reached; pg_dump runs in the database container. */
const peakMemoryMiB = () => Math.round(process.resourceUsage().maxRSS / 1024);
const keyArguments = () => ({ keyring: argument("keyring"), keyFile: argument("key-file") });

/** Each record is read from the adapter that holds it; there is no fallback between them. */
function stores() {
  const env = process.argv.includes("--test") ? { ...process.env, ...testStorageEnvironment(process.env) } : process.env;
  const root = path.resolve(process.env.PROTAXFILER_DATA_DIR ?? path.join(process.env.USERPROFILE ?? process.env.HOME ?? ".", ".protaxfiler"), "private-documents-postgres");
  const made = {};
  return (kind) => made[kind] ??= createDocumentStore({ ...env, DOCUMENT_STORAGE: kind }, root);
}

async function create() {
  const out = argument("out");
  if (!out) throw new RecoveryError("--out <directory> is required.");
  const backupId = `backup-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  const directory = path.resolve(out, backupId);
  const { key, version: keyVersion } = loadKeys(keyArguments(), path.resolve(out)).active;
  const mfaKey = applicationMfaKey();
  const url = databaseRoleUrl("backup", argument("database"));
  const partial = `${directory}.partial`;
  fs.mkdirSync(path.join(partial, "documents"), { recursive: true, mode: 0o700 });
  const write = async (name, source) => ({ file: name, ...await encryptToFile(key, name, source, path.join(partial, name)) });

  const client = await connect(url);
  try {
    await assertSameServer(client);
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const snapshot = (await client.query("SELECT pg_export_snapshot() AS id")).rows[0].id;
    const applied = (await client.query("SELECT version FROM schema_migrations ORDER BY version")).rows.map((row) => row.version);
    const known = repositoryMigrations();
    const unknown = applied.filter((version) => !known.some((item) => item.version === version));
    if (unknown.length) throw new RecoveryError(`The database has migrations this checkout does not: ${unknown.join(", ")}.`);
    const installation = (await client.query("SELECT id FROM storage_installation")).rows[0].id;
    const serverVersion = (await client.query("SHOW server_version_num")).rows[0].server_version_num;
    const figures = await reconciliation(client);
    const records = (await client.query("SELECT id,object_name,sha256,byte_size,storage_backend FROM documents ORDER BY id")).rows;
    const legacyProfileCopies = applied.includes(1)
      ? (await client.query("SELECT count(*)::int AS n FROM applications WHERE taxpayer_json<>'{}'::jsonb")).rows[0].n : 0;
    // The dump is encrypted as it arrives; it is never held whole.
    const dump = pgDump(["-d", databaseName(url), "--format=custom", "--enable-row-security", `--snapshot=${snapshot}`], url);
    let databaseFile;
    try {
      databaseFile = await write("database.dump.enc", dump.output);
      await dump.done;
    } catch (error) {
      dump.stop();
      throw error;
    }
    await client.query("COMMIT");
    const databaseSeconds = seconds();

    // Stored objects are immutable, so reading them after the snapshot cannot change what was recorded.
    const store = stores();
    const documents = [];
    const problems = [];
    for (const record of records) {
      const bytes = await store(record.storage_backend).get("documents", record.object_name);
      if (!bytes || bytes.length !== record.byte_size || sha256(bytes) !== record.sha256) {
        problems.push(record.id);
        continue;
      }
      // One document at a time; a stored document is at most 10 MiB.
      documents.push({ id: record.id, objectKey: record.object_name, ...await write(`documents/${record.id}.enc`, [bytes]) });
    }
    if (problems.length) {
      throw new RecoveryError(`${problems.length} document(s) are missing or do not match their record, for example ${problems[0]}. Run db:reconcile-documents.`);
    }
    const manifest = {
      format, backupId, createdAt: new Date().toISOString(), sourceDatabase: databaseName(url), installation, serverVersion,
      migrations: known.filter((item) => applied.includes(item.version)),
      database: databaseFile, documents, reconciliation: figures, legacyProfileCopies,
      applicationKeys: { mfa: fingerprint("mfa", mfaKey) },
    };
    await write("manifest.enc", [Buffer.from(JSON.stringify(manifest))]);
    fs.writeFileSync(path.join(partial, "header.json"), JSON.stringify({ format, backupId, keyId: fingerprint("backup", key), keyVersion }), { flag: "wx", mode: 0o600 });
    fs.renameSync(partial, directory);
    return {
      result: "created", backup: directory, documents: documents.length,
      documentBytes: documents.reduce((total, item) => total + item.bytes, 0), databaseBytes: databaseFile.bytes,
      migrationVersion: applied.at(-1), keyVersion, databaseSeconds, seconds: seconds(), peakMemoryMiB: peakMemoryMiB(),
    };
  } finally {
    await client.end();
  }
}

async function verify() {
  const directory = argument("backup");
  if (!directory) throw new RecoveryError("--backup <directory> is required.");
  const url = databaseRoleUrl("operations", argument("database"));
  const subject = path.basename(path.resolve(directory));
  try {
    const opened = await openBackup(path.resolve(directory), loadKeys(keyArguments(), path.resolve(directory)));
    const { manifest } = opened;
    await opened.verifyAll();
    const known = repositoryMigrations();
    for (const item of manifest.migrations) {
      if (!known.some((mine) => mine.version === item.version && mine.sha256 === item.sha256)) {
        throw new RecoveryError(`Migration ${item.file} in the backup does not match this checkout.`);
      }
    }
    const summary = { documents: manifest.documents.length, migrationVersion: manifest.migrations.at(-1).version, seconds: seconds(), peakMemoryMiB: peakMemoryMiB() };
    await recordCheck(url, "backup_verification", "passed", subject, summary);
    return { result: "verified", backup: path.resolve(directory), ...summary };
  } catch (error) {
    await recordCheck(url, "backup_verification", "failed", subject, {});
    throw error;
  }
}

/** The application secrets a restored installation needs, under a second, separate key. */
function keyBundle() {
  const out = argument("out");
  if (!out) throw new RecoveryError("--out <file> is required.");
  const key = readKey(argument("recovery-key-file"), "recovery");
  const secrets = { mfaKey: applicationMfaKey().toString("base64url") };
  if (fs.existsSync("infra/storage/.env")) {
    const kek = /^S3_SSE_KEK=(.+)$/m.exec(fs.readFileSync("infra/storage/.env", "utf8"));
    // Needed to recover the live storage volume itself; restored copies are re-encrypted by their own store.
    if (kek) secrets.storageEncryptionKey = kek[1].trim();
  }
  // A containerised installation gives the storage key in the environment instead.
  if (process.env.WEED_S3_SSE_KEK) secrets.storageEncryptionKey = process.env.WEED_S3_SSE_KEK;
  fs.writeFileSync(path.resolve(out), seal(key, "key-bundle", Buffer.from(JSON.stringify(secrets))), { flag: "wx", mode: 0o600 });
  return { result: "key bundle written", file: path.resolve(out), contains: Object.keys(secrets) };
}

try {
  if (command === "keys") {
    const out = argument("out");
    if (!out) throw new RecoveryError("--out <key file> is required.");
    writeNewKey(out);
    console.log(JSON.stringify({ result: "key written", file: path.resolve(out) }));
  } else if (command === "keyring") {
    const file = argument("keyring");
    const operation = process.argv[3];
    const actions = { init: initialiseKeyring, rotate: rotateKeyring, list: listKeys, revoke: (name) => revokeKey(name, Number(argument("version"))) };
    if (!file || !actions[operation]) throw new RecoveryError("Use: keyring init|rotate|list|revoke --keyring <file>.");
    console.log(JSON.stringify({ result: operation, keys: actions[operation](file) }));
  } else if (command === "create") console.log(JSON.stringify(await create(), null, 2));
  else if (command === "verify") console.log(JSON.stringify(await verify(), null, 2));
  else if (command === "key-bundle") console.log(JSON.stringify(keyBundle(), null, 2));
  else throw new RecoveryError("Use: keys | keyring | create | verify | key-bundle.");
} catch (error) {
  console.error(error instanceof RecoveryError ? error.message : `Backup failed: ${error.code ?? error.name}: ${error.message}`);
  process.exitCode = 1;
}
