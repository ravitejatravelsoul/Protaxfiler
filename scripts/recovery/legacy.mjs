// Old profile copies in applications.taxpayer_json (written before migration 0015).
// Planning only reads. Removal clears that one column for eligible filings, inside a
// transaction that is rolled back if anything else changed. Values are never reported.
import { RecoveryError } from "./errors.mjs";
import { sha256 } from "./lib.mjs";
import { closedStatuses } from "./retention.mjs";

/** Why a copy is kept, or null when it may be removed. */
function retention(row) {
  if (row.held) return "legalHold";
  // Until the customer confirms, the copy is what their confirmation form starts from.
  if (!row.confirmed && !closedStatuses.includes(row.status)) return "awaitingConfirmation";
  return null;
}

export async function legacyPlan(client, database) {
  const rows = (await client.query(`SELECT a.id,a.status,a.tax_year,md5(a.taxpayer_json::text) AS digest,
      ARRAY(SELECT jsonb_object_keys(a.taxpayer_json)) AS fields,
      EXISTS (SELECT 1 FROM filing_information f WHERE f.application_id=a.id) AS confirmed,
      EXISTS (SELECT 1 FROM legal_holds h WHERE h.released_at IS NULL AND h.customer_id=a.customer_id
        AND (h.application_id IS NULL OR h.application_id=a.id)) AS held
    FROM applications a WHERE a.taxpayer_json<>'{}'::jsonb ORDER BY a.id`)).rows;
  const eligible = rows.filter((row) => !retention(row));
  const fields = {};
  for (const row of rows) for (const name of row.fields) fields[name] = (fields[name] ?? 0) + 1;
  const retained = { legalHold: 0, awaitingConfirmation: 0 };
  for (const row of rows) if (retention(row)) retained[retention(row)] += 1;
  return {
    database,
    affected: rows.length,
    fieldsPresent: fields,
    retained,
    eligible: eligible.map((row) => row.id),
    // Covers which filings and what they held, so a plan cannot be applied to changed data.
    digest: sha256(`${database}\n${eligible.map((row) => `${row.id}:${row.digest}`).join("\n")}`),
  };
}

export const confirmationPhrase = (plan) => `REMOVE-${plan.eligible.length}-${plan.digest.slice(0, 12)}`;

/** Every table, with only the column being cleared left out of the comparison. */
async function everythingElse(client) {
  const tables = (await client.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' AND c.relname<>'audit_logs' ORDER BY 1`)).rows;
  const digests = {};
  for (const { relname } of tables) {
    const row = relname === "applications" ? "(to_jsonb(t)-'taxpayer_json')::text" : "t::text";
    digests[relname] = (await client.query(`SELECT count(*)::int AS rows,
      md5(COALESCE(string_agg(md5(${row}),'' ORDER BY md5(${row})),'')) AS digest FROM public."${relname}" t`)).rows[0];
  }
  return digests;
}

/** The caller has authorised exactly this plan. All or nothing. */
export async function applyRemoval(client, approved, { approvedBy }) {
  await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
  try {
    await client.query("LOCK TABLE applications, legal_holds, filing_information IN SHARE ROW EXCLUSIVE MODE");
    const current = await legacyPlan(client, approved.database);
    if (current.digest !== approved.digest) {
      throw new RecoveryError("The data or its holds changed since the plan was made. Run the inventory again.");
    }
    const before = await everythingElse(client);
    const cleared = await client.query("UPDATE applications SET taxpayer_json='{}'::jsonb WHERE id=ANY($1)", [current.eligible]);
    if (cleared.rowCount !== current.eligible.length) throw new RecoveryError("Not every planned filing could be updated.");
    for (const id of current.eligible) {
      await client.query("INSERT INTO audit_logs(action,target_id,details_json) VALUES('legacy_profile_copy.removed',$1,$2::jsonb)",
        [id, JSON.stringify({ approvedBy, plan: current.digest })]);
    }
    const after = await everythingElse(client);
    const changed = Object.keys(before).filter((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name]));
    if (changed.length) throw new RecoveryError(`Removal would also have changed ${changed.join(", ")}; nothing was removed.`);
    await client.query("COMMIT");
    return { removed: cleared.rowCount, historyIntact: true, tablesCompared: Object.keys(before).length };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
