// Backup, verification and isolated restore, exercised with the real commands against a
// throwaway source database, the test buckets and the restore buckets. Synthetic data only.
// The restore buckets are emptied by this test.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createCipheriv, createHmac, randomBytes, randomUUID, scryptSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { createDocumentStore, testStorageEnvironment } from "../lib/object-store.mjs";
import { fingerprint, readKey, seal, sha256 } from "../scripts/recovery/lib.mjs";
import { decryptFile, encryptToFile } from "../scripts/recovery/stream.mjs";
import { confirmFixtureInformation } from "./support/filing-information.mjs";
import { createImportTarget } from "./support/import-target.mjs";

const env = process.env;
// Larger runs for timing: the same assertions over more customers and bigger files.
const customerCount = Math.max(2, Number(env.PROTAXFILER_RECOVERY_CUSTOMERS) || 2);
const documentPadding = Number(env.PROTAXFILER_RECOVERY_DOCUMENT_BYTES) || 0;
const bulkRows = Number(env.PROTAXFILER_RECOVERY_DATABASE_ROWS) || 0;
// Damage and compatibility cases copy whole backups, so large timing runs leave them out.
const large = documentPadding > 1_000_000;
const sizeOf = (directory) => fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())
  .reduce((total, item) => total + fs.statSync(path.join(item.parentPath, item.name)).size, 0);
async function decrypted(key, name, file) {
  const parts = [];
  for await (const part of decryptFile(key, name, file)) parts.push(part);
  return Buffer.concat(parts);
}
const port = 3102;
const origin = `http://localhost:${port}`;
const password = "Synthetic-Recovery-Password-2026!";
const totpSecret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const restoreEnv = () => ({
  ...env, DOCUMENT_STORAGE: "s3",
  S3_ACCESS_KEY_ID: env.S3_RESTORE_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY: env.S3_RESTORE_SECRET_ACCESS_KEY,
  S3_QUARANTINE_BUCKET: env.S3_RESTORE_QUARANTINE_BUCKET, S3_DOCUMENT_BUCKET: env.S3_RESTORE_DOCUMENT_BUCKET,
});

let source;
let sourceStore;
let restoreStore;
let files;
let backup;
const seeded = { documents: [], customers: [], filings: [] };
const restoreDatabase = `protaxfiler_restore_test_${randomBytes(4).toString("hex")}`;

