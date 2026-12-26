// Object storage against the running S3-compatible service and ClamAV daemon, using only
// the test buckets. Tests named "fixture" use a stand-in scanner reply, not antivirus.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { deflateSync } from "node:zlib";
import {
  CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand,
  ListObjectsV2Command, PutBucketPolicyCommand, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import { scanAndPromote, sha256 } from "../lib/document-lifecycle.mjs";
import { createDocumentStore, storageConfig, StorageUnavailableError, testStorageEnvironment } from "../lib/object-store.mjs";
import { createImportTarget } from "./support/import-target.mjs";
import { buildLegacyDataset, datasetFingerprint } from "./support/legacy-fixture.mjs";

const env = process.env;
const daemon = env.CLAMD_TEST_ADDRESS;
const testEnv = { ...env, ...testStorageEnvironment(env) };
const buckets = { quarantine: testEnv.S3_QUARANTINE_BUCKET, documents: testEnv.S3_DOCUMENT_BUCKET };
const client = (accessKeyId, secretAccessKey) => new S3Client({
  endpoint: env.S3_ENDPOINT, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId, secretAccessKey },
  requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED", maxAttempts: 1,
});
const administrator = () => client(env.S3_ADMIN_ACCESS_KEY_ID, env.S3_ADMIN_SECRET_ACCESS_KEY);
const pdf = (label) => Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Synthetic (${label}) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`);
// The industry antivirus test string, assembled at run time so no file on disk contains it.
const eicar = () => Buffer.from(["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD-ANTIVIRUS-TEST-FILE", "!$H+H*"].join(""));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-storage-test-"));
const store = createDocumentStore(testEnv, scratch);
const key = () => `${randomUUID()}.blob`;
const present = async (area, name) => (await store.get(area, name)) !== null;
const refused = async (who, command) => assert.rejects(who.send(command), (error) => error.$metadata?.httpStatusCode === 403);
/** A stand-in clamd that answers every scan with a fixed reply. */
async function fakeDaemon(reply) {
  const server = net.createServer((socket) => socket.on("data", (chunk) => {
    if (reply !== null && chunk.subarray(-4).equals(Buffer.alloc(4))) socket.end(reply);
  }).on("error", () => {}));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { address: `127.0.0.1:${server.address().port}`, close: () => server.close() };
}
async function withScanner(address, work) {
  const previous = env.PROTAXFILER_CLAMD_ADDRESS;
  env.PROTAXFILER_CLAMD_ADDRESS = address;
  try { return await work(); } finally {
    if (previous === undefined) delete env.PROTAXFILER_CLAMD_ADDRESS;
    else env.PROTAXFILER_CLAMD_ADDRESS = previous;
  }
}

before(async () => {
  assert.ok(env.S3_ENDPOINT && daemon, "Run npm run storage:configure, storage:up and storage:init first.");
  await store.check();
});
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("configuration", () => {
  test("incomplete or unsafe settings are refused", () => {
    const base = { ...testEnv };
    assert.equal(storageConfig({}).kind, "filesystem");
    assert.throws(() => storageConfig({ DOCUMENT_STORAGE: "cloud" }), /must be filesystem or s3/);
    assert.throws(() => storageConfig({ DOCUMENT_STORAGE: "s3" }), /is not set/);
    assert.throws(() => storageConfig({ ...base, S3_ENDPOINT: "http://storage.example.com" }), /https/);
    assert.throws(() => storageConfig({ ...base, S3_ENDPOINT: "https://storage.example.com", S3_SERVER_SIDE_ENCRYPTION: "none" }), /AES256/);
    assert.throws(() => storageConfig({ ...base, S3_DOCUMENT_BUCKET: base.S3_QUARANTINE_BUCKET }), /separate buckets/);
  });

  test("unreachable object storage fails closed with no filesystem fallback", async () => {
    const root = path.join(scratch, "fallback");
    const down = createDocumentStore({ ...testEnv, S3_ENDPOINT: "http://127.0.0.1:1" }, root);
    await assert.rejects(down.check(), StorageUnavailableError);
    await assert.rejects(down.get("documents", key()), StorageUnavailableError);
    await assert.rejects(withScanner(daemon, () => scanAndPromote(down, key(), pdf("down"))), StorageUnavailableError);
    assert.equal(fs.existsSync(root), false);
  });
});

describe("real ClamAV daemon", () => {
  test("a clean file is promoted and leaves quarantine", async () => {
    const name = key();
    const result = await withScanner(daemon, () => scanAndPromote(store, name, pdf("clean")));
    assert.deepEqual([result.verdict, result.engine, result.sha256], ["clean", "ClamAV", sha256(pdf("clean"))]);
    assert.equal(await present("documents", name), true);
    assert.equal(await present("quarantine", name), false);
    await store.delete("documents", name);
  });

  test("the test string inside a PDF, plain or compressed, is detected", async () => {
    const wrap = (stream, filter) => Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${stream.length}${filter} >>\nstream\n`), stream, Buffer.from("\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n")]);
    for (const bytes of [wrap(eicar(), ""), wrap(deflateSync(eicar()), " /Filter /FlateDecode")]) {
      const name = key();
      assert.equal((await withScanner(daemon, () => scanAndPromote(store, name, bytes))).verdict, "infected");
      assert.equal(await present("documents", name), false);
    }
  });

  test("the EICAR test file is detected and nothing is kept", async () => {
    const name = key();
    assert.equal((await withScanner(daemon, () => scanAndPromote(store, name, eicar()))).verdict, "infected");
    assert.equal(await present("documents", name), false);
    assert.equal(await present("quarantine", name), false);
  });
});

