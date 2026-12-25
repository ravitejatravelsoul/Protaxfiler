import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { Actor } from "@/lib/auth";
import { withPgActor } from "@/lib/postgres";

function unsupported(): NextResponse {
  return NextResponse.json({ error: "This workflow has not yet been migrated to PostgreSQL; no SQLite fallback is available." }, { status: 501 });
}

export async function getPostgresWorkflow(actor: Actor, request: NextRequest): Promise<NextResponse> {
  const resource = request.nextUrl.searchParams.get("resource");
  try {
    if (actor.role !== "customer") return unsupported();
    if (resource === "profile") {
      const profile = await withPgActor(actor.id, async (client) => {
        const result = await client.query("SELECT data_json::text AS data_json,updated_at FROM profiles WHERE user_id=$1", [actor.id]);
        return result.rows[0] ?? null;
      });
      return NextResponse.json({ profile });
    }
    if (resource === "filings") {
      const data = await withPgActor(actor.id, async (client) => {
        const filings = await client.query(`SELECT id,tax_year,filing_type,filing_scope,status,progress,
          questionnaire_json::text AS questionnaire_json,taxpayer_json::text AS taxpayer_json,
          submitted_at,created_at,updated_at FROM applications
          WHERE customer_id=$1 ORDER BY tax_year DESC,created_at DESC`, [actor.id]);
        const household = await client.query(`SELECT h.id,h.application_id,h.member_type,h.first_name,h.last_name,
          h.relationship,h.tax_year,h.details_json::text AS details_json
          FROM application_household h JOIN applications a ON a.id=h.application_id
          WHERE a.customer_id=$1 ORDER BY h.application_id,h.member_type,h.created_at`, [actor.id]);
        const events = await client.query(`SELECT e.id,e.application_id,e.event_type,e.from_status,e.to_status,e.created_at
          FROM application_events e JOIN applications a ON a.id=e.application_id
          WHERE a.customer_id=$1 ORDER BY e.created_at DESC LIMIT 300`, [actor.id]);
        return { filings: filings.rows, household: household.rows, events: events.rows, invoices: [] };
      });
      return NextResponse.json(data);
    }
    if (resource === "application") {
      const applicationId = request.nextUrl.searchParams.get("applicationId");
      if (!applicationId) return NextResponse.json({ error: "Filing not found." }, { status: 404 });
      const data = await withPgActor(actor.id, async (client) => {
        const application = await client.query(`SELECT id,customer_id,tax_year,filing_type,filing_scope,status,progress,
          questionnaire_json::text AS questionnaire_json,taxpayer_json::text AS taxpayer_json,submitted_at,
          assigned_reviewer_id FROM applications WHERE id=$1`, [applicationId]);
        if (!application.rowCount) return null;
        const household = await client.query(`SELECT member_type,first_name,last_name,relationship,details_json::text AS details_json
          FROM application_household WHERE application_id=$1 ORDER BY member_type,created_at`, [applicationId]);
        const events = await client.query(`SELECT event_type,from_status,to_status,details_json::text AS details_json,created_at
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

export async function postPostgresWorkflow(actor: Actor, raw: unknown): Promise<NextResponse> {
  const parsed = z.object({
    action: z.string(),
    data: z.record(z.string(), z.unknown()),
  }).safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid workflow request." }, { status: 400 });
  if (actor.role !== "customer") return unsupported();
  const { action, data } = parsed.data;
  try {
    if (action === "profile.update") {
      const firstName = text(data, "firstName", 80);
      const lastName = text(data, "lastName", 80);
      const email = text(data, "email", 254);
      if (!firstName || !lastName || !email || !z.string().email().safeParse(email).success) {
        return NextResponse.json({ error: "First name, last name, and a valid email are required." }, { status: 400 });
      }
      if (email.toLowerCase() !== actor.email.toLowerCase()) {
        return NextResponse.json({ error: "Email changes require a separate verified account-email flow." }, { status: 409 });
      }
      const profile = {
        firstName,
        lastName,
        email: actor.email,
        phone: text(data, "phone", 40) ?? "",
        occupation: text(data, "occupation", 120) ?? "",
        address: text(data, "address", 180) ?? "",
        city: text(data, "city", 100) ?? "",
        state: text(data, "state", 80) ?? "",
        postalCode: text(data, "postalCode", 20) ?? "",
      };
      await withPgActor(actor.id, async (client) => {
        await client.query("UPDATE users SET name=$1 WHERE id=$2", [`${firstName} ${lastName}`, actor.id]);
        await client.query(`INSERT INTO profiles(user_id,data_json) VALUES($1,$2::jsonb)
          ON CONFLICT(user_id) DO UPDATE SET data_json=EXCLUDED.data_json,updated_at=now()`, [actor.id, JSON.stringify(profile)]);
        await audit(client, actor.id, "profile.updated", actor.id);
      });
      return NextResponse.json({ ok: true, message: "Profile saved." });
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
          const profile = await client.query("SELECT data_json FROM profiles WHERE user_id=$1", [actor.id]);
          await client.query(`INSERT INTO applications
            (id,customer_id,tax_year,filing_type,filing_scope,status,progress,questionnaire_json,taxpayer_json)
            VALUES($1,$2,$3,$4,$5,'Draft',0,'{}'::jsonb,COALESCE($6::jsonb,'{}'::jsonb))`,
          [id, actor.id, taxYear, filingType, filingScope, profile.rows[0]?.data_json ? JSON.stringify(profile.rows[0].data_json) : null]);
          await client.query(`INSERT INTO application_events(id,application_id,actor_id,event_type,to_status,details_json)
            VALUES($1,$2,$3,'filing.created','Draft',$4::jsonb)`,
          [randomUUID(), id, actor.id, JSON.stringify({ taxYear })]);
          await audit(client, actor.id, "filing.created", id, { taxYear });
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
        const current = await client.query("SELECT status,tax_year FROM applications WHERE id=$1 AND customer_id=$2 FOR UPDATE", [filingId, actor.id]);
        const filing = current.rows[0] as { status: string; tax_year: number } | undefined;
        if (!filing || !["Draft", "In Progress", "Awaiting Customer Documents"].includes(filing.status)) return false;
        const nextStatus = filing.status === "Draft" ? "In Progress" : filing.status;
        await client.query(`UPDATE applications SET questionnaire_json=$1::jsonb,status=$2,
          progress=GREATEST(progress,40),updated_at=now() WHERE id=$3 AND customer_id=$4`,
        [JSON.stringify(answers), nextStatus, filingId, actor.id]);
        await client.query("DELETE FROM application_household WHERE application_id=$1", [filingId]);
        const spouse = household.data.spouse;
        if (spouse && (spouse.firstName || spouse.lastName)) {
          await client.query(`INSERT INTO application_household
            (id,application_id,tax_year,member_type,first_name,last_name,relationship,details_json)
            VALUES($1,$2,$3,'spouse',$4,$5,'spouse','{}'::jsonb)`,
          [randomUUID(), filingId, filing.tax_year, spouse.firstName, spouse.lastName]);
        }
        for (const dependent of household.data.dependents) {
          await client.query(`INSERT INTO application_household
            (id,application_id,tax_year,member_type,first_name,last_name,relationship,details_json)
            VALUES($1,$2,$3,'dependent',$4,$5,$6,$7::jsonb)`,
          [randomUUID(), filingId, filing.tax_year, dependent.firstName, dependent.lastName, dependent.relationship, JSON.stringify({ notes: dependent.details })]);
        }
        await client.query(`INSERT INTO application_events(id,application_id,actor_id,event_type,from_status,to_status)
          VALUES($1,$2,$3,'questionnaire.saved',$4,$5)`,
        [randomUUID(), filingId, actor.id, filing.status, nextStatus]);
        if (filing.status !== nextStatus) {
          await client.query(`INSERT INTO application_events(id,application_id,actor_id,event_type,from_status,to_status)
            VALUES($1,$2,$3,'filing.status_changed',$4,$5)`,
          [randomUUID(), filingId, actor.id, filing.status, nextStatus]);
        }
        await audit(client, actor.id, "questionnaire.saved", filingId);
        return true;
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
  await client.query("INSERT INTO audit_logs(actor_id,action,target_id,details_json) VALUES($1,$2,$3,$4::jsonb)", [
    actorId, action, targetId, JSON.stringify(details),
  ]);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}
