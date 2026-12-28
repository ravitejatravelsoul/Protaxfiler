// Imports a synthetic SQLite-mode dataset and its documents into the local PostgreSQL database.
//
//   node --env-file=.env.local scripts/import-sqlite.mjs --source <file.sqlite> --documents <private-documents dir> \
//     --dataset <name> --operator <super-administrator email> --synthetic [--dry-run] [--test] \
//     [--accept-legacy-paid-status] [--report <file.json>]
//
// The source is only ever read, through a private snapshot. Everything is written in one
// transaction; a dry run performs the same work and rolls it back.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { scanBytes } from "../lib/scanner.mjs";
import { argument, connectLocalAdmin } from "./local-database.mjs";
import { checkSourceSchema, planImport } from "./sqlite-import/plan.mjs";
import { maintenanceStorage } from "./storage.mjs";

const flag = (name) => process.argv.includes(`--${name}`);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Insert order follows the foreign keys.
const order = ["users", "profiles", "applications", "application_household", "document_requests", "documents", "return_reviews",
  "preparation_tasks", "application_messages", "application_events", "user_notifications", "notification_preferences", "leads",
  "lead_events", "appointments", "support_requests", "support_messages", "invoices", "invoice_entries", "referral_campaigns",
  "referrals", "referral_ledger", "audit_logs"];
// Importing history must not create new notifications.
// Its email trigger would otherwise queue a message for every historical notice.
const quietTables = ["application_events", "application_messages", "user_notifications"];

/** Hash of the database file and its write-ahead log, used to prove the source was not changed. */
function fingerprint(file) {
  const hash = createHash("sha256").update(fs.readFileSync(file));
  if (fs.existsSync(`${file}-wal`)) hash.update(fs.readFileSync(`${file}-wal`));
  return hash.digest("hex");
}

async function main() {
  const source = argument("source");
  const documentsDirectory = argument("documents");
  const dataset = argument("dataset");
  const operatorEmail = argument("operator")?.toLowerCase();
  if (!source || !documentsDirectory || !dataset || !operatorEmail) {
    throw new Error("Required: --source, --documents, --dataset and --operator.");
  }
  if (!flag("synthetic")) throw new Error("Add --synthetic to confirm that this dataset contains no real customer information.");
  if (!/^[a-z0-9-]{3,40}$/.test(dataset)) throw new Error("--dataset must be 3 to 40 lower-case letters, digits or hyphens.");
  if (!fs.existsSync(source)) throw new Error("The source database does not exist.");
  const dryRun = flag("dry-run");
  // Documents go to the adapter the application is configured to read.
  const { root: targetRoot, store } = maintenanceStorage();
  const relative = path.relative(process.cwd(), targetRoot);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) throw new Error("Private document storage must be outside the project.");
  if (path.resolve(documentsDirectory) === targetRoot) throw new Error("The source documents directory is the PostgreSQL storage directory.");

  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), "ptf-import-"));
  const created = [];
  let client;
  try {
    const sourceHash = fingerprint(source);
    const copy = path.join(snapshot, "source.sqlite");
    fs.copyFileSync(source, copy);
    if (fs.existsSync(`${source}-wal`)) fs.copyFileSync(`${source}-wal`, `${copy}-wal`);
    if (fingerprint(source) !== sourceHash) throw new Error("The source changed while it was being copied. Stop the application that uses it and retry.");
    const sqlite = new Database(copy, { readonly: true, fileMustExist: true });
    try {
      const problems = checkSourceSchema(sqlite);
      if (problems.length) throw new Error(`Incompatible source: ${problems.join(" ")}`);
      const integrity = sqlite.pragma("integrity_check", { simple: true });
      if (integrity !== "ok") throw new Error("The source failed SQLite's integrity check.");

      client = await connectLocalAdmin();
      const version = (await client.query("SELECT max(version) AS version FROM schema_migrations")).rows[0].version;
      if (version < 11) throw new Error("The PostgreSQL schema is out of date. Run the migrations first.");
      const operator = (await client.query("SELECT id FROM users WHERE email=$1 AND role='super_administrator' AND is_active", [operatorEmail])).rows[0];
      if (!operator) throw new Error("--operator must be an active super-administrator in the target database.");
      const repeat = async () => {
        const prior = (await client.query("SELECT dataset,created_at FROM import_batches WHERE status='completed' AND (dataset=$1 OR source_sha256=$2)",
          [dataset, sourceHash])).rows[0];
        if (prior) throw new Error(`Refused: this ${prior.dataset === dataset ? "dataset" : "source file"} was already imported on ${prior.created_at.toISOString()}.`);
      };
      await repeat();

      if (!dryRun) await store.check();

      const batchId = randomUUID();
      let committing = false;
      await client.query("BEGIN");
      try {
        // One import at a time, including the duplicate checks.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('protaxfiler:import',0))");
        await repeat();
        const users = (await client.query("SELECT email,referral_code FROM users")).rows;
        const plan = await planImport(sqlite, {
          dataset, operatorId: operator.id, documentsDirectory: path.resolve(documentsDirectory), acceptLegacyPaid: flag("accept-legacy-paid-status"),
          existing: { emails: new Set(users.map((user) => user.email)), referralCodes: new Set(users.map((user) => user.referral_code).filter(Boolean)) }, scan: scanBytes,
        });

        for (const row of plan.rows.documents ?? []) row.values.storage_backend = store.kind;
        for (const table of quietTables) await client.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
        const mapping = [];
        for (const table of order) {
          for (const row of plan.rows[table] ?? []) {
            const columns = Object.keys(row.values);
            const result = await client.query(
              `INSERT INTO ${table}(${columns.join(",")}) VALUES(${columns.map((_, index) => `$${index + 1}`).join(",")})${table === "audit_logs" ? " RETURNING id" : ""}`,
              columns.map((column) => row.values[column]));
            const targetId = result.rows[0]?.id ?? row.values.id ?? row.values.user_id;
            mapping.push([row.sourceTable === "return_reviews" ? "documents.quality_review" : row.sourceTable, row.legacyId, String(targetId)]);
          }
        }
        for (const table of quietTables) await client.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);

        const reconciliation = await reconcile(client, plan, mapping);
        if (!dryRun) {
          const installation = (await client.query("SELECT id FROM storage_installation")).rows[0].id;
          for (const file of plan.files) {
            // A killed run can leave an object with no database row. It is reused only if identical.
            if ((await store.put("documents", file.objectName, file.bytes, { installation })).created) created.push(file.objectName);
            const stored = await store.get("documents", file.objectName);
            if (!stored || sha256(stored) !== file.sha256) throw new Error("A stored document does not match its source after copying.");
          }
        }
        if (fingerprint(source) !== sourceHash) throw new Error("The source changed during the import.");

        const report = {
          dataset, mode: dryRun ? "dry-run" : "import", batchId: dryRun ? null : batchId, sourceSha256: sourceHash,
          sourceCounts: plan.sourceCounts,
          imported: Object.fromEntries(order.filter((table) => plan.rows[table]?.length).map((table) => [table, plan.rows[table].length])),
          excluded: plan.excluded, adjusted: plan.adjusted, intentionallyNotMigrated: plan.notMigrated,
          excludedProfileCopies: plan.legacyProfileCopies,
          documents: { files: plan.files.length, bytes: plan.files.reduce((sum, file) => sum + file.byteSize, 0), rescanned: plan.files.length },
          reconciliation,
        };
        if (dryRun) {
          await client.query("ROLLBACK");
        } else {
          await client.query(`INSERT INTO import_batches(id,dataset,source_sha256,status,operator_id,report) VALUES($1,$2,$3,'completed',$4,$5)`,
            [batchId, dataset, sourceHash, operator.id, JSON.stringify(report)]);
          for (const [table, legacyId, targetId] of mapping) {
            await client.query("INSERT INTO import_id_map(batch_id,source_table,legacy_id,target_id) VALUES($1,$2,$3,$4)", [batchId, table, legacyId, targetId]);
          }
          await client.query("INSERT INTO audit_logs(actor_id,action,target_id) VALUES($1,'data.imported',$2)", [operator.id, batchId]);
          committing = true;
          await client.query("COMMIT");
        }
        return report;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        // A commit whose outcome is unknown keeps its files; reconciliation reports any that are unused.
        const uncertain = committing && !(error.severity && !/^(08|57|40003)/.test(error.code ?? ""));
        if (!uncertain) for (const name of created) await store.delete("documents", name).catch(() => {});
        if (!dryRun) {
          await client.query(`INSERT INTO import_batches(id,dataset,source_sha256,status,operator_id,report) VALUES($1,$2,$3,'failed',$4,$5)`,
            [batchId, dataset, sourceHash, operator.id, JSON.stringify({ error: error.message })]).catch(() => {});
        }
        throw error;
      }
    } finally {
      sqlite.close();
    }
  } finally {
    await client?.end();
    fs.rmSync(snapshot, { recursive: true, force: true });
  }
}

