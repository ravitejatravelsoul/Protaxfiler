import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createSessionToken, hashPassword, type Actor } from "@/lib/auth";
import { setPostgresSessionCookie, sha256 } from "@/lib/pg-auth";
import { conversationSummaries } from "@/lib/pg-filings";
import { resetPasswordUrl } from "@/lib/pg-recovery";
import { pgQuery, withPgActor } from "@/lib/postgres";

const adminActions = ["filing.assign", "staff.invite", "staff.update", "staff.revoke-sessions", "staff.reset-mfa"] as const;
type AdminAction = (typeof adminActions)[number];
const staffRole = z.enum(["tax_preparer", "tax_reviewer", "administrator", "super_administrator"]);
const invitationLifetimeSeconds = 60 * 60 * 24;

export function unsupported(): NextResponse {
  return NextResponse.json({ error: "This workflow has not yet been migrated to PostgreSQL; no SQLite fallback is available." }, { status: 501 });
}

export function isStaffAdministrationAction(action: string): action is AdminAction {
  return (adminActions as readonly string[]).includes(action);
}

/** Invitations and recovery links are only captured locally, so they stay off outside the local demo. */
export function localEmailWorkflowsEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.ENABLE_LOCAL_WORKFLOWS !== "false";
}

function isAdmin(actor: Actor): boolean {
  return actor.role === "administrator" || actor.role === "super_administrator";
}

export async function getPostgresStaffWorkflow(actor: Actor, resource: string | null, request: NextRequest): Promise<NextResponse> {
  if (actor.role === "customer" || ((resource === "staff" || resource === "customers") && !isAdmin(actor))) {
    return NextResponse.json({ error: "You are not authorized to perform this action." }, { status: 403 });
  }
  if (resource === "queue") {
    const applications = await withPgActor(actor.id, async (client) => {
      const result = await client.query(`SELECT a.id,a.customer_id,c.customer_name,a.tax_year,a.filing_type,a.status,
          a.assigned_preparer_id,a.assigned_reviewer_id,a.submitted_at
        FROM applications a JOIN app_filing_contacts() c ON c.application_id=a.id
        ORDER BY a.updated_at DESC LIMIT 300`);
      const unread = new Map((await conversationSummaries(client, actor)).map((item) => [item.id, item.unread]));
      return result.rows.map((row) => ({ ...row, unread: unread.get(row.id) ?? 0 }));
    });
    return NextResponse.json({ applications, tasks: [], postgres: true });
  }
  if (resource === "application") {
    const applicationId = z.string().uuid().safeParse(request.nextUrl.searchParams.get("applicationId"));
    const data = applicationId.success ? await withPgActor(actor.id, async (client) => {
      const application = await client.query(`SELECT a.id,a.customer_id,a.tax_year,a.filing_type,a.filing_scope,a.status,a.progress,
          a.questionnaire_json::text AS questionnaire_json,a.taxpayer_json::text AS taxpayer_json,a.submitted_at,
          a.assigned_preparer_id,a.assigned_reviewer_id,c.customer_name,c.customer_email
        FROM applications a JOIN app_filing_contacts() c ON c.application_id=a.id WHERE a.id=$1`, [applicationId.data]);
      if (!application.rowCount) return null;
      const household = await client.query(`SELECT member_type,first_name,last_name,relationship,details_json::text AS details_json
        FROM application_household WHERE application_id=$1 ORDER BY member_type,created_at`, [applicationId.data]);
      const events = await client.query(`SELECT event_type,from_status,to_status,details_json::text AS details_json,created_at
        FROM application_events WHERE application_id=$1 ORDER BY created_at DESC LIMIT 100`, [applicationId.data]);
      const targets = await client.query<{ targets: string[] }>("SELECT app_transition_targets($1) AS targets", [applicationId.data]);
      return { application: application.rows[0], household: household.rows, events: events.rows, allowedTransitions: targets.rows[0].targets };
    }) : null;
    return data
      ? NextResponse.json(data)
      : NextResponse.json({ error: "Filing not found or not assigned to you." }, { status: 404 });
  }
  if (resource === "customers") {
    const customers = await withPgActor(actor.id, async (client) => {
      const result = await client.query(`SELECT u.id,u.name,u.email,u.is_active,
          (SELECT count(*)::int FROM applications a WHERE a.customer_id=u.id) AS filing_count,
          latest.tax_year AS latest_tax_year,latest.status AS latest_status
        FROM users u LEFT JOIN LATERAL (
          SELECT tax_year,status FROM applications a WHERE a.customer_id=u.id ORDER BY updated_at DESC LIMIT 1
        ) latest ON true
        WHERE u.role='customer' ORDER BY latest.tax_year IS NULL,u.name LIMIT 500`);
      return result.rows;
    });
    return NextResponse.json({ customers });
  }
  if (resource === "staff") {
    const staff = await withPgActor(actor.id, async (client) => {
      const result = await client.query(`SELECT id,name,email,role,is_active,
        assigned_applications::int AS assigned_applications,mfa_enabled FROM app_staff_directory()`);
      return result.rows;
    });
    return NextResponse.json({ staff, actorId: actor.id, managementEnabled: true, invitationsEnabled: localEmailWorkflowsEnabled() });
  }
  return unsupported();
}

