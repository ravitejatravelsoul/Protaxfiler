import assert from "node:assert/strict";
import { test } from "node:test";
import { s3Destination } from "../scripts/operations/destination.mjs";

const env = {
  PROTAXFILER_ENV: "test",
  BACKUP_S3_ENDPOINT: "http://127.0.0.1:9000",
  BACKUP_S3_ACCESS_KEY_ID: "synthetic-backup-key",
  BACKUP_S3_SECRET_ACCESS_KEY: "synthetic-backup-secret",
};

test("remote backup inventory reports near-limit and full conditions", async () => {
  const client = { async send() { return { Contents: [{ Key: "backup-a/part", Size: 80 }], IsTruncated: false }; } };
  const near = s3Destination({ bucket: "synthetic-backups", prefix: "staging", env, client, maxBytes: 100, warnPercent: 75 });
  assert.deepEqual(await near.capacity(), { usedBytes: 80, blocked: [], warnings: ["remote backup storage is near its limit"] });
  const full = s3Destination({ bucket: "synthetic-backups", prefix: "staging", env, client, maxBytes: 80, warnPercent: 75 });
  assert.deepEqual(await full.capacity(), { usedBytes: 80, blocked: ["remote backup storage limit is reached"], warnings: [] });
  assert.throws(() => s3Destination({ bucket: "synthetic-backups", env, client, maxBytes: 0 }), /storage limit is invalid/);
});