/** Compares what is now in PostgreSQL with what the source says. Any difference stops the import. */
async function reconcile(client, plan, mapping) {
  const fail = (message) => { throw new Error(`Reconciliation failed: ${message}`); };
  for (const [table, rows] of Object.entries(plan.rows)) {
    const column = table === "profiles" ? "user_id" : "id";
    if (table === "notification_preferences") continue;
    const ids = table === "audit_logs" ? mapping.filter(([source]) => source === "audit_logs").map((item) => item[2])
      : rows.map((row) => row.values[column]);
    const found = (await client.query(`SELECT count(*)::int AS total FROM ${table} WHERE ${column}::text=ANY($1::text[])`, [ids])).rows[0].total;
    if (found !== rows.length) fail(`${table} has ${found} of ${rows.length} records.`);
  }
  const sum = async (sql, id) => Number((await client.query(sql, [id])).rows[0].total);
  const invoices = [];
  for (const [customerId, expected] of plan.invoiceBalances) {
    const actual = await sum(`SELECT COALESCE(sum(e.amount_cents),0) AS total FROM invoice_entries e JOIN invoices i ON i.id=e.invoice_id WHERE i.customer_id=$1`, customerId);
    if (actual !== expected) fail(`invoice balance of customer ${customerId} is ${actual} cents, source says ${expected}.`);
    invoices.push({ customerId, sourceCents: expected, postgresCents: actual });
  }
  const credit = [];
  for (const [userId, expected] of plan.creditBalances) {
    const actual = await sum("SELECT COALESCE(sum(amount_cents),0) AS total FROM referral_ledger WHERE user_id=$1", userId);
    if (actual !== expected) fail(`referral balance of ${userId} is ${actual} cents, source says ${expected}.`);
    credit.push({ userId, sourceCents: expected, postgresCents: actual });
  }
  return { recordCounts: "matched", invoiceBalances: invoices, referralBalances: credit };
}

try {
  const report = await main();
  const output = JSON.stringify(report, null, 2);
  const file = argument("report");
  if (file) fs.writeFileSync(file, `${output}\n`);
  console.log(output);
} catch (error) {
  console.error(`Import failed; nothing was imported. ${error.message}`);
  process.exitCode = 1;
}
