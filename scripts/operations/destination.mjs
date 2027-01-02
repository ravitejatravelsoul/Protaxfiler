import { createHash } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { Transform } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { pipeline } from "node:stream/promises";
import {
  GetObjectCommand, ListObjectVersionsCommand, ListObjectsV2Command, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { loadKeys } from "../recovery/keys.mjs";
import { openBackup, RecoveryError } from "../recovery/lib.mjs";

export function directoryDestination(root) {
  return {
    name: "local-directory",
    async store(backupDirectory, keyring) {
      const target = path.resolve(root, path.basename(backupDirectory));
      const partial = `${target}.partial`;
      fs.mkdirSync(partial, { recursive: true, mode: 0o700 });
      const files = fs.readdirSync(backupDirectory, { recursive: true, withFileTypes: true }).filter((item) => item.isFile());
      for (const item of files) {
        const source = path.join(item.parentPath, item.name);
        const copy = path.join(partial, path.relative(backupDirectory, source));
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        await pipeline(fs.createReadStream(source), fs.createWriteStream(copy, { mode: 0o600 }));
      }
      const opened = await openBackup(partial, loadKeys({ keyring }, partial));
      await opened.verifyAll();
      if (fs.existsSync(target)) throw new RecoveryError("The secondary destination already holds a backup with that name.");
      fs.renameSync(partial, target);
      return target;
    },
  };
}

const notFound = (error) => error?.$metadata?.httpStatusCode === 404 || ["NotFound", "NoSuchKey"].includes(error?.name);
const normalizePrefix = (value) => {
  const parts = String(value ?? "").split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === ".." || part.includes("\\"))) {
    throw new RecoveryError("The remote backup prefix is invalid.");
  }
  return parts.join("/");
};

async function digestBody(body) {
  if (!body) throw new RecoveryError("The remote backup object has no content.");
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of body) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { bytes, sha256: hash.digest("hex") };
}

const digestFile = (file) => digestBody(fs.createReadStream(file));
const matchesRecord = (digest, record) => digest?.bytes === record.bytes && digest.sha256 === record.sha256;
function sumObjectBytes(items) {
  return items.reduce((total, item) => {
    const size = Number(item.Size);
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(total + size)) {
      throw new RecoveryError("The remote backup provider returned an invalid object size.");
    }
    return total + size;
  }, 0);
}

function validateBackupRecords(records) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new RecoveryError("The remote backup completion marker is invalid.");
  }
  const paths = new Set();
  for (const record of records) {
    if (!record || typeof record !== "object" || Array.isArray(record)
      || typeof record.path !== "string" || record.path.startsWith("/")
      || record.path.includes("\\") || record.path.includes("\0") || /^[A-Za-z]:/.test(record.path)
      || record.path.split("/").some((part) => !part || part === "." || part === "..")
      || !Number.isSafeInteger(record.bytes) || record.bytes < 0 || !/^[a-f0-9]{64}$/.test(record.sha256)
      || paths.has(record.path)) {
      throw new RecoveryError("The remote backup completion marker contains an invalid file record.");
    }
    paths.add(record.path);
  }
  return records;
}

function validateBackupMarker(marker, name) {
  if (!marker || typeof marker !== "object" || Array.isArray(marker) || marker.backup !== name) {
    throw new RecoveryError("The remote backup completion marker is invalid.");
  }
  const records = validateBackupRecords(marker.files);
  if (marker.format === 1) return { records, objectPrefix: "" };
  if (marker.format === 2 && typeof marker.objectPrefix === "string"
    && /^attempts\/[a-f0-9]{64}$/.test(marker.objectPrefix)) {
    return { records, objectPrefix: `${marker.objectPrefix}/` };
  }
  throw new RecoveryError("The remote backup completion marker is invalid.");
}

async function readSmallBody(body) {
  if (!body) throw new RecoveryError("The remote backup marker has no content.");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new RecoveryError("The remote backup marker is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function retry(operation, attempts, initialDelay) {
  return (async () => {
    let failure;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        failure = error;
        if (notFound(error)) throw error;
        if (attempt + 1 < attempts) await delay(initialDelay * 2 ** attempt);
      }
    }
    throw failure;
  })();
}

