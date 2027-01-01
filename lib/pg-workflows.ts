import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { Actor } from "@/lib/auth";
import { confirmFilingInformation, getFilingInformation } from "@/lib/pg-filing-information";
import { getPostgresBusinessResource, invoicesFor, isBusinessAction, isBusinessResource, postPostgresBusinessAction } from "@/lib/pg-business";
import { getPostgresFilingResource, isFilingAction, isFilingResource, postPostgresFilingAction } from "@/lib/pg-filings";
import { getPostgresStaffWorkflow, isStaffAdministrationAction, postPostgresStaffAdministration, unsupported } from "@/lib/pg-staff";
import { withPgActor } from "@/lib/postgres";
import { mergeProfile } from "@/lib/profile";

export async function getPostgresWorkflow(actor: Actor, request: NextRequest): Promise<NextResponse> {
  const resource = request.nextUrl.searchParams.get("resource");
  try {
    if (resource === "filing-information") return await getFilingInformation(actor, request.nextUrl.searchParams.get("applicationId"));
    if (isFilingResource(resource)) return await getPostgresFilingResource(actor, resource, request);
    if (isBusinessResource(resource)) return await getPostgresBusinessResource(actor, resource, request);
    if (actor.role !== "customer" || resource === "staff" || resource === "customers" || resource === "queue") {
      return await getPostgresStaffWorkflow(actor, resource, request);
    }
    if (resource === "profile") {
      const profile = await withPgActor(actor.id, async (client) => {
        const result = await client.query("SELECT data_json::text AS data_json,updated_at FROM profiles WHERE user_id=$1", [actor.id]);
        return result.rows[0] ?? null;
      });
      return NextResponse.json({ profile, account: { name: actor.name, email: actor.email } });
    }
    if (resource === "filings") {
      const data = await withPgActor(actor.id, async (client) => {
        const filings = await client.query(`SELECT id,tax_year,filing_type,filing_scope,status,progress,
          questionnaire_json::text AS questionnaire_json,submitted_at,created_at,updated_at FROM applications
          WHERE customer_id=$1 ORDER BY tax_year DESC,created_at DESC`, [actor.id]);
        const household = await client.query(`SELECT h.id,h.application_id,h.member_type,h.first_name,h.last_name,
          h.relationship,h.tax_year,h.details_json::text AS details_json
          FROM application_household h JOIN applications a ON a.id=h.application_id
          WHERE a.customer_id=$1 ORDER BY h.application_id,h.member_type,h.created_at`, [actor.id]);
        const events = await client.query(`SELECT e.id,e.application_id,e.event_type,e.from_status,e.to_status,e.created_at
          FROM application_events e JOIN applications a ON a.id=e.application_id
          WHERE a.customer_id=$1 ORDER BY e.created_at DESC LIMIT 300`, [actor.id]);
        return { filings: filings.rows, household: household.rows, events: events.rows, invoices: await invoicesFor(client, actor.id) };
      });
      return NextResponse.json(data);
    }
    if (resource === "application") {
      const applicationId = request.nextUrl.searchParams.get("applicationId");
      if (!applicationId) return NextResponse.json({ error: "Filing not found." }, { status: 404 });
      const data = await withPgActor(actor.id, async (client) => {
        const application = await client.query(`SELECT id,customer_id,tax_year,filing_type,filing_scope,status,progress,
          questionnaire_json::text AS questionnaire_json,submitted_at,
          assigned_reviewer_id FROM applications WHERE id=$1`, [applicationId]);
        if (!application.rowCount) return null;
        const household = await client.query(`SELECT member_type,first_name,last_name,relationship,details_json::text AS details_json
          FROM application_household WHERE application_id=$1 ORDER BY member_type,created_at`, [applicationId]);
        const events = await client.query(`SELECT event_type,from_status,to_status,'{}' AS details_json,created_at
          FROM application_events WHERE application_id=$1 ORDER BY created_at DESC LIMIT 100`, [applicationId]);
        return { application: application.rows[0], household: household.rows, events: events.rows };
      });
      return data
        ? NextResponse.json(data)
        : NextResponse.json({ error: "Filing not found or not assigned to you." }, { status: 404 });
    }
    return unsupported();
  } catch (error) {
    console.error("PostgreSQL workflow read failed", {
      resource,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ error: "PostgreSQL workflow query failed." }, { status: 503 });
  }
}

