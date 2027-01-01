// Private document storage used by the application and the maintenance scripts.
// Two adapters share one interface; the choice is explicit and there is no fallback.
import fs from "node:fs";
import path from "node:path";
import {
  DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand,
  ListObjectsV2Command, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import { localHosts } from "./deployment.mjs";

/** Two access boundaries: unscanned uploads and files cleared for authorised download. */
export const areas = ["quarantine", "documents"];
const keyPattern = /^[0-9a-f-]{36}\.blob$/i;
const encryptionModes = ["AES256", "aws:kms", "managed", "none"];

export class StorageConfigurationError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "StorageConfigurationError";
  }
}

export class StorageUnavailableError extends Error {
  /** @param {unknown} [cause] */
  constructor(cause) {
    super("Private document storage is unavailable.", { cause });
    this.name = "StorageUnavailableError";
  }
}

/**
 * @typedef {{ kind: "filesystem" }} FilesystemConfig
 * @typedef {{ kind: "s3", provider: string, endpoint: string, region: string, accessKeyId: string, secretAccessKey: string,
 *   buckets: { quarantine: string, documents: string }, encryption: string, forcePathStyle: boolean }} S3Config
 */

/** @param {Record<string, string | undefined>} env @returns {FilesystemConfig | S3Config} */
export function storageConfig(env) {
  const kind = env.DOCUMENT_STORAGE || "filesystem";
  if (kind === "filesystem") return { kind: "filesystem" };
  if (kind !== "s3") throw new StorageConfigurationError("DOCUMENT_STORAGE must be filesystem or s3.");
  const names = ["S3_ENDPOINT", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_QUARANTINE_BUCKET", "S3_DOCUMENT_BUCKET"];
  const missing = names.filter((name) => !env[name]);
  if (missing.length) throw new StorageConfigurationError(`Object storage is selected but ${missing.join(", ")} is not set.`);
  let endpoint;
  try {
    endpoint = new URL(String(env.S3_ENDPOINT));
  } catch {
    throw new StorageConfigurationError("S3_ENDPOINT is not a URL.");
  }
  const local = localHosts(env).includes(endpoint.hostname);
  const provider = env.S3_PROVIDER || "s3";
  if (!["s3", "cloudflare-r2"].includes(provider)) {
    throw new StorageConfigurationError("S3_PROVIDER must be s3 or cloudflare-r2.");
  }
  if (!local && endpoint.protocol !== "https:") throw new StorageConfigurationError("A remote S3_ENDPOINT must use https.");
  const encryption = env.S3_SERVER_SIDE_ENCRYPTION || "AES256";
  const region = env.S3_REGION || (provider === "cloudflare-r2" ? "auto" : "us-east-1");
  if (provider === "cloudflare-r2") {
    if (!/^[a-z0-9]+\.r2\.cloudflarestorage\.com$/i.test(endpoint.hostname)) {
      throw new StorageConfigurationError("Cloudflare R2 requires its account-scoped r2.cloudflarestorage.com endpoint.");
    }
    if (region !== "auto") throw new StorageConfigurationError("Cloudflare R2 requires S3_REGION=auto.");
    if (encryption !== "managed") {
      throw new StorageConfigurationError("Cloudflare R2 uses provider-managed at-rest encryption; set S3_SERVER_SIDE_ENCRYPTION=managed.");
    }
  } else if (!encryptionModes.includes(encryption) || (!local && ["none", "managed"].includes(encryption))) {
    throw new StorageConfigurationError("S3_SERVER_SIDE_ENCRYPTION must be AES256 or aws:kms for this S3 provider.");
  }
  if (env.S3_QUARANTINE_BUCKET === env.S3_DOCUMENT_BUCKET) throw new StorageConfigurationError("Quarantine and documents need separate buckets.");
  return {
    kind: "s3", provider, endpoint: endpoint.origin, region,
    accessKeyId: String(env.S3_ACCESS_KEY_ID), secretAccessKey: String(env.S3_SECRET_ACCESS_KEY),
    buckets: { quarantine: String(env.S3_QUARANTINE_BUCKET), documents: String(env.S3_DOCUMENT_BUCKET) },
    encryption, forcePathStyle: env.S3_FORCE_PATH_STYLE !== "false",
  };
}

/** Settings that point at the separate test buckets with the test identity. @param {Record<string, string | undefined>} env */
export function testStorageEnvironment(env) {
  return {
    DOCUMENT_STORAGE: "s3",
    S3_ACCESS_KEY_ID: env.S3_TEST_ACCESS_KEY_ID ?? "",
    S3_SECRET_ACCESS_KEY: env.S3_TEST_SECRET_ACCESS_KEY ?? "",
    S3_QUARANTINE_BUCKET: env.S3_TEST_QUARANTINE_BUCKET ?? "",
    S3_DOCUMENT_BUCKET: env.S3_TEST_DOCUMENT_BUCKET ?? "",
  };
}

/** @param {string} area @param {string} key */
function check(area, key) {
  if (!areas.includes(area) || !keyPattern.test(key)) throw new Error("Stored document key is invalid.");
}

/** @param {string} root Private directory outside the project. */
function filesystemStore(root) {
  const projectRelative = path.relative(path.resolve(/*turbopackIgnore: true*/ process.cwd()), root);
  if (projectRelative === "" || (!projectRelative.startsWith("..") && !path.isAbsolute(projectRelative))) {
    throw new StorageConfigurationError("Private document storage must be outside the application project directory.");
  }
  /** @param {string} area */
  const directory = (area) => {
    const folder = path.join(root, area === "documents" ? "objects" : area);
    for (const item of [root, folder]) {
      fs.mkdirSync(item, { recursive: true, mode: 0o700 });
      if (fs.lstatSync(item).isSymbolicLink()) throw new Error("Private document storage cannot use symbolic links.");
    }
    return folder;
  };
  /** @param {string} area @param {string} key */
  const file = (area, key) => {
    check(area, key);
    return path.join(directory(area), key);
  };
  return {
    kind: /** @type {"filesystem" | "s3"} */ ("filesystem"),
    /** Creates the object, or accepts one already there with the same bytes.
     * @param {string} area @param {string} key @param {Buffer} bytes */
    async put(area, key, bytes) {
      try {
        fs.writeFileSync(file(area, key), bytes, { flag: "wx", mode: 0o600 });
        return { created: true };
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw new StorageUnavailableError(error);
        if (!fs.readFileSync(file(area, key)).equals(bytes)) throw new Error("A different object already exists under this key.");
        return { created: false };
      }
    },
    /** @param {string} area @param {string} key @returns {Promise<Buffer | null>} */
    async get(area, key) {
      try {
        return fs.readFileSync(file(area, key));
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
        throw new StorageUnavailableError(error);
      }
    },
    /** @param {string} area @param {string} key */
    async delete(area, key) {
      fs.rmSync(file(area, key), { force: true });
    },
    /** @param {string} area */
    async list(area) {
      const folder = directory(area);
      return fs.readdirSync(folder).map((key) => {
        const stat = fs.statSync(path.join(folder, key));
        return { key, size: stat.size, modified: stat.mtime };
      });
    },
    async inventory() {
      const result = Object.fromEntries(areas.map((area) => [area, { objects: 0, bytes: 0 }]));
      for (const area of areas) {
        for (const object of await this.list(area)) {
          result[area].objects += 1;
          result[area].bytes += object.size;
        }
      }
      return result;
    },
    /** Files carry no metadata; a data directory belongs to one database.
     * @returns {Promise<Record<string, string> | null>} */
    async metadata() {
      return null;
    },
    async check() {
      for (const area of areas) directory(area);
    },
  };
}

/** @param {S3Config} config @param {import("@aws-sdk/client-s3").S3Client} [injectedClient] */
function s3Store(config, injectedClient) {
  const client = injectedClient ?? new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // Bounded: three attempts, short connection timeout, and an overall deadline per call.
    maxAttempts: 3,
    requestHandler: { connectionTimeout: 3_000, requestTimeout: 15_000 },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  const options = () => ({ abortSignal: AbortSignal.timeout(30_000) });
  /** @param {any} error */
  const status = (error) => error?.$metadata?.httpStatusCode;
  /** @param {string} area @param {string} key */
  const address = (area, key) => {
    check(area, key);
    return { Bucket: config.buckets[/** @type {"quarantine" | "documents"} */ (area)], Key: key };
  };
  /** @param {string} area @param {string} key @returns {Promise<Buffer | null>} */
  const get = async (area, key) => {
    const target = address(area, key);
    try {
      const result = await client.send(new GetObjectCommand(target), options());
      return Buffer.from(await /** @type {any} */ (result.Body).transformToByteArray());
    } catch (error) {
      if (status(error) === 404 && /** @type {Error} */ (error).name === "NoSuchKey") return null;
      throw new StorageUnavailableError(error);
    }
  };
  return {
    kind: /** @type {"filesystem" | "s3"} */ ("s3"),
    get,
    /** Conditional create, so one upload can never overwrite another.
     * @param {string} area @param {string} key @param {Buffer} bytes @param {Record<string, string>} [metadata] */
    async put(area, key, bytes, metadata) {
      const target = address(area, key);
      try {
        await client.send(new PutObjectCommand({
          ...target, Body: bytes, ContentLength: bytes.length, Metadata: metadata, IfNoneMatch: "*",
          ContentType: "application/octet-stream",
          ...(["none", "managed"].includes(config.encryption) ? {} : { ServerSideEncryption: /** @type {"AES256" | "aws:kms"} */ (config.encryption) }),
        }), options());
        return { created: true };
      } catch (error) {
        if (status(error) !== 412) throw new StorageUnavailableError(error);
        // Already there: a retry of our own request, or a killed earlier run.
        if (!(await get(area, key))?.equals(bytes)) throw new Error("A different object already exists under this key.");
        return { created: false };
      }
    },
    /** @param {string} area @param {string} key */
    async delete(area, key) {
      try {
        await client.send(new DeleteObjectCommand(address(area, key)), options());
      } catch (error) {
        throw new StorageUnavailableError(error);
      }
    },
    /** @param {string} area */
    async list(area) {
      /** @type {Array<{ key: string, size: number, modified: Date }>} */
      const objects = [];
      let token;
      try {
        do {
          /** @type {import("@aws-sdk/client-s3").ListObjectsV2CommandOutput} */
          const page = await client.send(new ListObjectsV2Command({
            Bucket: config.buckets[/** @type {"quarantine" | "documents"} */ (area)], ContinuationToken: token,
          }), options());
          for (const item of page.Contents ?? []) objects.push({ key: String(item.Key), size: Number(item.Size), modified: new Date(item.LastModified ?? 0) });
          token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);
      } catch (error) {
        throw new StorageUnavailableError(error);
      }
      return objects;
    },
    async inventory() {
      const result = Object.fromEntries(areas.map((area) => [area, { objects: 0, bytes: 0 }]));
      try {
        for (const area of areas) {
          let token;
          do {
            const page = await client.send(new ListObjectsV2Command({
              Bucket: config.buckets[/** @type {"quarantine" | "documents"} */ (area)], ContinuationToken: token,
            }), options());
            for (const object of page.Contents ?? []) {
              result[area].objects += 1;
              result[area].bytes += Number(object.Size ?? 0);
            }
            token = page.IsTruncated ? page.NextContinuationToken : undefined;
          } while (token);
        }
      } catch (error) {
        throw new StorageUnavailableError(error);
      }
      return result;
    },
    /** @param {string} area @param {string} key @returns {Promise<Record<string, string> | null>} */
    async metadata(area, key) {
      try {
        return (await client.send(new HeadObjectCommand(address(area, key)), options())).Metadata ?? {};
      } catch (error) {
        if (status(error) === 404) return null;
        throw new StorageUnavailableError(error);
      }
    },
    async check() {
      try {
        for (const bucket of Object.values(config.buckets)) await client.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: AbortSignal.timeout(5_000) });
      } catch (error) {
        throw new StorageUnavailableError(error);
      }
    },
  };
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} filesystemRoot Used only by the filesystem adapter.
 * @param {{ s3Client?: import("@aws-sdk/client-s3").S3Client }} [options] Test-only S3 client injection.
 */
export function createDocumentStore(env, filesystemRoot, options = {}) {
  const config = storageConfig(env);
  return config.kind === "s3" ? s3Store(config, options.s3Client) : filesystemStore(path.resolve(filesystemRoot));
}
