// Creates local private buckets; R2 buckets must be provisioned and checked by the owner.
// Safe to run repeatedly. Usage: node --env-file=.env.local scripts/init-storage.mjs
import { CreateBucketCommand, GetBucketPolicyCommand, HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { localHosts } from "../lib/deployment.mjs";
import { storageConfig } from "../lib/object-store.mjs";

const env = process.env;
const endpoint = env.S3_ENDPOINT;
if (env.S3_PROVIDER === "cloudflare-r2") {
  if (!env.S3_SETUP_ACCESS_KEY_ID || !env.S3_SETUP_SECRET_ACCESS_KEY) {
    throw new Error("Read-only S3_SETUP_ACCESS_KEY_ID and S3_SETUP_SECRET_ACCESS_KEY credentials are required for the R2 bucket check.");
  }
  const config = storageConfig({
    ...env,
    DOCUMENT_STORAGE: "s3",
    S3_ACCESS_KEY_ID: env.S3_SETUP_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: env.S3_SETUP_SECRET_ACCESS_KEY,
  });
  if (config.kind !== "s3") throw new Error("Cloudflare R2 object storage is not configured.");
  const restoreBuckets = [env.S3_RESTORE_QUARANTINE_BUCKET, env.S3_RESTORE_DOCUMENT_BUCKET];
  const configuredBuckets = [
    ...Object.values(config.buckets), ...restoreBuckets, env.BACKUP_S3_BUCKET,
    ...(env.BACKUP_B2_BUCKET ? [env.BACKUP_B2_BUCKET] : []),
  ];
  if (configuredBuckets.some((bucket) => !bucket)) {
    throw new Error("Document, restore and remote backup bucket names must all be configured.");
  }
  if (configuredBuckets.some((bucket) => !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket))
    || new Set(configuredBuckets).size !== configuredBuckets.length) {
    throw new Error("Document, restore and remote backup buckets must be valid and distinct.");
  }
  const client = new S3Client({
    endpoint: config.endpoint, region: config.region, forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
  });
  for (const bucket of Object.values(config.buckets)) {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    console.log(`${bucket}: reachable; provisioned by owner. Verify public access remains disabled in Cloudflare.`);
  }
  console.log("Restore and backup bucket names are distinct; verify their access with isolated restore and backup checks.");
  process.exit(0);
}
if (!endpoint || !env.S3_ADMIN_ACCESS_KEY_ID || !env.S3_ADMIN_SECRET_ACCESS_KEY) {
  throw new Error("Run node scripts/configure-storage-local.mjs first.");
}
if (!localHosts().includes(new URL(endpoint).hostname)) throw new Error("This command only initialises storage on this machine.");

const admin = new S3Client({
  endpoint, region: env.S3_REGION ?? "us-east-1", forcePathStyle: true,
  credentials: { accessKeyId: env.S3_ADMIN_ACCESS_KEY_ID, secretAccessKey: env.S3_ADMIN_SECRET_ACCESS_KEY },
  requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
});
// Staging has no test buckets; every other installation here names all six.
const required = [env.S3_QUARANTINE_BUCKET, env.S3_DOCUMENT_BUCKET, env.S3_RESTORE_QUARANTINE_BUCKET, env.S3_RESTORE_DOCUMENT_BUCKET];
if (required.some((name) => !name)) throw new Error("A bucket name is missing from the environment.");
for (const bucket of [...required, env.S3_TEST_QUARANTINE_BUCKET, env.S3_TEST_DOCUMENT_BUCKET, env.S3_BACKUP_TEST_BUCKET].filter(Boolean)) {
  let outcome = "created";
  try {
    await admin.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (!["BucketAlreadyOwnedByYou", "BucketAlreadyExists"].includes(error.name)) throw error;
    outcome = "already present";
  }
  try {
    await admin.send(new GetBucketPolicyCommand({ Bucket: bucket }));
    throw new Error(`Bucket ${bucket} has a bucket policy. Remove it: access is granted only through identities.`);
  } catch (error) {
    if (error.name !== "NoSuchBucketPolicy") throw error;
  }
  const anonymous = await fetch(`${endpoint}/${bucket}?list-type=2`);
  if (anonymous.status !== 403) throw new Error(`Bucket ${bucket} answered an anonymous request with ${anonymous.status}.`);
  console.log(`${bucket}: ${outcome}; anonymous access refused.`);
}