export async function postPostgresStaffAdministration(
  actor: Actor, action: AdminAction, data: Record<string, unknown>, origin: string,
): Promise<NextResponse> {
  if (!isAdmin(actor)) return NextResponse.json({ error: "You are not authorized to perform this action." }, { status: 403 });
  const invalid = (error: string) => NextResponse.json({ error }, { status: 400 });
  const notFound = () => NextResponse.json({ error: "Staff account not found." }, { status: 404 });
  const sendsEmail = action === "staff.invite" || action === "staff.reset-mfa";
  if (sendsEmail && !localEmailWorkflowsEnabled()) {
    return NextResponse.json({ error: "Unavailable until an approved email delivery workflow is configured." }, { status: 503 });
  }
  try {
    if (action === "filing.assign") {
      const parsed = z.object({
        filingId: z.string().uuid(),
        preparerEmail: z.string().trim().toLowerCase().email().max(254),
        reviewerEmail: z.union([z.literal(""), z.string().trim().toLowerCase().email().max(254)]).optional(),
      }).safeParse(data);
      if (!parsed.success) return invalid("Select a filing and a preparer.");
      const { filingId, preparerEmail, reviewerEmail } = parsed.data;
      return await withPgActor(actor.id, async (client) => {
        const find = async (email: string, role: string) => (await client.query<{ id: string }>(
          "SELECT id FROM users WHERE email=$1 AND role=$2 AND is_active", [email, role])).rows[0]?.id;
        const preparerId = await find(preparerEmail, "tax_preparer");
        const reviewerId = reviewerEmail ? await find(reviewerEmail, "tax_reviewer") : null;
        if (!preparerId || reviewerId === undefined) return invalid("Choose an active preparer and, if supplied, an active reviewer.");
        const result = await client.query<{ ok: boolean }>("SELECT app_assign_customer_filing($1,$2,$3) AS ok", [filingId, preparerId, reviewerId]);
        return result.rows[0]?.ok
          ? NextResponse.json({ ok: true, message: "Filing assigned." })
          : NextResponse.json({ error: "Filing not found." }, { status: 404 });
      });
    }
    if (action === "staff.invite") {
      const parsed = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: staffRole }).safeParse(data);
      if (!parsed.success) return invalid("Enter a valid email address and staff role.");
      const token = randomBytes(32).toString("base64url");
      await withPgActor(actor.id, async (client) => {
        await client.query("SELECT app_create_staff_invitation($1,$2,$3,$4,$5,$6)", [
          randomUUID(), parsed.data.email, parsed.data.role, sha256(token),
          Math.floor(Date.now() / 1000) + invitationLifetimeSeconds,
          `${origin}/accept-invitation?token=${encodeURIComponent(token)}`,
        ]);
      });
      return NextResponse.json({ ok: true, message: "Invitation added to the local email capture." }, { status: 201 });
    }

    const id = z.string().uuid().safeParse(data.id);
    if (!id.success) return invalid("Choose a staff account.");
    if (action === "staff.update") {
      const parsed = z.object({ role: staffRole, isActive: z.boolean() }).safeParse(data);
      if (!parsed.success) return invalid("Choose a supported role and active state.");
      return await withPgActor(actor.id, async (client) => {
        const result = await client.query<{ ok: boolean }>("SELECT app_update_staff_access($1,$2,$3) AS ok",
          [id.data, parsed.data.role, parsed.data.isActive]);
        return result.rows[0]?.ok
          ? NextResponse.json({ ok: true, message: parsed.data.isActive ? "Staff account updated." : "Staff account suspended and signed out." })
          : notFound();
      });
    }
    if (action === "staff.revoke-sessions") {
      return await withPgActor(actor.id, async (client) => {
        const result = await client.query<{ ok: boolean }>("SELECT app_revoke_staff_sessions($1) AS ok", [id.data]);
        return result.rows[0]?.ok ? NextResponse.json({ ok: true, message: "Sessions revoked." }) : notFound();
      });
    }
    const token = randomBytes(32).toString("base64url");
    return await withPgActor(actor.id, async (client) => {
      const result = await client.query<{ ok: boolean }>("SELECT app_reset_staff_mfa($1,$2,$3,$4) AS ok", [
        id.data, sha256(token), Math.floor(Date.now() / 1000) + invitationLifetimeSeconds, resetPasswordUrl(origin, token),
      ]);
      return result.rows[0]?.ok
        ? NextResponse.json({ ok: true, message: "MFA reset. A new-password link was added to the local email capture." })
        : notFound();
    });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "42501") return NextResponse.json({ error: "You are not authorized to perform this action." }, { status: 403 });
    if (code === "23505") return NextResponse.json({ error: "An account or open invitation already exists for this email." }, { status: 409 });
    if (code === "23514") {
      return NextResponse.json({ error: action === "filing.assign"
        ? "Assigned staff must be active and have completed MFA setup."
        : "The last active super-administrator cannot be suspended or demoted." }, { status: 409 });
    }
    console.error("PostgreSQL staff administration failed", {
      action,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ error: "PostgreSQL staff administration failed." }, { status: 503 });
  }
}

/** Creates the invited account with a setup-only session; no protected access until MFA is verified. */
export async function acceptPostgresStaffInvitation(input: { token: string; name: string; password: string }): Promise<NextResponse> {
  const userId = randomUUID();
  const session = createSessionToken(userId);
  try {
    const result = await pgQuery<{ ok: boolean }>("SELECT app_accept_staff_invitation($1,$2,$3,$4,$5,$6) AS ok", [
      sha256(input.token), userId, input.name, hashPassword(input.password), sha256(session.token),
      Math.floor(Date.now() / 1000) + session.maxAge,
    ]);
    if (!result.rows[0]?.ok) return NextResponse.json({ error: "Invitation is invalid, expired or already used." }, { status: 400 });
  } catch (error) {
    console.error("PostgreSQL invitation acceptance failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ error: "Invitation could not be accepted." }, { status: 503 });
  }
  const response = NextResponse.json({ ok: true }, { status: 201 });
  setPostgresSessionCookie(response, session.token, session.maxAge);
  return response;
}
