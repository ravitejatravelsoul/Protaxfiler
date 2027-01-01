import { localWorkflowsEnabled } from "@/lib/deployment.mjs";
import { stagingEmailAllowed } from "@/lib/staging-access.mjs";
import { protectJson } from "@/lib/sensitive";
import { randomBytes, randomUUID } from "node:crypto";
import { paginate, pageRequest } from "@/lib/pg-pagination";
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
  return localWorkflowsEnabled();
}

function isAdmin(actor: Actor): boolean {
  return actor.role === "administrator" || actor.role === "super_administrator";
}

export async function getPostgresStaffWorkflow(actor: Actor, resource: string | null, request: NextRequest): Promise<NextResponse> {
  if (actor.role === "customer" || ((resource === "staff" || resource === "customers") && !isAdmin(actor))) {
    return NextResponse.json({ error: "You are not authorized to perform this action." }, { status: 403 });
  }
  const query = (key: string) => request.nextUrl.searchParams.get(key)?.trim().slice(0, 100) ?? "";
  if (resource === "queue") {
    // A deep link from a report or customer record stays selectable even when it is on another page.
    const included = z.string().uuid().safeParse(query("include"));
    const data = await withPgActor(actor.id, async (client) => {
      const list = `SELECT a.id,a.customer_id,c.customer_name,a.tax_year,a.filing_type,a.status,
          a.assigned_preparer_id,a.assigned_reviewer_id,a.submitted_at,a.updated_at
        FROM applications a JOIN app_filing_contacts() c ON c.application_id=a.id`;
      const page = await paginate(client,
        pageRequest(query, { updated: "updated_at", customer: "customer_name", year: "tax_year", status: "status" }, "updated"),
        `${list} WHERE ($1='' OR strpos(lower(c.customer_name||' '||a.tax_year::text),lower($1))>0) AND ($2='' OR a.status=$2)`,
        [query("q"), query("status")]);
      const rows = page.rows;
      if (included.success && !rows.some((row) => row.id === included.data)) {
        rows.push(...(await client.query(`${list} WHERE a.id=$1`, [included.data])).rows);
      }
      const unread = new Map((await conversationSummaries(client, actor, rows.map((row) => row.id))).map((item) => [item.id, item.unread]));
      return { applications: rows.map((row) => ({ ...row, unread: unread.get(row.id) ?? 0 })), pagination: page.pagination };
    });
    return NextResponse.json({ ...data, tasks: [], postgres: true });
  }
  if (resource === "application") {
    const applicationId = z.string().uuid().safeParse(request.nextUrl.searchParams.get("applicationId"));
    const data = applicationId.success ? await withPgActor(actor.id, async (client) => {
      const application = await client.query(`SELECT a.id,a.customer_id,a.tax_year,a.filing_type,a.filing_scope,a.status,a.progress,
          a.questionnaire_json::text AS questionnaire_json,a.submitted_at,
          a.assigned_preparer_id,a.assigned_reviewer_id,c.customer_name,c.customer_email
        FROM applications a JOIN app_filing_contacts() c ON c.application_id=a.id WHERE a.id=$1`, [applicationId.data]);
      if (!application.rowCount) return null;
      const household = await client.query(`SELECT member_type,first_name,last_name,relationship,details_json::text AS details_json
        FROM application_household WHERE application_id=$1 ORDER BY member_type,created_at`, [applicationId.data]);
      const events = await client.query(`SELECT event_type,from_status,to_status,details_json::text AS details_json,created_at
        FROM application_events WHERE application_id=$1 ORDER BY created_at DESC LIMIT 100`, [applicationId.data]);
      const externalMilestones = await client.query(`SELECT id,milestone,occurred_on,authorization_source,external_reference,
          internal_note,recorded_at FROM external_filing_milestones
        WHERE application_id=$1 ORDER BY occurred_on DESC,recorded_at DESC`, [applicationId.data]);
      const targets = await client.query<{ targets: string[] }>("SELECT app_transition_targets($1) AS targets", [applicationId.data]);
      // Free text and any sensitive keys are protected here, before anything leaves the server.
      return {
        application: { ...application.rows[0], questionnaire_json: protectJson(application.rows[0].questionnaire_json) },
        household: household.rows.map((member) => ({ ...member, details_json: protectJson(member.details_json) })),
        events: events.rows.map((event) => ({ ...event, details_json: protectJson(event.details_json) })),
        externalMilestones: externalMilestones.rows,
        allowedTransitions: targets.rows[0].targets,
      };
    }) : null;
    return data
      ? NextResponse.json(data)
      : NextResponse.json({ error: "Filing not found or not assigned to you." }, { status: 404 });
  }
  if (resource === "customers") {
    const page = await withPgActor(actor.id, (client) => paginate(client,
      pageRequest(query, { created: "created_at", name: "name", email: "email" }, "created"),
      `SELECT u.id,u.name,u.email,u.is_active,u.created_at,
          (SELECT count(*)::int FROM applications a WHERE a.customer_id=u.id) AS filing_count,
          latest.tax_year AS latest_tax_year,latest.status AS latest_status
        FROM users u LEFT JOIN LATERAL (
          SELECT tax_year,status FROM applications a WHERE a.customer_id=u.id ORDER BY updated_at DESC LIMIT 1
        ) latest ON true
        WHERE u.role='customer' AND ($1='' OR strpos(lower(u.name||' '||u.email),lower($1))>0)
          AND ($2='' OR u.is_active=($2='active'))`, [query("q"), query("status")]));
    return NextResponse.json({ customers: page.rows, pagination: page.pagination });
  }
  if (resource === "staff") {
    const page = await withPgActor(actor.id, (client) => paginate(client,
      pageRequest(query, { created: "created_at", name: "name", email: "email", role: "role" }, "created"),
      `SELECT d.id,d.name,d.email,d.role,d.is_active,d.assigned_applications::int AS assigned_applications,d.mfa_enabled,u.created_at
        FROM app_staff_directory() d JOIN users u ON u.id=d.id
        WHERE ($1='' OR strpos(lower(d.name||' '||d.email),lower($1))>0) AND ($2='' OR d.role=$2) AND ($3='' OR d.is_active=($3='active'))`,
      [query("q"), query("role"), query("status")]));
    return NextResponse.json({ staff: page.rows, pagination: page.pagination, actorId: actor.id, managementEnabled: true, invitationsEnabled: localEmailWorkflowsEnabled() });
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
      if (!stagingEmailAllowed(parsed.data.email)) return NextResponse.json({ error: "This staging account is not authorized." }, { status: 403 });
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
    const invitee = await pgQuery<{ email: string }>("SELECT app_staff_invitation_email($1) AS email", [sha256(input.token)]);
    if (!invitee.rows[0]?.email || !stagingEmailAllowed(invitee.rows[0].email)) {
      return NextResponse.json({ error: "Invitation is invalid, expired or not authorized for this staging environment." }, { status: 403 });
    }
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