/** S3-compatible remote storage; encrypted artifacts are uploaded over verified HTTPS. */
export function s3Destination({
  bucket, prefix = "", env = process.env, client, maxBytes = null, warnPercent = 80, envPrefix = "BACKUP_S3",
} = {}) {
  if (!bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new RecoveryError("A valid remote backup bucket is required.");
  if (maxBytes !== null && (!Number.isSafeInteger(maxBytes) || maxBytes < 1)) throw new RecoveryError("The remote backup storage limit is invalid.");
  if (!Number.isInteger(warnPercent) || warnPercent < 1 || warnPercent > 80) throw new RecoveryError("The remote backup warning threshold is invalid.");
  if (!["BACKUP_S3", "BACKUP_B2"].includes(envPrefix)) throw new RecoveryError("The remote backup credential namespace is invalid.");
  const setting = (name) => env[`${envPrefix}_${name}`];
  const endpoint = setting("ENDPOINT");
  const accessKeyId = setting("ACCESS_KEY_ID");
  const secretAccessKey = setting("SECRET_ACCESS_KEY");
  if (!endpoint || !accessKeyId || !secretAccessKey) throw new RecoveryError("The remote backup endpoint and separate backup credentials are required.");
  const parsedEndpoint = new URL(endpoint);
  const localTestEndpoint = env.PROTAXFILER_ENV === "test" && ["localhost", "127.0.0.1", "[::1]"].includes(parsedEndpoint.hostname);
  if (parsedEndpoint.protocol !== "https:" && !(localTestEndpoint && parsedEndpoint.protocol === "http:")) {
    throw new RecoveryError("Remote backup transfers require an HTTPS endpoint with certificate verification.");
  }
  const caFile = setting("CA_FILE");
  const httpsAgent = caFile ? new https.Agent({ ca: fs.readFileSync(caFile), rejectUnauthorized: true }) : undefined;
  const s3 = client ?? new S3Client({
    endpoint: parsedEndpoint.toString().replace(/\/$/, ""),
    region: setting("REGION") || "us-east-1",
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: { accessKeyId, secretAccessKey },
    ...(httpsAgent ? { requestHandler: new NodeHttpHandler({ httpsAgent }) } : {}),
  });
  const root = normalizePrefix(prefix);
  const attempts = Math.max(1, Math.min(6, Number(setting("RETRIES")) || 3));
  const retryDelayMs = Math.max(0, Math.min(10_000, Number(setting("RETRY_DELAY_MS")) || 250));

  async function currentPrefixBytes(base) {
    let total = 0;
    let ContinuationToken;
    do {
      const page = await retry(() => s3.send(new ListObjectsV2Command({
        Bucket: bucket, Prefix: base, ContinuationToken,
      })), attempts, retryDelayMs);
      total += sumObjectBytes(page.Contents ?? []);
      if (!Number.isSafeInteger(total)) throw new RecoveryError("The remote backup provider returned an invalid total object size.");
      ContinuationToken = page.NextContinuationToken;
    } while (ContinuationToken);
    return total;
  }

  async function versionedPrefixBytes(base) {
    let total = 0;
    let KeyMarker;
    let VersionIdMarker;
    while (true) {
      const page = await retry(() => s3.send(new ListObjectVersionsCommand({
        Bucket: bucket, Prefix: base, KeyMarker, VersionIdMarker,
      })), attempts, retryDelayMs);
      total += sumObjectBytes(page.Versions ?? []);
      if (!Number.isSafeInteger(total)) throw new RecoveryError("The remote backup provider returned an invalid total object size.");
      if (!page.IsTruncated) return total;
      const nextKeyMarker = page.NextKeyMarker;
      const nextVersionIdMarker = page.NextVersionIdMarker;
      if ((nextKeyMarker === undefined && nextVersionIdMarker === undefined)
        || (nextKeyMarker === KeyMarker && nextVersionIdMarker === VersionIdMarker)) {
        throw new RecoveryError("The remote backup provider returned invalid version-list pagination.");
      }
      KeyMarker = nextKeyMarker;
      VersionIdMarker = nextVersionIdMarker;
    }
  }

  const prefixBytes = (base) => envPrefix === "BACKUP_B2"
    ? versionedPrefixBytes(base)
    : currentPrefixBytes(base);

  async function remoteDigest(key) {
    try {
      const response = await retry(() => s3.send(new GetObjectCommand({ Bucket: bucket, Key: key })), attempts, retryDelayMs);
      return await digestBody(response.Body);
    } catch (error) {
      if (notFound(error)) return null;
      throw error;
    }
  }

  async function readMarkerText(key) {
    try {
      const response = await retry(() => s3.send(new GetObjectCommand({ Bucket: bucket, Key: key })), attempts, retryDelayMs);
      return (await readSmallBody(response.Body)).toString("utf8");
    } catch (error) {
      if (notFound(error)) return null;
      throw error;
    }
  }

  async function verifyRemoteRecords(base, objectPrefix, records) {
    for (const record of records) {
      const digest = await remoteDigest(`${base}${objectPrefix}${record.path}`);
      if (!matchesRecord(digest, record)) {
        throw new RecoveryError(`Remote backup verification failed for ${record.path}.`);
      }
    }
  }

  async function getCapacity() {
    const accounting = envPrefix === "BACKUP_B2" ? "all-versions" : "current-objects";
    if (maxBytes === null) return { usedBytes: null, blocked: [], warnings: [], accounting };
    const usedBytes = await prefixBytes(root ? `${root}/` : "");
    const blocked = usedBytes >= maxBytes ? ["remote backup storage limit is reached"] : [];
    const warnings = !blocked.length && usedBytes >= maxBytes * warnPercent / 100
      ? ["remote backup storage is near its limit"] : [];
    return { usedBytes, blocked, warnings, accounting };
  }

  return {
    name: "private-s3",
    capacity: getCapacity,
    async store(backupDirectory, keyring) {
      const name = path.basename(path.resolve(backupDirectory));
      if (!/^backup-[A-Za-z0-9-]+$/.test(name)) throw new RecoveryError("The backup directory name is invalid.");
      const opened = await openBackup(backupDirectory, loadKeys({ keyring }, backupDirectory));
      await opened.verifyAll();
      const files = fs.readdirSync(backupDirectory, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())
        .map((item) => path.relative(backupDirectory, path.join(item.parentPath, item.name)).split(path.sep).join("/"))
        .sort();
      const records = [];
      for (const file of files) {
        if (file.startsWith("/") || file.split("/").some((part) => !part || part === "." || part === "..")) {
          throw new RecoveryError("The backup contains an invalid path.");
        }
        records.push({ path: file, ...await digestFile(path.join(backupDirectory, ...file.split("/"))) });
      }
      const base = `${[root, name].filter(Boolean).join("/")}/`;
      const markerKey = `${base}_complete.json`;
      const objectPrefix = `attempts/${createHash("sha256").update(JSON.stringify(records)).digest("hex")}`;
      const markerText = JSON.stringify({ format: 2, backup: name, objectPrefix, files: records });
      const existingText = await readMarkerText(markerKey);
      if (existingText !== null) {
        let existing;
        try {
          existing = validateBackupMarker(JSON.parse(existingText), name);
        } catch (error) {
          if (error instanceof SyntaxError) throw new RecoveryError("The remote backup completion marker is invalid.");
          throw error;
        }
        if (JSON.stringify(existing.records) !== JSON.stringify(records)) {
          throw new RecoveryError("The remote destination already contains a different backup with that name.");
        }
        await verifyRemoteRecords(base, existing.objectPrefix, existing.records);
        return `${bucket}/${name}`;
      }

      const dataPrefix = `${base}${objectPrefix}/`;
      const priorObjects = [];
      for (const record of records) priorObjects.push(await remoteDigest(`${dataPrefix}${record.path}`));
      const versioned = envPrefix === "BACKUP_B2";
      let incomingBytes = Buffer.byteLength(markerText);
      for (let index = 0; index < records.length; index += 1) {
        if (matchesRecord(priorObjects[index], records[index])) continue;
        incomingBytes += versioned
          ? records[index].bytes
          : Math.max(0, records[index].bytes - (priorObjects[index]?.bytes ?? 0));
      }
      const remoteCapacity = await getCapacity();
      if (maxBytes !== null) {
        if (remoteCapacity.usedBytes + incomingBytes > maxBytes) {
          throw new RecoveryError("Remote backup storage limit reached; no new backup was uploaded.");
        }
        if (remoteCapacity.usedBytes + incomingBytes >= maxBytes * warnPercent / 100) {
          console.warn("Remote backup storage is near its configured limit.", {
            usedBytes: remoteCapacity.usedBytes,
            incomingBytes,
            limitBytes: maxBytes,
          });
        }
      }
      for (let index = 0; index < records.length; index += 1) {
        const record = records[index];
        if (matchesRecord(priorObjects[index], record)) continue;
        const file = path.join(backupDirectory, ...record.path.split("/"));
        let failure;
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          try {
            await s3.send(new PutObjectCommand({
              Bucket: bucket, Key: `${dataPrefix}${record.path}`,
              Body: fs.createReadStream(file), ContentLength: record.bytes,
            }));
            failure = null;
            break;
          } catch (error) {
            failure = error;
            if (matchesRecord(await remoteDigest(`${dataPrefix}${record.path}`), record)) {
              failure = null;
              break;
            }
            if (attempt + 1 < attempts) await delay(retryDelayMs * 2 ** attempt);
          }
        }
        if (failure) throw failure;
      }
      await verifyRemoteRecords(base, `${objectPrefix}/`, records);
      let markerWritten = false;
      let markerFailure;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          await s3.send(new PutObjectCommand({
            Bucket: bucket, Key: markerKey, Body: Buffer.from(markerText), ContentType: "application/json",
          }));
          markerWritten = true;
          break;
        } catch (error) {
          markerFailure = error;
          const currentMarker = await readMarkerText(markerKey);
          if (currentMarker === markerText) {
            markerWritten = true;
            break;
          }
          if (currentMarker !== null) {
            throw new RecoveryError("The remote destination already contains a different backup with that name.");
          }
          if (attempt + 1 < attempts) await delay(retryDelayMs * 2 ** attempt);
        }
      }
      if (!markerWritten) throw markerFailure ?? new RecoveryError("The remote backup completion marker could not be written.");
      if (await readMarkerText(markerKey) !== markerText) {
        throw new RecoveryError("The remote backup completion marker could not be verified.");
      }
      return `${bucket}/${name}`;
    },
    async restore(name, destination) {
      if (!/^backup-[A-Za-z0-9-]+$/.test(name)) throw new RecoveryError("The remote backup name is invalid.");
      const base = `${[root, name].filter(Boolean).join("/")}/`;
      let marker;
      try {
        const response = await retry(() => s3.send(new GetObjectCommand({ Bucket: bucket, Key: `${base}_complete.json` })), attempts, retryDelayMs);
        marker = JSON.parse((await readSmallBody(response.Body)).toString("utf8"));
      } catch (error) {
        if (notFound(error)) throw new RecoveryError("The remote backup is incomplete or does not exist.");
        if (error instanceof SyntaxError) throw new RecoveryError("The remote backup completion marker is invalid.");
        throw error;
      }
      const validated = validateBackupMarker(marker, name);
      const target = path.resolve(destination);
      if (fs.existsSync(target)) throw new RecoveryError("The restore destination already exists.");
      const partial = `${target}.partial`;
      fs.rmSync(partial, { recursive: true, force: true });
      fs.mkdirSync(partial, { recursive: true, mode: 0o700 });
      try {
        for (const record of validated.records) {
          const file = path.join(partial, ...record.path.split("/"));
          fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
          const response = await retry(() => s3.send(new GetObjectCommand({
            Bucket: bucket, Key: `${base}${validated.objectPrefix}${record.path}`,
          })), attempts, retryDelayMs);
          if (!response.Body) throw new RecoveryError(`Remote backup verification failed for ${record.path}.`);
          const hash = createHash("sha256");
          let bytes = 0;
          const transform = new Transform({
            transform(chunk, _encoding, callback) {
              hash.update(chunk);
              bytes += chunk.length;
              callback(null, chunk);
            },
          });
          await pipeline(response.Body, transform, fs.createWriteStream(file, { mode: 0o600 }));
          if (bytes !== record.bytes || hash.digest("hex") !== record.sha256) {
            throw new RecoveryError(`Remote backup verification failed for ${record.path}.`);
          }
        }
        fs.renameSync(partial, target);
        return target;
      } catch (error) {
        fs.rmSync(partial, { recursive: true, force: true });
        throw error;
      }
    },
  };
}
