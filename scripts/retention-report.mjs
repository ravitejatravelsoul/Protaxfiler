// Dry-run retention report. It only reads; there is no delete option.
//
//   node --env-file=.env.local scripts/retention-report.mjs --policy <file> [--as-of <date>]
//     [--backups <directory> --key-file <file>] [--database <name>] [--test] [--report <file>]
import fs from "node:fs";
import path from "node:path";
import { argument } from "./local-database.mjs";
import { loadKeys } from "./recovery/keys.mjs";
import { connect, localAdminUrl, openBackup, RecoveryError } from "./recovery/lib.mjs";
import { eligibility, eligibleBackups, validatePolicy } from "./recovery/retention.mjs";

try {
  const file = argument("policy");
  if (!file) throw new RecoveryError("--policy <file> is required.");
  const policy = validatePolicy(JSON.parse(fs.readFileSync(file, "utf8")));
  const asOf = argument("as-of") ? new Date(argument("as-of")) : new Date();
  if (Number.isNaN(asOf.getTime())) throw new RecoveryError("--as-of is not a date.");
  const client = await connect(localAdminUrl(argument("database")));
  let report;
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    report = await eligibility(client, policy, asOf);
    await client.query("ROLLBACK");
  } finally {
    await client.end();
  }
  const backups = [];
  const unreadable = [];
  const directory = argument("backups");
  if (directory) {
    const keys = loadKeys({ keyring: argument("keyring"), keyFile: argument("key-file") }, path.resolve(directory));
    for (const item of fs.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
      try {
        const { manifest } = await openBackup(path.join(directory, item.name), keys);
        backups.push({ backupId: manifest.backupId, createdAt: manifest.createdAt, documentIds: manifest.documents.map((entry) => entry.id) });
      } catch {
        unreadable.push(item.name);
      }
    }
  }
  const output = JSON.stringify({
    mode: "dry-run", deleted: 0, approved: false,
    notice: policy.approvedBy ? "A name is recorded as approver, but automatic deletion does not exist." : "Retention periods are not approved. Nothing may be deleted on the strength of this report.",
    asOf: asOf.toISOString(), policy, filingRecords: report.filingRecords, documents: report.documents, retained: report.retained,
    documentsUnderHold: report.heldDocuments.length, backups: eligibleBackups(backups, policy, report, asOf), unreadableBackups: unreadable,
  }, null, 2);
  if (argument("report")) fs.writeFileSync(argument("report"), `${output}\n`);
  console.log(output);
} catch (error) {
  console.error(error instanceof RecoveryError ? error.message : `Retention report failed: ${error.code ?? error.name}`);
  process.exitCode = 1;
}
