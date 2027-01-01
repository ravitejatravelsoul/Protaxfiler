import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createDocumentStore, storageConfig } from "../lib/object-store.mjs";

const env = {
  DOCUMENT_STORAGE: "s3",
  S3_PROVIDER: "cloudflare-r2",
  S3_ENDPOINT: "https://account123.r2.cloudflarestorage.com",
  S3_REGION: "auto",
  S3_SERVER_SIDE_ENCRYPTION: "managed",
  S3_ACCESS_KEY_ID: "synthetic-key",
  S3_SECRET_ACCESS_KEY: "synthetic-secret",
  S3_QUARANTINE_BUCKET: "ptf-quarantine",
  S3_DOCUMENT_BUCKET: "ptf-documents",
};

test("R2 requires its HTTPS account endpoint, auto region, and provider-managed encryption", () => {
  assert.deepEqual(
    [storageConfig(env).provider, storageConfig(env).region, storageConfig(env).encryption],
    ["cloudflare-r2", "auto", "managed"],
  );
  assert.throws(() => storageConfig({ ...env, S3_REGION: "us-east-1" }), /S3_REGION=auto/);
  assert.throws(() => storageConfig({ ...env, S3_SERVER_SIDE_ENCRYPTION: "AES256" }), /provider-managed/);
  assert.throws(() => storageConfig({ ...env, S3_ENDPOINT: "https://storage.example.test" }), /account-scoped/);
  assert.throws(() => storageConfig({ ...env, S3_ENDPOINT: "http://account123.r2.cloudflarestorage.com" }), /https/);
});

test("R2 object creation keeps atomic immutability without unsupported SSE headers", async () => {
  const commands = [];
  const s3Client = { async send(command) { commands.push(command); return {}; } };
  const store = createDocumentStore(env, "", { s3Client });
  const key = `${randomUUID()}.blob`;
  assert.deepEqual(await store.put("documents", key, Buffer.from("synthetic document")), { created: true });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].input.IfNoneMatch, "*");
  assert.equal(commands[0].input.ServerSideEncryption, undefined);
  assert.equal(commands[0].input.Bucket, env.S3_DOCUMENT_BUCKET);
});

test("storage inventory reports only per-area object counts and sizes", async () => {
  const requests = [];
  const s3Client = {
    async send(command) {
      requests.push(command.input);
      if (command.input.Bucket === env.S3_QUARANTINE_BUCKET) return { Contents: [], IsTruncated: false };
      if (command.input.ContinuationToken) {
        return { Contents: [{ Key: "sensitive-name.blob", Size: 3 }], IsTruncated: false };
      }
      return {
        Contents: [{ Key: "sensitive-name.blob", Size: 5 }, { Key: "another-sensitive-name.blob", Size: 7 }],
        IsTruncated: true,
        NextContinuationToken: "next-page",
      };
    },
  };
  const store = createDocumentStore(env, "", { s3Client });
  assert.deepEqual(await store.inventory(), {
    quarantine: { objects: 0, bytes: 0 },
    documents: { objects: 3, bytes: 15 },
  });
  assert.equal(requests.length, 3);
  assert.equal(JSON.stringify(await store.inventory()).includes("sensitive-name"), false);
});
