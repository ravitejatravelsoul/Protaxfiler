// Direct inspection of the object-storage service with the administrator credential,
// independent of the application's own adapter.
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const bucket = (area) => area === "quarantine" ? process.env.S3_TEST_QUARANTINE_BUCKET : process.env.S3_TEST_DOCUMENT_BUCKET;
const administrator = () => new S3Client({
  endpoint: process.env.S3_ENDPOINT, region: process.env.S3_REGION || "us-east-1", forcePathStyle: true,
  credentials: { accessKeyId: process.env.S3_ADMIN_ACCESS_KEY_ID, secretAccessKey: process.env.S3_ADMIN_SECRET_ACCESS_KEY },
  requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
});

/** Sorted keys that belong to one database installation. */
export async function storedObjects(installation, area = "documents") {
  const client = administrator();
  const keys = [];
  let token;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket(area), ContinuationToken: token }));
    for (const item of page.Contents ?? []) {
      const head = await client.send(new HeadObjectCommand({ Bucket: bucket(area), Key: item.Key }));
      if (head.Metadata?.installation === installation) keys.push(item.Key);
    }
    token = page.NextContinuationToken;
  } while (token);
  return keys.sort();
}

export async function readObject(key, area = "documents") {
  const response = await administrator().send(new GetObjectCommand({ Bucket: bucket(area), Key: key }));
  return Buffer.from(await response.Body.transformToByteArray());
}

/** Overwrites an object in place, keeping its installation tag, to simulate modification. */
export async function overwriteObject(key, bytes, installation, area = "documents") {
  await administrator().send(new PutObjectCommand({ Bucket: bucket(area), Key: key, Body: bytes, Metadata: { installation }, ServerSideEncryption: "AES256" }));
}

export async function deleteObject(key, area = "documents") {
  await administrator().send(new DeleteObjectCommand({ Bucket: bucket(area), Key: key }));
}

export const objectUrl = (key, area = "documents") => `${process.env.S3_ENDPOINT}/${bucket(area)}/${key}`;
