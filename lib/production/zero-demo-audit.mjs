export const seededPublicContent = [
  ["Individual and family returns", "Organize federal and state filing information, income documents, and dependent details."],
  ["Self-employed and contractors", "Collect business income and expense information for professional review."],
  ["Small business", "Keep business tax preparation tasks and supporting documents organized."],
  ["Prior-year and amended returns", "Keep each tax year and return type in its own filing workspace."],
  ["Tax consultation", "Use secure portal messaging to coordinate questions with your tax professional."],
  ["Can I save and return later?", "Local demo profiles, filings, questionnaires, messages, support cases and inquiries are saved to the local database."],
  ["Are tax documents uploaded in this demo?", "Synthetic PDF, JPEG or PNG files can be uploaded locally and must pass antivirus scanning before release. Production uploads remain disabled."],
  ["Does this calculate my refund?", "No. This prototype does not calculate refunds, tax liability, or filing eligibility."],
  ["Is this ready for real tax information?", "No. Use fictional data only. Production security and legal reviews are still required."],
];

const metadataTables = new Set([
  "schema_migrations",
  "company_settings",
  "storage_installation",
  "deployment_policy",
  "production_initialization",
]);

const quote = (name) => `"${name.replaceAll('"', '""')}"`;

/** @param {{query: (sql: string, values?: unknown[]) => Promise<{rows: Array<Record<string, unknown>>}>}} client */
export async function publicTableCounts(client) {
  const tables = await client.query(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema='public' AND table_type='BASE TABLE'
    ORDER BY table_name
  `);
  const counts = [];
  for (const { table_name: table } of tables.rows) {
    const result = await client.query(`SELECT count(*)::text AS count FROM public.${quote(String(table))}`);
    counts.push({ table: String(table), count: Number(result.rows[0]?.count ?? 0) });
  }
  return counts;
}

/**
 * @param {Array<{table: string, count: number}>} counts
 * @param {{allowNonEmpty?: string[]}} [options]
 */
export function freshDataFindings(counts, options = {}) {
  const allowed = new Set([...metadataTables, ...(options.allowNonEmpty ?? [])]);
  return counts.filter(({ table, count }) => count > 0 && !allowed.has(table));
}

const syntheticIdentity = /(?:^|[._+ -])(demo|test|testing|sample|synthetic|fixture|fake|dummy|example|placeholder)(?=$|[._+ -])/i;

/** Values used to provision the first administrator must not be demo or fixture credentials. */
export function bootstrapAdminProblems({ email, name, password }) {
  const problems = [];
  const normalizedEmail = String(email ?? "").trim().toLowerCase();
  const emailParts = normalizedEmail.split("@");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalizedEmail)
    || /@(example\.(com|org|net)|protaxfiler\.test|test|invalid|localhost)$/i.test(normalizedEmail)) {
    problems.push("BOOTSTRAP_ADMIN_EMAIL must be a real, owner-authorized address, not a reserved test address.");
  } else if (syntheticIdentity.test(emailParts[0]) || syntheticIdentity.test(emailParts[1])) {
    problems.push("BOOTSTRAP_ADMIN_EMAIL must not identify a demo, test or fixture account.");
  }
  const normalizedName = String(name ?? "").trim();
  if (normalizedName.length < 2 || normalizedName.length > 160) {
    problems.push("BOOTSTRAP_ADMIN_NAME must be the authorized administrator's name.");
  } else if (syntheticIdentity.test(normalizedName)) {
    problems.push("BOOTSTRAP_ADMIN_NAME must not identify a demo, test or fixture account.");
  }
  const normalizedPassword = String(password ?? "");
  if (normalizedPassword.length < 20) {
    problems.push("BOOTSTRAP_ADMIN_PASSWORD must contain at least 20 characters.");
  } else if (syntheticIdentity.test(normalizedPassword) || /password|changeme|changeit|replace|letmein/i.test(normalizedPassword)) {
    problems.push("BOOTSTRAP_ADMIN_PASSWORD must not be a demo, test or placeholder credential.");
  }
  return problems;
}
