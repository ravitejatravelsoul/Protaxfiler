// Compares document records with the configured storage (filesystem or object storage).
// Reports by default and changes nothing. --delete removes unreferenced files only.
// Usage: node --env-file=.env.local scripts/reconcile-documents.mjs [--test] [--delete] [--min-age-minutes N] [--report <file>]
import fs from "node:fs";
import { sha256 } from "../lib/document-lifecycle.mjs";
import { argument, connectLocalAdmin } from "./local-database.mjs";
import { connect, databaseRoleUrl } from "./recovery/lib.mjs";
import { maintenanceStorage } from "./storage.mjs";

const remove = process.argv.includes("--delete");
// Recent objects may belong to an upload that has not committed yet.
const minimumAge = argument("min-age-minutes") === undefined ? 15 : Number(argument("min-age-minutes"));
if (!Number.isFinite(minimumAge) || minimumAge < 0 || (minimumAge < 15 && !process.argv.includes("--test"))) {
  throw new Error("--min-age-minutes may only be lowered below 15 with --test.");
}

const { store } = maintenanceStorage();
let reader;
let writer;
try {
  if (remove) {
    reader = await connectLocalAdmin();
    writer = reader;
  } else {
    reader = await connect(databaseRoleUrl("backup"));
    try {
      writer = await connect(databaseRoleUrl("operations"));
    } catch (error) {
      await reader.end();
      reader = undefined;
      throw error;
    }
  }
  await store.check();
  const installation = (await reader.query("SELECT id FROM storage_installation")).rows[0].id;
  const records = (await reader.query("SELECT id,object_name,sha256,byte_size,storage_backend FROM documents")).rows;
  const referenced = new Set(records.map((row) => row.object_name));
  const report = { adapter: store.kind, records: records.length, onOtherAdapter: 0, verified: 0, missing: [], corrupted: [],
    unreferenced: [], tooRecent: [], otherDatabase: [], removed: [] };

  for (const record of records) {
    if (record.storage_backend !== store.kind) { report.onOtherAdapter += 1; continue; }
    const bytes = await store.get("documents", record.object_name);
    if (!bytes) report.missing.push(record.id);
    else if (bytes.length !== record.byte_size || sha256(bytes) !== record.sha256) report.corrupted.push(record.id);
    else report.verified += 1;
  }

  for (const area of ["quarantine", "documents"]) {
    for (const object of await store.list(area)) {
      if (area === "documents" && referenced.has(object.key)) continue;
      const label = `${area}/${object.key}`;
      const metadata = await store.metadata(area, object.key);
      // Objects written for another database are never touched.
      if (metadata && metadata.installation !== installation) { report.otherDatabase.push(label); continue; }
      if (Date.now() - object.modified.getTime() < minimumAge * 60_000) { report.tooRecent.push(label); continue; }
      report.unreferenced.push(label);
      if (!remove) continue;
      // Looked up again immediately before removal: a record may have appeared meanwhile.
      if ((await reader.query("SELECT 1 FROM documents WHERE object_name=$1", [object.key])).rowCount && area === "documents") continue;
      await store.delete(area, object.key);
      await writer.query("INSERT INTO audit_logs(action,target_id) VALUES('document.storage_object_removed',$1)", [label]);
      report.removed.push(label);
    }
  }
  // The operations view shows the latest result: counts only, no names or contents. It passes
  // only when every record was read; records held by the other adapter were not.
  await writer.query("INSERT INTO operational_checks(kind,status,subject,summary) VALUES('document_reconciliation',$1,$2,$3::jsonb)",
    [report.missing.length + report.corrupted.length + report.onOtherAdapter ? "failed" : "passed", store.kind, JSON.stringify({
      records: report.records, verified: report.verified, notChecked: report.onOtherAdapter, missing: report.missing.length,
      corrupted: report.corrupted.length, unreferenced: report.unreferenced.length })]);
  const output = JSON.stringify({ mode: remove ? "cleanup" : "dry-run", ...report }, null, 2);
  if (argument("report")) fs.writeFileSync(argument("report"), `${output}\n`);
  console.log(output);
} finally {
  if (writer && writer !== reader) await writer.end();
  if (reader) await reader.end();
}
