// Copies the documents of synthetic PostgreSQL records from local files into object storage.
// Source files are only read. A record moves only after its object has been verified.
//
//   node --env-file=.env.local scripts/transfer-documents.mjs [--source <private-documents-postgres dir>]
//     [--dry-run] [--test] [--report <file>]
import fs from "node:fs";
import path from "node:path";
import { scanAndPromote, sha256 } from "../lib/document-lifecycle.mjs";
import { scanBytes } from "../lib/scanner.mjs";
import { argument, connectLocalAdmin } from "./local-database.mjs";
import { maintenanceStorage } from "./storage.mjs";

const dryRun = process.argv.includes("--dry-run");
const { root, store } = maintenanceStorage();
if (store.kind !== "s3") throw new Error("Set DOCUMENT_STORAGE=s3 to transfer documents into object storage.");
const source = path.join(path.resolve(argument("source") ?? root), "objects");

const client = await connectLocalAdmin();
try {
  await store.check();
  // One transfer at a time.
  if (!(await client.query("SELECT pg_try_advisory_lock(hashtextextended('protaxfiler:transfer',0)) AS ok")).rows[0].ok) {
    throw new Error("Another transfer is running.");
  }
  const installation = (await client.query("SELECT id FROM storage_installation")).rows[0].id;
  const records = (await client.query(`SELECT d.id,d.object_name,d.sha256,d.byte_size,d.storage_backend,u.email,
      (d.customer_id=a.customer_id AND d.tax_year=a.tax_year) AS consistent
    FROM documents d JOIN applications a ON a.id=d.application_id JOIN users u ON u.id=d.customer_id
    ORDER BY d.application_id,d.category,d.version_number,d.id`)).rows;
  const report = { mode: dryRun ? "dry-run" : "transfer", records: records.length, transferred: [], alreadyTransferred: [], refused: [] };
  const refuse = (record, reason) => report.refused.push({ documentId: record.id, reason });

  for (const record of records) {
    const matches = (bytes) => bytes && bytes.length === record.byte_size && sha256(bytes) === record.sha256;
    if (record.storage_backend === "s3") {
      if (matches(await store.get("documents", record.object_name))) report.alreadyTransferred.push(record.id);
      else refuse(record, "Recorded as transferred, but the object is missing or does not match.");
      continue;
    }
    if (!record.email.endsWith(".test")) { refuse(record, "The owner is not a synthetic .test account."); continue; }
    if (!record.consistent) { refuse(record, "Owner or tax year does not match the application."); continue; }
    const file = path.join(source, record.object_name);
    if (!/^[0-9a-f-]{36}\.blob$/i.test(record.object_name) || !fs.existsSync(file) || !fs.lstatSync(file).isFile()) {
      refuse(record, "The source file is missing."); continue;
    }
    const bytes = fs.readFileSync(file);
    if (!matches(bytes)) { refuse(record, "The source file does not match its recorded size and SHA-256."); continue; }
    // Every file is scanned again; the earlier result is not carried over.
    const result = dryRun ? await scanBytes(bytes) : await scanAndPromote(store, record.object_name, bytes, { installation });
    if (result.verdict !== "clean") {
      refuse(record, result.verdict === "infected" ? "The malware scanner detected a threat." : "No clean result: the scanner is unavailable.");
      continue;
    }
    if (!dryRun) {
      // A failure here leaves a verified object that the next run reuses; nothing is deleted.
      await client.query("BEGIN");
      try {
        await client.query("UPDATE documents SET storage_backend='s3',scan_engine=$2 WHERE id=$1 AND storage_backend='filesystem'", [record.id, result.engine]);
        await client.query("INSERT INTO audit_logs(actor_id,action,target_id) VALUES(NULL,'document.storage_transferred',$1)", [record.id]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      }
    }
    report.transferred.push(record.id);
  }
  const output = JSON.stringify(report, null, 2);
  if (argument("report")) fs.writeFileSync(argument("report"), `${output}\n`);
  console.log(output);
  if (report.refused.length) process.exitCode = 1;
} finally {
  await client.end();
}
