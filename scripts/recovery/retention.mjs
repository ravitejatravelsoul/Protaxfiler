// Retention policy validation and eligibility. Nothing here deletes, and there is no
// code anywhere that acts on the result: approval of retention periods is the owner's.
import { RecoveryError } from "./lib.mjs";

/** Filings in these states are finished; every other state is an active case. */
export const closedStatuses = ["Customer Acknowledged Review", "Completed", "Cancelled"];

export function validatePolicy(policy) {
  const problems = [];
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new RecoveryError("The retention policy must be a JSON object.");
  const allowed = ["version", "note", "approvedBy", "filingRecordYears", "documentYears", "backupDays"];
  for (const name of Object.keys(policy)) if (!allowed.includes(name)) problems.push(`unknown setting ${name}`);
  if (policy.version !== 1) problems.push("version must be 1");
  for (const [name, maximum] of [["filingRecordYears", 100], ["documentYears", 100], ["backupDays", 36_500]]) {
    if (!Number.isInteger(policy[name]) || policy[name] < 1 || policy[name] > maximum) problems.push(`${name} must be a whole number from 1 to ${maximum}`);
  }
  if (policy.approvedBy !== null && policy.approvedBy !== undefined && typeof policy.approvedBy !== "string") problems.push("approvedBy must be a name or null");
  if (Number.isInteger(policy.documentYears) && Number.isInteger(policy.filingRecordYears) && policy.documentYears > policy.filingRecordYears) {
    problems.push("documentYears cannot be longer than filingRecordYears, because documents belong to filing records");
  }
  if (problems.length) throw new RecoveryError(`The retention policy is invalid: ${problems.join("; ")}.`);
  return policy;
}

const before = (date, years) => {
  const limit = new Date(date);
  limit.setUTCFullYear(limit.getUTCFullYear() - years);
  return limit;
};

/** Reads only; the caller runs it in a read-only transaction. */
export async function eligibility(client, policy, asOf) {
  const filings = (await client.query(`SELECT a.id,a.customer_id,a.tax_year,a.status,a.updated_at,
      EXISTS (SELECT 1 FROM legal_holds h WHERE h.released_at IS NULL AND h.customer_id=a.customer_id
        AND (h.application_id IS NULL OR h.application_id=a.id)) AS held
    FROM applications a ORDER BY a.id`)).rows;
  const documents = (await client.query("SELECT id,application_id FROM documents ORDER BY id")).rows;
  const report = { filingRecords: [], documents: [], retained: { activeCase: 0, legalHold: 0, withinPeriod: 0 } };
  const dueDocuments = new Set();
  const heldFilings = new Set();
  for (const filing of filings) {
    if (filing.held) { report.retained.legalHold += 1; heldFilings.add(filing.id); continue; }
    if (!closedStatuses.includes(filing.status)) { report.retained.activeCase += 1; continue; }
    if (filing.updated_at < before(asOf, policy.documentYears)) dueDocuments.add(filing.id);
    if (filing.updated_at < before(asOf, policy.filingRecordYears)) report.filingRecords.push({ id: filing.id, taxYear: filing.tax_year });
    else report.retained.withinPeriod += 1;
  }
  report.documents = documents.filter((item) => dueDocuments.has(item.application_id)).map((item) => item.id);
  report.heldDocuments = documents.filter((item) => heldFilings.has(item.application_id)).map((item) => item.id);
  return report;
}

/**
 * A backup is past its period by age alone, but one that still holds a document under
 * legal hold is reported as retained.
 */
export function eligibleBackups(backups, policy, report, asOf) {
  const held = new Set(report.heldDocuments);
  const eligibleDocuments = new Set(report.documents);
  return backups.map((backup) => {
    const expired = asOf.getTime() - Date.parse(backup.createdAt) > policy.backupDays * 86_400_000;
    const holds = backup.documentIds.filter((id) => held.has(id)).length;
    return {
      backup: backup.backupId, createdAt: backup.createdAt, expired,
      containsHeldDocuments: holds, containsEligibleDocuments: backup.documentIds.filter((id) => eligibleDocuments.has(id)).length,
      eligible: expired && holds === 0,
    };
  });
}