describe("scanner failure (fixtures)", () => {
  for (const [label, reply] of [["an ambiguous reply", "stream: maybe\0"], ["a size-limit error", "INSTREAM size limit exceeded. ERROR\0"], ["no reply before the timeout", null]]) {
    test(`fixture: ${label} stores nothing`, async () => {
      const fake = await fakeDaemon(reply);
      env.PROTAXFILER_CLAMD_TIMEOUT_MS = "1000";
      const name = key();
      try {
        assert.equal((await withScanner(fake.address, () => scanAndPromote(store, name, pdf(label)))).verdict, "unavailable");
      } finally {
        delete env.PROTAXFILER_CLAMD_TIMEOUT_MS;
        fake.close();
      }
      assert.equal(await present("documents", name), false);
      assert.equal(await present("quarantine", name), false);
    });
  }

  test("a stopped daemon stores nothing", async () => {
    const name = key();
    assert.equal((await withScanner("127.0.0.1:1", () => scanAndPromote(store, name, pdf("stopped")))).verdict, "unavailable");
    assert.equal(await present("documents", name), false);
  });
});

describe("storage-side access restrictions", () => {
  const name = key();
  const marker = `PLAINTEXT-MARKER-${randomUUID()}`;
  before(async () => { await store.put("documents", name, Buffer.from(marker)); });
  after(async () => { await store.delete("documents", name); });

  test("anonymous requests are refused", async () => {
    for (const url of [`/${buckets.documents}/${name}`, `/${buckets.documents}?list-type=2`, `/${buckets.quarantine}?list-type=2`, "/"]) {
      assert.equal((await fetch(env.S3_ENDPOINT + url)).status, 403, url);
    }
    assert.equal((await fetch(`${env.S3_ENDPOINT}/${buckets.documents}/${name}`, { method: "DELETE" })).status, 403);
    assert.equal(await present("documents", name), true);
  });

  test("another service identity cannot read, list, write or delete", async () => {
    const other = client(env.S3_ACCESS_KEY_ID, env.S3_SECRET_ACCESS_KEY);
    await refused(other, new GetObjectCommand({ Bucket: buckets.documents, Key: name }));
    await refused(other, new ListObjectsV2Command({ Bucket: buckets.documents }));
    await refused(other, new PutObjectCommand({ Bucket: buckets.documents, Key: key(), Body: "intrusion" }));
    await refused(other, new DeleteObjectCommand({ Bucket: buckets.documents, Key: name }));
  });

  test("the application identity cannot administer storage, and a wrong secret is refused", async () => {
    const application = client(testEnv.S3_ACCESS_KEY_ID, testEnv.S3_SECRET_ACCESS_KEY);
    await refused(application, new CreateBucketCommand({ Bucket: "ptf-test-extra" }));
    await refused(application, new DeleteBucketCommand({ Bucket: buckets.quarantine }));
    await refused(application, new PutBucketPolicyCommand({ Bucket: buckets.documents, Policy: JSON.stringify({ Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Principal: "*", Action: ["s3:GetObject"], Resource: [`arn:aws:s3:::${buckets.documents}/*`] }] }) }));
    await refused(client(testEnv.S3_ACCESS_KEY_ID, "not-the-secret"), new GetObjectCommand({ Bucket: buckets.documents, Key: name }));
  });

  test("objects are encrypted at rest", async () => {
    const head = await administrator().send(new HeadObjectCommand({ Bucket: buckets.documents, Key: name }));
    assert.equal(head.ServerSideEncryption, "AES256");
    // Searches the service's volume files directly for the plaintext.
    const found = spawnSync("docker", ["exec", "protaxfiler-object-storage", "sh", "-c", `grep -rl "${marker}" /data || true`], { encoding: "utf8" });
    assert.equal(found.status, 0, found.stderr);
    assert.equal(found.stdout.trim(), "");
  });

  test("an existing object cannot be silently replaced", async () => {
    await assert.rejects(store.put("documents", name, Buffer.from("replacement")), /different object/);
    assert.equal((await store.get("documents", name)).toString(), marker);
  });
});