const at = (name) => path.join(source.directory, name);
function run(script, args, extra = {}) {
  const result = spawnSync(process.execPath, [`scripts/${script}.mjs`, ...args], { env: { ...source.env, ...extra }, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return { status: result.status, stderr: result.stderr, output: result.status === 0 ? JSON.parse(result.stdout) : null };
}
const restoreArguments = (overrides = {}) => Object.entries({
  backup, "key-file": files.key, "key-bundle": files.bundle, "recovery-key-file": files.recovery,
  "data-dir": files.restoreData, "target-database": restoreDatabase, ...overrides,
}).flatMap(([name, value]) => value === null ? [] : [`--${name}`, value]).concat("--test");
const databaseExists = async (name) => (await source.database.query("SELECT 1 FROM pg_database WHERE datname=$1", [name])).rowCount === 1;
const restoredObjects = async () => (await restoreStore.list("documents")).length;
const withDatabase = (url, name) => { const result = new URL(url); result.pathname = `/${name}`; return result.toString(); };

/** A restore that must be refused: nothing may be left behind. */
async function refusedRestore(expected, overrides) {
  const result = run("restore", restoreArguments(overrides));
  assert.equal(result.status, 1, "the restore should have been refused");
  assert.match(result.stderr, expected);
  assert.equal(await databaseExists(restoreDatabase), false, "no database may be left behind");
  assert.equal(await restoredObjects(), 0, "no objects may be left behind");
  assert.ok(!fs.existsSync(files.restoreData), "no data directory may be left behind");
}

function copyBackup(label) {
  const copy = at(path.join(label, path.basename(backup)));
  fs.cpSync(backup, copy, { recursive: true });
  return copy;
}

function mfaCiphertext(key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const text = Buffer.concat([cipher.update(totpSecret, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${text.toString("base64url")}`;
}

function totp() {
  const bits = [...totpSecret].map((character) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(character).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => Number.parseInt(byte, 2)));
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", key).update(message).digest();
  return String((digest.readUInt32BE(digest.at(-1) & 0x0f) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

async function seed(mfaKey) {
  const admin = source.database;
  const app = new pg.Client({ connectionString: source.appUrl });
  await app.connect();
  const as = async (actor, text, values) => {
    await app.query("BEGIN");
    await app.query("SELECT set_config('app.user_id',$1,true)", [actor]);
    const result = await app.query(text, values);
    await app.query("COMMIT");
    return result;
  };
  const salt = randomBytes(16);
  const hash = `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 64).toString("hex")}`;
  const user = async (role, label) => {
    const id = randomUUID();
    const email = `${label}-${source.run}@synthetic.protaxfiler.test`;
    await admin.query("INSERT INTO users(id,email,password_hash,name,role,email_verified_at) VALUES($1,$2,$3,$4,$5,now())",
      [id, email, hash, `Synthetic ${label}`, role]);
    if (role !== "customer") await admin.query("INSERT INTO mfa_credentials(user_id,secret_ciphertext,enabled_at) VALUES($1,$2,now())", [id, mfaCiphertext(mfaKey)]);
    return { id, email };
  };
  const administrator = await user("administrator", "administrator");
  const preparer = await user("tax_preparer", "preparer");
  const reviewer = await user("tax_reviewer", "reviewer");
  seeded.preparer = preparer;
  const installation = (await admin.query("SELECT id FROM storage_installation")).rows[0].id;

  for (let index = 0; index < customerCount; index += 1) {
    const label = `n${index}`;
    const customer = await user("customer", `customer-${label}`);
    seeded.customers.push(customer);
    for (const year of [2024, 2025]) {
      const filing = randomUUID();
      await as(customer.id, "SELECT app_create_customer_application($1,$2,'Original return','Federal')", [filing, year]);
      await as(administrator.id, "SELECT app_assign_customer_filing($1,$2,$3)", [filing, preparer.id, reviewer.id]);
      await confirmFixtureInformation(admin, as, customer.id, filing);
      seeded.filings.push({ id: filing, customer: customer.id, year });

      const bytes = Buffer.concat([Buffer.from(`%PDF-1.4\n% synthetic ${label} ${year} ${randomUUID()}\n`), randomBytes(documentPadding), Buffer.from("\n%%EOF\n")]);
      const objectName = `${randomUUID()}.blob`;
      await sourceStore.put("documents", objectName, bytes, { installation });
      const id = randomUUID();
      await admin.query(`INSERT INTO documents(id,application_id,customer_id,tax_year,category,safe_name,object_name,mime_type,byte_size,sha256,
        version_number,uploaded_by,scan_engine,storage_backend) VALUES($1,$2,$3,$4,'W-2',$5,$6,'application/pdf',$7,$8,1,$3,'synthetic-fixture','s3')`,
        [id, filing, customer.id, year, `w2-${year}.pdf`, objectName, bytes.length, sha256(bytes)]);
      seeded.documents.push({ id, objectName, owner: customer, sha256: sha256(bytes) });

      const invoice = randomUUID();
      await admin.query("INSERT INTO invoices(id,customer_id,customer_name,application_id,description,created_by) VALUES($1,$2,'Synthetic customer',$3,'Preparation fee',$4)",
        [invoice, customer.id, filing, administrator.id]);
      for (const [kind, cents] of [["charge", 25_000], ["discount", -2_500], ["payment", -10_000]]) {
        await admin.query("INSERT INTO invoice_entries(id,invoice_id,kind,amount_cents,idempotency_key,created_by) VALUES($1,$2,$3,$4,$5,$6)",
          [randomUUID(), invoice, kind, cents, randomUUID(), administrator.id]);
      }
    }
    await admin.query("INSERT INTO referral_ledger(id,user_id,kind,amount_cents,idempotency_key,created_by) VALUES($1,$2,'award',1500,$3,$4)",
      [randomUUID(), customer.id, randomUUID(), administrator.id]);
    // Things a restored copy must not honour.
    await admin.query("INSERT INTO password_resets(user_id,token_hash,expires_at) VALUES($1,$2,extract(epoch FROM now())::bigint+3600)",
      [customer.id, randomBytes(32).toString("hex")]);
    await admin.query("INSERT INTO email_capture(id,recipient,subject,body) VALUES($1,$2,'Reset','http://localhost/synthetic-link')", [randomUUID(), customer.email]);
  }
  await app.end();
  // Bulk history, about 32 KiB a row, so the database dump itself is large.
  if (bulkRows) {
    await admin.query(`INSERT INTO audit_logs(action,target_id,details_json)
      SELECT 'synthetic.bulk',g::text,jsonb_build_object('pad',(SELECT string_agg(md5(random()::text||g||'-'||h),'') FROM generate_series(1,1000) h))
      FROM generate_series(1,$1::int) g`, [bulkRows]);
  }
}

before(async () => {
  assert.ok(env.S3_RESTORE_ACCESS_KEY_ID, "Run npm run storage:configure, storage:up and storage:init first.");
  source = await createImportTarget();
  sourceStore = createDocumentStore({ ...env, ...testStorageEnvironment(env) }, at("unused"));
  restoreStore = createDocumentStore(restoreEnv(), at("unused"));
  for (const area of ["documents", "quarantine"]) {
    for (const object of await restoreStore.list(area)) await restoreStore.delete(area, object.key);
  }
  files = { key: at("keys/backup.key"), recovery: at("keys/recovery.key"), bundle: at("keys/application.bundle"), out: at("backups"), restoreData: at("restored-data") };
  const mfaKey = randomBytes(32);
  fs.mkdirSync(source.dataDirectory, { recursive: true });
  fs.writeFileSync(path.join(source.dataDirectory, "mfa.encryption-key"), mfaKey);
  await seed(mfaKey);
}, { timeout: 900_000 });

after(async () => {
  if (!source) return;
  for (const object of seeded.documents) {
    await sourceStore.delete("documents", object.objectName).catch(() => {});
    await restoreStore.delete("documents", object.objectName).catch(() => {});
  }
  await source.database.query(`DROP DATABASE IF EXISTS "${restoreDatabase}" WITH (FORCE)`);
  await source.drop();
});

describe("backup", { timeout: 900_000 }, () => {
  test("keys are created outside the project and never overwritten", () => {
    for (const file of [files.key, files.recovery]) assert.equal(run("backup", ["keys", "--out", file]).status, 0);
    assert.equal(run("backup", ["keys", "--out", files.key]).status, 1, "an existing key is not replaced");
    assert.match(run("backup", ["keys", "--out", "inside-project.key"]).stderr, /outside the project/);
  });

  test("an incomplete backup is never presented as a backup", async () => {
    const victim = seeded.documents[0];
    const bytes = await sourceStore.get("documents", victim.objectName);
    await sourceStore.delete("documents", victim.objectName);
    try {
      const result = run("backup", ["create", "--out", at("broken"), "--key-file", files.key, "--test"]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /missing or do not match/);
      const left = fs.readdirSync(at("broken"));
      assert.ok(left.length === 1 && left[0].endsWith(".partial"));
      backup = at(path.join("broken", left[0]));
      assert.equal(run("backup", ["key-bundle", "--out", files.bundle, "--recovery-key-file", files.recovery]).status, 0);
      await refusedRestore(/not a complete backup/);
    } finally {
      const installation = (await source.database.query("SELECT id FROM storage_installation")).rows[0].id;
      await sourceStore.put("documents", victim.objectName, bytes, { installation });
    }
  });

  test("a consistent encrypted backup is created and verified", () => {
    const created = run("backup", ["create", "--out", files.out, "--key-file", files.key, "--test"]);
    assert.equal(created.status, 0, created.stderr);
    assert.equal(created.output.documents, seeded.documents.length);
    backup = created.output.backup;
    const verified = run("backup", ["verify", "--backup", backup, "--key-file", files.key, "--test"]);
    assert.equal(verified.status, 0, verified.stderr);
    console.log(`MEASURED backup ${created.output.seconds}s peak ${created.output.peakMemoryMiB} MiB, verification ${verified.output.seconds}s peak ${verified.output.peakMemoryMiB} MiB, `
      + `${created.output.documents} documents ${created.output.documentBytes} bytes, database dump ${created.output.databaseBytes} bytes, ${sizeOf(backup)} bytes on disk`);
    for (const peak of [created.output.peakMemoryMiB, verified.output.peakMemoryMiB]) assert.ok(peak < 512, `memory is not bounded: ${peak} MiB`);
    for (const name of fs.readdirSync(backup, { recursive: true })) {
      const file = path.join(backup, name);
      if (fs.statSync(file).isDirectory() || name === "header.json") continue;
      if (large && fs.statSync(file).size > 2_000_000) continue;
      const bytes = fs.readFileSync(file);
      for (const plain of ["%PDF", "Synthetic customer", "PGDMP", "synthetic.protaxfiler.test"]) assert.ok(!bytes.includes(plain), `${name} holds ${plain}`);
    }
  });
});

describe("restore refusals", { timeout: 300_000, skip: large }, () => {
  test("wrong backup key, wrong recovery key and a bundle for another installation", async () => {
    const other = at("keys/other.key");
    run("backup", ["keys", "--out", other]);
    await refusedRestore(/different key/, { "key-file": other });
    await refusedRestore(/key is wrong/, { "recovery-key-file": other });
    const foreign = at("keys/foreign.bundle");
    fs.writeFileSync(foreign, seal(readKey(files.recovery, "recovery"), "key-bundle", Buffer.from(JSON.stringify({ mfaKey: randomBytes(32).toString("base64url") }))));
    await refusedRestore(/does not hold the MFA key/, { "key-bundle": foreign });
  });

  test("missing, modified, truncated and added files", async () => {
    const document = `documents/${seeded.documents[1].id}.enc`;
    const cases = [
      ["modified", /failed authentication/, (copy) => {
        const bytes = fs.readFileSync(path.join(copy, document));
        bytes[bytes.length - 20] ^= 1;
        fs.writeFileSync(path.join(copy, document), bytes);
      }],
      ["missing", /is missing/, (copy) => fs.rmSync(path.join(copy, document))],
      ["swapped", /failed authentication/, (copy) => fs.copyFileSync(path.join(copy, `documents/${seeded.documents[2].id}.enc`), path.join(copy, document))],
      ["truncated", /authentication|truncated/, (copy) => fs.truncateSync(path.join(copy, "database.dump.enc"), 100)],
      ["corrupted-chunk", /database\.dump\.enc failed authentication/, (copy) => {
        const file = path.join(copy, "database.dump.enc");
        const bytes = fs.readFileSync(file);
        bytes[Math.floor(bytes.length / 2)] ^= 1;
        fs.writeFileSync(file, bytes);
      }],
      ["no-manifest", /manifest\.enc is missing/, (copy) => fs.rmSync(path.join(copy, "manifest.enc"))],
      ["extra", /unexpected files/, (copy) => fs.writeFileSync(path.join(copy, "documents", "extra.enc"), "x")],
    ];
    for (const [label, expected, damage] of cases) {
      const copy = copyBackup(label);
      damage(copy);
      const verified = run("backup", ["verify", "--backup", copy, "--key-file", files.key, "--test"]);
      assert.equal(verified.status, 1, `${label} passed verification`);
      assert.match(verified.stderr, expected, label);
      await refusedRestore(expected, { backup: copy });
    }
    const failed = await source.database.query("SELECT count(*)::int AS n FROM operational_checks WHERE kind='backup_verification' AND status='failed'");
    assert.equal(failed.rows[0].n, cases.length);
  });

  test("incompatible migrations and PostgreSQL version", async () => {
    const key = readKey(files.key, "backup");
    const rewrite = async (label, change) => {
      const copy = copyBackup(label);
      const file = path.join(copy, "manifest.enc");
      const manifest = JSON.parse((await decrypted(key, "manifest.enc", file)).toString("utf8"));
      change(manifest);
      fs.rmSync(file);
      await encryptToFile(key, "manifest.enc", [Buffer.from(JSON.stringify(manifest))], file);
      return copy;
    };
    await refusedRestore(/Incompatible backup/, { backup: await rewrite("other-migration", (manifest) => { manifest.migrations[0].sha256 = "0".repeat(64); }) });
    await refusedRestore(/newer PostgreSQL/, { backup: await rewrite("newer-server", (manifest) => { manifest.serverVersion = "990000"; }) });
  });

  test("working databases are never a target", async () => {
    for (const target of [source.name, "protaxfiler", "protaxfiler_test", "postgres"]) {
      const result = run("restore", restoreArguments({ "target-database": target }));
      assert.match(result.stderr, /must start with protaxfiler_restore/, target);
    }
    // Restoring must not need or accept the working buckets.
    const shared = run("restore", restoreArguments(), { S3_RESTORE_DOCUMENT_BUCKET: env.S3_DOCUMENT_BUCKET });
    assert.match(shared.stderr, /must be different/);
  });
});

describe("isolated restore", { timeout: 1_200_000 }, () => {
  test("restores records, documents and money exactly, and revokes access", async () => {
    const result = run("restore", [...restoreArguments(), "--record-database", source.name]);
    assert.equal(result.status, 0, result.stderr);
    const report = result.output;
    console.log(`MEASURED restore ${JSON.stringify(report.seconds)} peak ${report.peakMemoryMiB} MiB for ${report.reconciliation.rows} rows and ${report.documentsVerified} documents, `
      + `${report.reconciliation.tables} tables, ${report.reconciliation.differences} differences, financial ${JSON.stringify(report.reconciliation.financial)}`);
    assert.ok(report.peakMemoryMiB < 512, `memory is not bounded: ${report.peakMemoryMiB} MiB`);
    assert.equal(report.documentsVerified, seeded.documents.length);
    assert.equal(report.reconciliation.differences, 0);
    // Every filing has one invoice: 25000 - 2500 - 10000. Every customer has one award.
    assert.equal(report.reconciliation.financial.invoiceBalanceCents, String(seeded.filings.length * 12_500));
    assert.equal(report.reconciliation.financial.referralCreditCents, String(seeded.customers.length * 1_500));
    assert.equal(report.reconciliation.history.filingRevisions, seeded.filings.length);
    assert.ok(report.access.sessionsRevoked >= seeded.filings.length);
    assert.equal(report.access.passwordResetsRemoved, seeded.customers.length);

    const restored = new pg.Client({ connectionString: withDatabase(source.env.DATABASE_TEST_MIGRATION_URL, restoreDatabase) });
    await restored.connect();
    try {
      for (const sql of ["SELECT 1 FROM auth_sessions WHERE revoked_at IS NULL", "SELECT 1 FROM password_resets", "SELECT 1 FROM email_capture"]) {
        assert.equal((await restored.query(sql)).rowCount, 0, sql);
      }
      const installations = await Promise.all([restored, source.database].map(async (client) => (await client.query("SELECT id FROM storage_installation")).rows[0].id));
      assert.notEqual(installations[0], installations[1]);
    } finally {
      await restored.end();
    }
    // The source is untouched.
    assert.equal((await source.database.query("SELECT count(*)::int AS n FROM password_resets")).rows[0].n, seeded.customers.length);
    for (const item of seeded.documents) assert.equal(sha256(await sourceStore.get("documents", item.objectName)), item.sha256);
  });

  test("the restored application signs people in and serves their documents", async () => {
    const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "localhost", "--port", String(port)], {
      stdio: "ignore",
      env: {
        ...restoreEnv(), DATABASE_URL: withDatabase(env.DATABASE_TEST_URL, restoreDatabase), PROTAXFILER_DATA_DIR: files.restoreData,
        NEXT_DIST_DIR: ".next-e2e-recovery", ENABLE_DEMO_SEED: "false", ENABLE_LOCAL_WORKFLOWS: "true", MFA_ENCRYPTION_KEY: "",
      },
    });
    try {
      const deadline = Date.now() + 180_000;
      for (;;) {
        assert.equal(server.exitCode, null, "the restored application stopped; is another development server running?");
        try {
          if ((await fetch(`${origin}/api/health`)).ok) break;
        } catch { /* not listening yet */ }
        assert.ok(Date.now() < deadline, "the restored application did not start");
        await delay(500);
      }
      const signIn = (body) => fetch(`${origin}/api/auth`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) });
      const cookie = (response) => response.headers.get("set-cookie").split(";")[0];

      for (const customer of seeded.customers.slice(0, 2)) {
        const response = await signIn({ email: customer.email, password });
        assert.equal(response.status, 200);
        const headers = { Cookie: cookie(response) };
        for (const item of seeded.documents.slice(0, 4)) {
          const download = await fetch(`${origin}/api/documents/${item.id}`, { headers });
          if (item.owner.id === customer.id) {
            assert.equal(download.status, 200);
            assert.equal(sha256(Buffer.from(await download.arrayBuffer())), item.sha256);
          } else assert.notEqual(download.status, 200, "another customer's document was served");
        }
      }
      // Staff sign-in works only because the MFA key came back from the key bundle.
      const staff = await signIn({ email: seeded.preparer.email, password, totpCode: totp() });
      assert.equal(staff.status, 200);
      const download = await fetch(`${origin}/api/documents/${seeded.documents[0].id}`, { headers: { Cookie: cookie(staff) } });
      assert.equal(sha256(Buffer.from(await download.arrayBuffer())), seeded.documents[0].sha256);
    } finally {
      server.kill();
    }
  });

  test("a second restore is refused unless the isolated installation is explicitly reset", () => {
    assert.match(run("restore", restoreArguments({ "data-dir": at("second-data") })).stderr, /not empty/);
    const precious = at("precious");
    fs.mkdirSync(precious);
    fs.writeFileSync(path.join(precious, "keep.txt"), "keep");
    assert.match(run("restore", [...restoreArguments({ "data-dir": precious }), "--reset-target"]).stderr, /not created by a restore/);
    assert.equal(fs.readFileSync(path.join(precious, "keep.txt"), "utf8"), "keep");
    const again = run("restore", [...restoreArguments(), "--reset-target"]);
    assert.equal(again.status, 0, again.stderr);
  });
});

/** Starts a command and kills it as soon as `reached` is true. */
async function interrupt(script, args, reached) {
  const child = spawn(process.execPath, [`scripts/${script}.mjs`, ...args], { env: source.env, stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const deadline = Date.now() + 120_000;
  while (!await reached()) {
    assert.ok(Date.now() < deadline && child.exitCode === null, "the command finished before it could be interrupted");
    await delay(2);
  }
  child.kill("SIGKILL");
  await exited;
}

describe("interruption", { timeout: 900_000 }, () => {
  test("a killed backup is never presented as one, and the next attempt succeeds", async () => {
    const out = at("interrupted");
    const partial = () => fs.existsSync(out) ? fs.readdirSync(out).find((name) => name.endsWith(".partial")) : undefined;
    const create = ["create", "--out", out, "--key-file", files.key, "--test"];
    await interrupt("backup", create, () => partial() && fs.existsSync(path.join(out, partial(), "database.dump.enc")));
    const left = path.join(out, partial());
    assert.equal(fs.existsSync(path.join(left, "header.json")), false);
    assert.equal(run("backup", ["verify", "--backup", left, "--key-file", files.key, "--test"]).status, 1);
    const again = run("backup", create);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(run("backup", ["verify", "--backup", again.output.backup, "--key-file", files.key, "--test"]).status, 0);
    fs.rmSync(out, { recursive: true, force: true });
  });

  test("a killed restore is refused until reset, then completes", async () => {
    const data = at("interrupted-data");
    const args = restoreArguments({ "data-dir": data });
    await source.database.query(`DROP DATABASE IF EXISTS "${restoreDatabase}" WITH (FORCE)`);
    for (const object of await restoreStore.list("documents")) await restoreStore.delete("documents", object.key);
    await interrupt("restore", args, () => databaseExists(restoreDatabase));
    assert.equal(fs.existsSync(path.join(data, "mfa.encryption-key")), false, "an unfinished restore is not usable");
    await delay(2_000);
    assert.match(run("restore", args).stderr, /not empty/);
    const again = run("restore", [...args, "--reset-target"]);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.output.reconciliation.differences, 0);
  });
});

describe("key rotation and earlier formats", { timeout: 600_000, skip: large }, () => {
  const restoreWith = (location, keys) => run("restore", [...restoreArguments({ backup: location, "key-file": null, "data-dir": files.restoreData }),
    ...keys, "--reset-target"]);
  let keyring;
  let sealedByFirst;

  test("a backup sealed before rotation still restores; a revoked version does not", () => {
    keyring = at("keys/keyring.json");
    assert.equal(run("backup", ["keyring", "init", "--keyring", keyring]).status, 0);
    const create = () => run("backup", ["create", "--out", at("versioned"), "--keyring", keyring, "--test"]);
    const first = create();
    assert.equal(first.output.keyVersion, 1, first.stderr);
    sealedByFirst = first.output.backup;
    const rotated = run("backup", ["keyring", "rotate", "--keyring", keyring]);
    assert.deepEqual(rotated.output.keys.map((item) => item.status), ["retired", "active"]);
    const second = create();
    assert.equal(second.output.keyVersion, 2, second.stderr);
    for (const location of [sealedByFirst, second.output.backup]) {
      const result = restoreWith(location, ["--keyring", keyring]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.output.reconciliation.differences, 0);
    }
    assert.equal(run("backup", ["keyring", "revoke", "--keyring", keyring, "--version", "1"]).status, 0);
    assert.match(restoreWith(sealedByFirst, ["--keyring", keyring]).stderr, /revoked/);
    for (const file of fs.readdirSync(at("versioned"), { recursive: true })) assert.ok(!String(file).includes("keyring"));
  });

  test("a format 1 backup from before chunked encryption still restores", async () => {
    const key = readKey(files.key, "backup");
    const old = at(path.join("format-one", path.basename(backup)));
    fs.mkdirSync(path.join(old, "documents"), { recursive: true });
    const manifest = JSON.parse((await decrypted(key, "manifest.enc", path.join(backup, "manifest.enc"))).toString("utf8"));
    for (const item of [manifest.database, ...manifest.documents]) {
      fs.writeFileSync(path.join(old, item.file), seal(key, item.file, await decrypted(key, item.file, path.join(backup, item.file))));
    }
    manifest.format = 1;
    fs.writeFileSync(path.join(old, "manifest.enc"), seal(key, "manifest.enc", Buffer.from(JSON.stringify(manifest))));
    fs.writeFileSync(path.join(old, "header.json"), JSON.stringify({ format: 1, backupId: manifest.backupId, keyId: fingerprint("backup", key) }));
    const result = restoreWith(old, ["--key-file", files.key]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output.reconciliation.differences, 0);
  });
});

describe("retention dry run", () => {
  test("reports only closed, unheld, expired records and deletes nothing", async () => {
    const [closed] = seeded.filings;
    const other = seeded.filings[2];
    await source.database.query("UPDATE applications SET status='Completed', updated_at=now()-interval '10 years' WHERE id = ANY($1)", [[closed.id, other.id]]);
    const hold = run("legal-hold", ["place", "--customer", seeded.customers[1].email, "--reason", "Synthetic dispute", "--test"]);
    assert.equal(hold.status, 0, hold.stderr);
    const report = () => run("retention-report", ["--policy", "infra/retention/policy.example.json", "--backups", files.out, "--key-file", files.key,
      "--as-of", new Date(Date.now() + 40 * 86_400_000).toISOString(), "--test"]);
    const before = (await source.database.query("SELECT (SELECT count(*) FROM applications) AS a, (SELECT count(*) FROM documents) AS d")).rows[0];

    const first = report().output;
    assert.equal(first.deleted, 0);
    assert.equal(first.approved, false);
    assert.deepEqual(first.filingRecords.map((item) => item.id), [closed.id]);
    assert.equal(first.retained.legalHold, 2);
    assert.equal(first.retained.activeCase, seeded.filings.length - 3);
    assert.ok(first.backups.length === 1 && first.backups[0].expired && !first.backups[0].eligible);

    assert.equal(run("legal-hold", ["release", "--hold", hold.output.hold, "--test"]).status, 0);
    const second = report().output;
    assert.deepEqual(second.filingRecords.map((item) => item.id).sort(), [closed.id, other.id].sort());
    assert.deepEqual(second.backups.map((item) => item.eligible), [true]);
    assert.ok(fs.existsSync(path.join(backup, "manifest.enc")));
    assert.deepEqual((await source.database.query("SELECT (SELECT count(*) FROM applications) AS a, (SELECT count(*) FROM documents) AS d")).rows[0], before);
  });
});
