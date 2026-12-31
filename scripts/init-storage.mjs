// Creates the private buckets with the storage administrator and proves they are not public.
// Safe to run repeatedly. Usage: node --env-file=.env.local scripts/init-storage.mjs
import { CreateBucketCommand, GetBucketPolicyCommand, S3Client } from "@aws-sdk/client-s3";
import { localHosts } from "../lib/deployment.mjs";

const env = process.env;
const endpoint = env.S3_ENDPOINT;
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