describe("transfer, import and reconciliation", () => {
  let target;
  let fixture;
  let installation;
  let s3Env;
  const rows = async (sql, values) => (await target.database.query(sql, values)).rows;
  const documentRows = () => rows("SELECT id,application_id,customer_id,tax_year,category,version_number,replaces_document_id,request_id,status,sha256,byte_size,object_name FROM documents ORDER BY id");
  const backends = async () => (await rows("SELECT storage_backend,count(*)::int AS count FROM documents GROUP BY 1 ORDER BY 1"));
  const owned = async (area) => {
    const names = [];
    for (const item of await store.list(area)) if ((await store.metadata(area, item.key))?.installation === installation) names.push(item.key);
    return names.sort();
  };
  const run = (script, args = [], extra = {}) => {
    const report = path.join(target.directory, `${randomUUID()}.json`);
    const result = spawnSync(process.execPath, [script, "--test", "--report", report, ...args], { env: { ...s3Env, ...extra }, encoding: "utf8" });
    return { status: result.status, stderr: result.stderr, report: fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, "utf8")) : null };
  };
  const transfer = (args, extra) => run("scripts/transfer-documents.mjs", args, extra);
  const reconcile = (args, extra) => run("scripts/reconcile-documents.mjs", args, extra);

  before(async () => {
    target = await createImportTarget();
    fixture = buildLegacyDataset({ directory: target.directory, run: target.run, operatorEmail: target.operatorEmail });
    // Imported into local files first, as an existing installation would hold them.
    target.env.DOCUMENT_STORAGE = "filesystem";
    target.env.PROTAXFILER_CLAMD_ADDRESS = daemon;
    const imported = target.importData(`files-${target.run}`, fixture, ["--accept-legacy-paid-status"]);
    assert.equal(imported.status, 0, imported.stderr);
    installation = (await rows("SELECT id FROM storage_installation"))[0].id;
    s3Env = { ...target.env, DOCUMENT_STORAGE: "s3" };
  });
  after(async () => {
    for (const area of ["quarantine", "documents"]) for (const name of await owned(area)) await store.delete(area, name);
    await target?.drop();
  });

  const localSource = () => path.join(target.dataDirectory, "private-documents-postgres");

  test("a dry run scans and verifies but writes nothing", async () => {
    const result = transfer(["--dry-run"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.report.transferred.length, 5);
    assert.deepEqual(await owned("documents"), []);
    assert.deepEqual(await backends(), [{ storage_backend: "filesystem", count: 5 }]);
  });

  test("an unavailable scanner and a failed database update switch no record", async () => {
    const blocked = transfer([], { PROTAXFILER_CLAMD_ADDRESS: "127.0.0.1:1" });
    assert.equal(blocked.status, 1);
    assert.equal(blocked.report.refused.length, 5);
    await target.database.query(`CREATE FUNCTION fail_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic update failure'; END $$;
      CREATE TRIGGER fail_update BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION fail_update()`);
    const failed = transfer();
    await target.database.query("DROP TRIGGER fail_update ON documents; DROP FUNCTION fail_update()");
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /synthetic update failure/);
    assert.deepEqual(await backends(), [{ storage_backend: "filesystem", count: 5 }]);
  });

  test("a damaged source file is refused and the others move with versions unchanged", async () => {
    const copy = path.join(scratch, "damaged");
    fs.cpSync(localSource(), copy, { recursive: true });
    const before = await documentRows();
    fs.appendFileSync(path.join(copy, "objects", before[0].object_name), "damaged");
    const result = transfer(["--source", copy]);
    assert.equal(result.status, 1);
    assert.deepEqual([result.report.transferred.length, result.report.refused.length], [4, 1]);
    assert.match(result.report.refused[0].reason, /does not match/);
    assert.deepEqual(await backends(), [{ storage_backend: "filesystem", count: 1 }, { storage_backend: "s3", count: 4 }]);
    assert.deepEqual(await documentRows(), before);
  });

  test("a rerun completes the transfer, is repeatable and leaves source files unchanged", async () => {
    const files = () => fs.readdirSync(path.join(localSource(), "objects")).sort()
      .map((name) => sha256(fs.readFileSync(path.join(localSource(), "objects", name))));
    const original = files();
    const second = transfer();
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual([second.report.transferred.length, second.report.alreadyTransferred.length], [1, 4]);
    const third = transfer();
    assert.deepEqual([third.report.transferred.length, third.report.alreadyTransferred.length], [0, 5]);
    assert.deepEqual(await backends(), [{ storage_backend: "s3", count: 5 }]);
    for (const row of await documentRows()) assert.equal(sha256(await store.get("documents", row.object_name)), row.sha256);
    assert.equal((await owned("documents")).length, 5);
    assert.deepEqual(await owned("quarantine"), []);
    assert.deepEqual(files(), original);
  });

  test("reconciliation reports without changing anything, then removes only its own old orphans", async () => {
    const [orphan, held, foreign] = [key(), key(), key()];
    await store.put("documents", orphan, pdf("orphan"), { installation });
    await store.put("quarantine", held, pdf("held"), { installation });
    await store.put("documents", foreign, pdf("foreign"), { installation: randomUUID() });
    try {
      const recent = reconcile(["--delete"]);
      assert.equal(recent.status, 0, recent.stderr);
      assert.ok(recent.report.tooRecent.includes(`documents/${orphan}`));
      assert.deepEqual(recent.report.removed, []);
      const report = reconcile(["--min-age-minutes", "0"]).report;
      assert.equal(report.verified, 5);
      assert.ok(report.unreferenced.includes(`documents/${orphan}`) && report.unreferenced.includes(`quarantine/${held}`));
      assert.ok(report.otherDatabase.includes(`documents/${foreign}`));
      assert.equal(await present("documents", orphan), true);
      const cleaned = reconcile(["--min-age-minutes", "0", "--delete"]).report;
      assert.ok(cleaned.removed.includes(`documents/${orphan}`) && cleaned.removed.includes(`quarantine/${held}`));
      assert.deepEqual((await rows("SELECT target_id FROM audit_logs WHERE action='document.storage_object_removed' ORDER BY target_id")).map((row) => row.target_id), [...cleaned.removed].sort());
      assert.equal(await present("documents", orphan), false);
      assert.equal(await present("documents", foreign), true);
      assert.equal((await owned("documents")).length, 5);
    } finally {
      await store.delete("documents", foreign);
    }
  });

  test("modified and missing objects are reported", async () => {
    const [changed, removed] = await rows("SELECT id,object_name FROM documents ORDER BY id LIMIT 2");
    const original = await store.get("documents", changed.object_name);
    await administrator().send(new PutObjectCommand({ Bucket: buckets.documents, Key: changed.object_name, Body: pdf("modified"), Metadata: { installation } }));
    const kept = await store.get("documents", removed.object_name);
    await store.delete("documents", removed.object_name);
    const report = reconcile().report;
    assert.deepEqual([report.corrupted, report.missing], [[changed.id], [removed.id]]);
    await store.delete("documents", changed.object_name);
    await store.put("documents", changed.object_name, original, { installation });
    await store.put("documents", removed.object_name, kept, { installation });
    assert.equal(reconcile().report.verified, 5);
  });

  test("a SQLite import writes straight to object storage", async () => {
    const second = await createImportTarget();
    try {
      second.env.DOCUMENT_STORAGE = "s3";
      second.env.PROTAXFILER_CLAMD_ADDRESS = daemon;
      const data = buildLegacyDataset({ directory: second.directory, run: second.run, operatorEmail: second.operatorEmail });
      const fingerprint = datasetFingerprint(data);
      const id = (await second.database.query("SELECT id FROM storage_installation")).rows[0].id;
      const mine = async () => {
        const names = [];
        for (const item of await store.list("documents")) if ((await store.metadata("documents", item.key))?.installation === id) names.push(item.key);
        return names;
      };
      assert.equal(second.importData(`s3-${second.run}`, data, ["--dry-run"]).status, 0);
      assert.deepEqual(await mine(), []);
      await second.database.query(`CREATE FUNCTION fail_ledger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced'; END $$;
        CREATE TRIGGER fail_ledger BEFORE INSERT ON referral_ledger FOR EACH ROW EXECUTE FUNCTION fail_ledger()`);
      assert.equal(second.importData(`s3-${second.run}`, data).status, 1);
      assert.deepEqual(await mine(), []);
      await second.database.query("DROP TRIGGER fail_ledger ON referral_ledger; DROP FUNCTION fail_ledger()");
      const result = second.importData(`s3-${second.run}`, data);
      assert.equal(result.status, 0, result.stderr);
      const stored = (await second.database.query("SELECT object_name,sha256,storage_backend FROM documents")).rows;
      assert.equal(stored.length, 5);
      for (const row of stored) {
        assert.equal(row.storage_backend, "s3");
        assert.equal(sha256(await store.get("documents", row.object_name)), row.sha256);
      }
      assert.equal(fs.existsSync(path.join(second.dataDirectory, "private-documents-postgres")), false, "nothing was written to local files");
      assert.equal(datasetFingerprint(data), fingerprint);
      for (const name of await mine()) await store.delete("documents", name);
    } finally {
      await second.drop();
    }
  });
});
