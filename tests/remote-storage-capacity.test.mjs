import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { ListObjectVersionsCommand } from "@aws-sdk/client-s3";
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
  assert.deepEqual(await near.capacity(), {
    usedBytes: 80, blocked: [], warnings: ["remote backup storage is near its limit"], accounting: "current-objects",
  });
  const full = s3Destination({ bucket: "synthetic-backups", prefix: "staging", env, client, maxBytes: 80, warnPercent: 75 });
  assert.deepEqual(await full.capacity(), {
    usedBytes: 80, blocked: ["remote backup storage limit is reached"], warnings: [], accounting: "current-objects",
  });
  assert.throws(() => s3Destination({ bucket: "synthetic-backups", env, client, maxBytes: 0 }), /storage limit is invalid/);
});

test("Backblaze capacity includes retained versions across paginated listings", async () => {
  const requests = [];
  const client = {
    async send(command) {
      assert.ok(command instanceof ListObjectVersionsCommand);
      requests.push(command.input);
      if (requests.length === 1) {
        return {
          Versions: [{ Size: 80 }, { Size: 40 }],
          IsTruncated: true,
          NextKeyMarker: "backup-b",
          NextVersionIdMarker: "version-2",
        };
      }
      return { Versions: [{ Size: 30 }], IsTruncated: false };
    },
  };
  const b2 = s3Destination({
    bucket: "synthetic-b2-backups",
    prefix: "protaxfiler/staging",
    env: {
      PROTAXFILER_ENV: "test",
      BACKUP_B2_ENDPOINT: "http://127.0.0.1:9000",
      BACKUP_B2_ACCESS_KEY_ID: "synthetic-b2-key",
      BACKUP_B2_SECRET_ACCESS_KEY: "synthetic-b2-secret",
    },
    envPrefix: "BACKUP_B2",
    client,
    maxBytes: 100,
    warnPercent: 75,
  });
  assert.deepEqual(await b2.capacity(), {
    usedBytes: 150,
    blocked: ["remote backup storage limit is reached"],
    warnings: [],
    accounting: "all-versions",
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].Prefix, "protaxfiler/staging/");
  assert.equal(requests[1].KeyMarker, "backup-b");
  assert.equal(requests[1].VersionIdMarker, "version-2");
});

test("Backblaze capacity fails closed on invalid version sizes", async () => {
  const b2 = s3Destination({
    bucket: "synthetic-b2-backups",
    env: {
      PROTAXFILER_ENV: "test",
      BACKUP_B2_ENDPOINT: "http://127.0.0.1:9000",
      BACKUP_B2_ACCESS_KEY_ID: "synthetic-b2-key",
      BACKUP_B2_SECRET_ACCESS_KEY: "synthetic-b2-secret",
    },
    envPrefix: "BACKUP_B2",
    client: { async send() { return { Versions: [{ Size: "not-a-size" }], IsTruncated: false }; } },
    maxBytes: 100,
  });
  await assert.rejects(b2.capacity(), /invalid object size/);
});

test("independent S3-compatible destinations use their own endpoint and credentials", async () => {
  const listen = async () => {
    const requests = [];
    const server = createServer((request, response) => {
      requests.push({ authorization: request.headers.authorization ?? "", url: request.url ?? "" });
      response.writeHead(200, { "Content-Type": "application/xml" });
      response.end(request.url?.includes("versions")
        ? '<?xml version="1.0"?><ListVersionsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>false</IsTruncated></ListVersionsResult>'
        : '<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>backups</Name><Prefix></Prefix><KeyCount>0</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated></ListBucketResult>');
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    return {
      endpoint: `http://127.0.0.1:${address.port}`,
      requests,
      close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    };
  };
  const r2 = await listen();
  const b2 = await listen();
  try {
    const r2Env = {
      PROTAXFILER_ENV: "test",
      BACKUP_S3_ENDPOINT: r2.endpoint,
      BACKUP_S3_ACCESS_KEY_ID: "synthetic-r2-key",
      BACKUP_S3_SECRET_ACCESS_KEY: "synthetic-r2-secret",
    };
    const b2Env = {
      PROTAXFILER_ENV: "test",
      BACKUP_B2_ENDPOINT: b2.endpoint,
      BACKUP_B2_REGION: "us-east-004",
      BACKUP_B2_ACCESS_KEY_ID: "synthetic-b2-key",
      BACKUP_B2_SECRET_ACCESS_KEY: "synthetic-b2-secret",
    };
    const r2Destination = s3Destination({ bucket: "r2-backups", env: r2Env, maxBytes: 100 });
    const b2Destination = s3Destination({ bucket: "b2-backups", env: b2Env, envPrefix: "BACKUP_B2", maxBytes: 100 });
    await Promise.all([r2Destination.capacity(), b2Destination.capacity()]);
    assert.equal(r2.requests.length, 1);
    assert.equal(b2.requests.length, 1);
    assert.match(r2.requests[0].authorization, /Credential=synthetic-r2-key\//);
    assert.match(b2.requests[0].authorization, /Credential=synthetic-b2-key\//);
    assert.doesNotMatch(r2.requests[0].url, /versions/);
    assert.match(b2.requests[0].url, /versions/);
  } finally {
    await Promise.all([r2.close(), b2.close()]);
  }
});
