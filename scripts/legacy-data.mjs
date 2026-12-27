// Inventory and controlled removal of old profile copies.
//
//   node --env-file=.env.local scripts/legacy-data.mjs inventory [--backups <dir> --keyring <file>] [--plan <file>]
//   node --env-file=.env.local scripts/legacy-data.mjs remove --plan <file> --approved-by <name> --confirm <phrase>
// Add --database <name> and --test as needed. The inventory is read-only.
//
// Removal outside a synthetic test database also needs
// PROTAXFILER_ALLOW_LEGACY_REMOVAL=<database name>, set by the person authorising it.
import fs from "node:fs";
import path from "node:path";
import { argument } from "./local-database.mjs";
import { loadKeys } from "./recovery/keys.mjs";
import { applyRemoval, confirmationPhrase, legacyPlan } from "./recovery/legacy.mjs";
import { connect, databaseName, localAdminUrl, openBackup, RecoveryError } from "./recovery/lib.mjs";

const synthetic = /^protaxfiler_(synthetic|import_test)_[a-z0-9_]+$/;
const command = process.argv[2];

/** What each backup's manifest says it holds. Older backups did not record it. */
async function backupArtifacts(directory) {
  const found = [];
  for (const item of fs.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    // A failed or interrupted attempt is not a backup, but may hold an encrypted database dump.
    if (item.name.endsWith(".partial")) {
      found.push({ backup: item.name, incomplete: true, profileCopies: "unknown: incomplete attempt that may hold copies" });
      continue;
    }
    try {
      const location = path.join(directory, item.name);
      const { manifest } = await openBackup(location, loadKeys({ keyring: argument("keyring"), keyFile: argument("key-file") }, location));
      found.push({
        backup: manifest.backupId, createdAt: manifest.createdAt, sourceDatabase: manifest.sourceDatabase,
        profileCopies: manifest.legacyProfileCopies ?? "unknown: restore it in isolation to count",
      });
    } catch {
      found.push({ backup: item.name, profileCopies: "unknown: it could not be opened" });
    }
  }
  return found;
}

try {
  const url = localAdminUrl(argument("database"));
  const database = databaseName(url);
  const client = await connect(url);
  try {
    if (command === "inventory") {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const plan = await legacyPlan(client, database);
      await client.query("ROLLBACK");
      if (argument("plan")) fs.writeFileSync(argument("plan"), `${JSON.stringify(plan, null, 2)}\n`);
      const backups = argument("backups") ? await backupArtifacts(path.resolve(argument("backups"))) : "not examined";
      console.log(JSON.stringify({
        mode: "dry-run", removed: 0, database, affected: plan.affected, eligible: plan.eligible.length, retained: plan.retained,
        fieldsPresent: plan.fieldsPresent, confirmation: confirmationPhrase(plan), backups,
      }, null, 2));
    } else if (command === "remove") {
      const file = argument("plan");
      const approvedBy = argument("approved-by")?.trim();
      if (!file || !approvedBy) throw new RecoveryError("--plan <file> and --approved-by <name> are required.");
      const plan = JSON.parse(fs.readFileSync(file, "utf8"));
      if (plan.database !== database) throw new RecoveryError("The plan was made for a different database.");
      if (argument("confirm") !== confirmationPhrase(plan)) throw new RecoveryError("--confirm does not match this plan. Nothing was removed.");
      if (!synthetic.test(database) && process.env.PROTAXFILER_ALLOW_LEGACY_REMOVAL !== database) {
        throw new RecoveryError(`Removal from ${database} is not authorised. Nothing was removed.`);
      }
      console.log(JSON.stringify({ mode: "removal", database, ...await applyRemoval(client, plan, { approvedBy }) }, null, 2));
    } else throw new RecoveryError("Use: inventory | remove.");
  } finally {
    await client.end();
  }
} catch (error) {
  console.error(error instanceof RecoveryError ? error.message : `Legacy data command failed: ${error.code ?? error.name}`);
  process.exitCode = 1;
}