export async function postPostgresWorkflow(
  actor: Actor, raw: unknown, origin: string, sessionHash: string | null = null
): Promise<NextResponse> {
  const parsed = z.object({
    action: z.string(),
    data: z.record(z.string(), z.unknown()),
  }).safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid workflow request." }, { status: 400 });
  const { action, data } = parsed.data;
  if (isStaffAdministrationAction(action)) return postPostgresStaffAdministration(actor, action, data, origin);
  if (isFilingAction(action)) return postPostgresFilingAction(actor, action, data);
  if (isBusinessAction(action)) return postPostgresBusinessAction(actor, action, data, origin, sessionHash);
  if (action === "document.upload") return NextResponse.json({ error: "Upload files through /api/documents." }, { status: 400 });
  if (action === "referral.redeem") {
    // Credit is only spendable against a specific invoice, so the ledger entry and the balance move together.
    return NextResponse.json({ error: "Apply referral credit to a specific invoice from the billing page (invoice.redeem-credit)." }, { status: 410 });
  }
  if (actor.role !== "customer") return unsupported();
  if (action === "filing.confirm-information") return confirmFilingInformation(actor, data);
  try {
    if (action === "profile.update") {
      const rejection = await withPgActor(actor.id, async (client) => {
        // The account row lock serialises two saves of the same profile.
        const account = await client.query<{ name: string }>("SELECT name FROM users WHERE id=$1 FOR UPDATE", [actor.id]);
        const current = await client.query<{ data_json: Record<string, unknown> }>("SELECT data_json FROM profiles WHERE user_id=$1", [actor.id]);
        const merged = mergeProfile(current.rows[0]?.data_json ?? {}, data, { name: account.rows[0].name, email: actor.email });
        if ("error" in merged) return merged;
        await client.query("UPDATE users SET name=$1 WHERE id=$2", [merged.name, actor.id]);
        await client.query(`INSERT INTO profiles(user_id,data_json) VALUES($1,$2::jsonb)
          ON CONFLICT(user_id) DO UPDATE SET data_json=EXCLUDED.data_json,updated_at=now()`, [actor.id, JSON.stringify(merged.profile)]);
        await audit(client, actor.id, "profile.updated", actor.id);
        return null;
      });
      return rejection
        ? NextResponse.json({ error: rejection.error }, { status: rejection.status })
        : NextResponse.json({ ok: true, message: "Profile saved." });
    }
    if (action === "filing.create") {
      const taxYear = Number(data.taxYear);
      const filingType = text(data, "filingType", 40);
      const filingScope = text(data, "filingScope", 40);
      if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100 ||
          !["Original return", "Amended return", "Prior-year return"].includes(filingType ?? "") ||
          !["Federal", "State", "Federal and state"].includes(filingScope ?? "")) {
        return NextResponse.json({ error: "Choose a valid tax year, filing type, and filing scope." }, { status: 400 });
      }
      const id = randomUUID();
      try {
        await withPgActor(actor.id, async (client) => {
          await client.query("SELECT app_create_customer_application($1,$2,$3,$4)", [id, taxYear, filingType, filingScope]);
        });
      } catch (error) {
        if (isUniqueViolation(error)) return NextResponse.json({ error: "A filing of this type already exists for that tax year." }, { status: 409 });
        throw error;
      }
      return NextResponse.json({ ok: true, filingId: id, message: "Filing workspace created." }, { status: 201 });
    }
    if (action === "questionnaire.save") {
      const filingId = text(data, "filingId", 64);
      const answers = data.answers;
      if (!filingId) return NextResponse.json({ error: "Create a filing before saving questionnaire answers." }, { status: 404 });
      if (!answers || typeof answers !== "object" || Array.isArray(answers) || JSON.stringify(answers).length > 20_000) {
        return NextResponse.json({ error: "Questionnaire answers must be a valid object under 20 KB." }, { status: 400 });
      }
      const household = z.object({
        spouse: z.object({ firstName: z.string().trim().max(80), lastName: z.string().trim().max(80), relationship: z.literal("spouse") }).nullable(),
        dependents: z.array(z.object({
          firstName: z.string().trim().min(1).max(80),
          lastName: z.string().trim().min(1).max(80),
          relationship: z.enum(["child", "parent", "other"]),
          details: z.string().max(300).optional().default(""),
        })).max(20),
      }).safeParse(data.household ?? { spouse: null, dependents: [] });
      if (!household.success) return NextResponse.json({ error: "Check spouse and dependent names and relationships." }, { status: 400 });
      if (household.data.spouse && Boolean(household.data.spouse.firstName) !== Boolean(household.data.spouse.lastName)) {
        return NextResponse.json({ error: "Enter both spouse names or leave both blank." }, { status: 400 });
      }
      const saved = await withPgActor(actor.id, async (client) => {
        const result = await client.query<{ saved: boolean }>(
          "SELECT app_save_customer_questionnaire($1,$2::jsonb,$3::jsonb) AS saved",
          [filingId, JSON.stringify(answers), JSON.stringify(household.data)],
        );
        return result.rows[0]?.saved === true;
      });
      return saved
        ? NextResponse.json({ ok: true, message: "Questionnaire answers saved." })
        : NextResponse.json({ error: "Questionnaire cannot be changed for this filing status." }, { status: 409 });
    }
    return unsupported();
  } catch (error) {
    console.error("PostgreSQL workflow write failed", {
      action,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ error: "PostgreSQL workflow update failed." }, { status: 503 });
  }
}

function text(data: Record<string, unknown>, key: string, maxLength: number): string | null {
  const value = data[key];
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLength ? value.trim() : null;
}

async function audit(client: import("pg").PoolClient, actorId: string, action: string, targetId: string, details: Record<string, unknown> = {}) {
  await client.query("SELECT set_config('app.user_id',$1,true)", [actorId]);
  await client.query("SELECT app_write_audit($1,$2,$3::jsonb)", [action, targetId, JSON.stringify(details)]);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}
