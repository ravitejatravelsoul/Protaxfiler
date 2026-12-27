// Versioned backup keys. A keyring lives outside the project and outside every backup
// directory; each backup records which version sealed it, and old versions are kept so
// that old backups stay readable until the owner revokes them.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RecoveryError } from "./errors.mjs";
import { assertKeyLocation, fingerprint, readKey } from "./lib.mjs";

const kind = "protaxfiler-keyring";

function read(file, backupDirectory) {
  assertKeyLocation(file, "keyring", backupDirectory);
  let ring;
  try {
    ring = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new RecoveryError("The keyring cannot be read.");
  }
  if (ring.format !== kind || !Array.isArray(ring.keys)
    || ring.keys.some((item) => !Number.isInteger(item.version) || !/^[0-9a-f]{64}$/i.test(item.key))
    || ring.keys.filter((item) => item.status === "active").length !== 1) {
    throw new RecoveryError("The keyring is damaged: it needs valid keys and exactly one active version.");
  }
  return ring;
}

/** Replaced in one rename, so an interrupted rotation leaves the previous keyring whole. */
function write(file, ring) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(ring, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  fs.renameSync(temporary, file);
}

const newKey = (version) => ({ version, status: "active", createdAt: new Date().toISOString(), key: randomBytes(32).toString("hex") });
/** Never includes key material. */
export const describeKeys = (ring) => ring.keys.map(({ version, status, createdAt, key }) =>
  ({ version, status, createdAt, keyId: fingerprint("backup", Buffer.from(key, "hex")) }));

export function initialiseKeyring(file) {
  assertKeyLocation(file, "keyring");
  if (fs.existsSync(file)) throw new RecoveryError("A keyring already exists there; rotate it instead.");
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const ring = { format: kind, keys: [newKey(1)] };
  write(file, ring);
  return describeKeys(ring);
}

export function rotateKeyring(file) {
  const ring = read(file);
  for (const item of ring.keys) if (item.status === "active") item.status = "retired";
  ring.keys.push(newKey(Math.max(...ring.keys.map((item) => item.version)) + 1));
  write(file, ring);
  return describeKeys(ring);
}

/** A revoked version no longer opens anything. The key is kept, so revocation can be undone by hand. */
export function revokeKey(file, version) {
  const ring = read(file);
  const item = ring.keys.find((candidate) => candidate.version === version);
  if (!item) throw new RecoveryError("The keyring has no such version.");
  if (item.status === "active") throw new RecoveryError("Rotate before revoking the active version.");
  item.status = "revoked";
  write(file, ring);
  return describeKeys(ring);
}

export const listKeys = (file) => describeKeys(read(file));

/**
 * The keys named on a command line: a keyring, or a single key file.
 * `active` seals new backups; `find` opens an existing one.
 */
export function loadKeys({ keyring, keyFile }, backupDirectory) {
  if (keyring) {
    const ring = read(keyring, backupDirectory);
    const entries = ring.keys.map((item) => ({ ...item, key: Buffer.from(item.key, "hex") }));
    return {
      active: entries.find((item) => item.status === "active"),
      find(keyId) {
        const found = entries.find((item) => fingerprint("backup", item.key) === keyId);
        if (!found) throw new RecoveryError("This backup was encrypted with a different key.");
        if (found.status === "revoked") throw new RecoveryError(`Key version ${found.version} has been revoked.`);
        return found.key;
      },
    };
  }
  const key = readKey(keyFile, "backup", backupDirectory);
  return {
    active: { key, version: null },
    find(keyId) {
      if (keyId !== fingerprint("backup", key)) throw new RecoveryError("This backup was encrypted with a different key.");
      return key;
    },
  };
}
