// Dry run only: lists failed backup attempts and expired backups. Nothing is deleted, and
// there is no code here that could.
//
//   node --env-file=.env.local scripts/cleanup-report.mjs --config <schedule file> --policy <retention file> [--report <file>]
import fs from "node:fs";
import path from "node:path";
import { argument } from "./local-database.mjs";
import { capacity, directoryBytes } from "./operations/capacity.mjs";
import { readSchedule } from "./operations/config.mjs";
import { loadKeys } from "./recovery/keys.mjs";
import { connect, databaseRoleUrl, openBackup, RecoveryError } from "./recovery/lib.mjs";
import { eligibility, eligibleBackups, validatePolicy } from "./recovery/retention.mjs";

try {
  const config = readSchedule(argument("config"));
  const file = argument("policy");
  if (!file) throw new RecoveryError("--policy <file> is required.");
  const policy = validatePolicy(JSON.parse(fs.readFileSync(file, "utf8")));
  const asOf = new Date();
  const client = await connect(databaseRoleUrl("backup", argument("database")));
  let holds;
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    holds = await eligibility(client, policy, asOf);
    await client.query("ROLLBACK");
  } finally {
    await client.end();
  }
  const destinations = [];
  for (const [name, directory] of [["primary", config.outputDirectory], ["secondary", config.secondaryDirectory]]) {
    if (!directory || !fs.existsSync(directory)) continue;
    const failedAttempts = [];
    const complete = [];
    const unreadable = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).filter((item) => item.isDirectory())) {
      const location = path.join(directory, entry.name);
      const bytes = directoryBytes(location);
      if (entry.name.endsWith(".partial")) {
        const modified = fs.statSync(location).mtime;
        // A very recent one may still be being written.
        failedAttempts.push({ name: entry.name, bytes, modified: modified.toISOString(), possiblyInProgress: asOf - modified < 3_600_000 });
        continue;
      }
      try {
        const { manifest } = await openBackup(location, loadKeys({ keyring: config.keyring }, location));
        complete.push({ backupId: manifest.backupId, createdAt: manifest.createdAt, documentIds: manifest.documents.map((item) => item.id), bytes });
      } catch {
        unreadable.push({ name: entry.name, bytes });
      }
    }
    const assessed = eligibleBackups(complete, policy, holds, asOf)
      .map((item) => ({ ...item, bytes: complete.find((backup) => backup.backupId === item.backup).bytes }));
    // The newest backup is never a candidate, whatever its age.
    const newest = [...assessed].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.backup;
    for (const item of assessed) if (item.backup === newest) item.eligible = false;
    const { usedBytes, freeBytes, warnings, blocked } = capacity(directory, config);
    destinations.push({
      destination: name, usedBytes, freeBytes, warnings: [...warnings, ...blocked],
      failedAttempts, backups: assessed, unreadable,
      reclaimableBytes: assessed.filter((item) => item.eligible).reduce((sum, item) => sum + item.bytes, 0)
        + failedAttempts.filter((item) => !item.possiblyInProgress).reduce((sum, item) => sum + item.bytes, 0),
    });
  }
  const output = JSON.stringify({
    mode: "dry-run", deleted: 0, approved: false,
    notice: "Nothing was deleted. Removing any of these needs the owner's approval and is done by hand.",
    asOf: asOf.toISOString(), backupDays: policy.backupDays, destinations,
  }, null, 2);
  if (argument("report")) fs.writeFileSync(argument("report"), `${output}\n`);
  console.log(output);
} catch (error) {
  console.error(error instanceof RecoveryError ? error.message : `Cleanup report failed: ${error.code ?? error.name}`);
  process.exitCode = 1;
}
