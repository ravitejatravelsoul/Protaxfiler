import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthorizationError, getActor, recordAudit, requireRole, revokeUserSessions } from "@/lib/auth";
import { db } from "@/lib/db";
import { createNotification } from "@/lib/notifications";
import { isPostgresRuntime } from "@/lib/postgres";
import { mergeProfile } from "@/lib/profile";
import { createPostgresLead } from "@/lib/pg-business";
import { getPortalSummary } from "@/lib/portal-summaries";
import { getPostgresPrincipal } from "@/lib/pg-auth";
import { protectJson } from "@/lib/sensitive";
import { getPostgresWorkflow, postPostgresWorkflow } from "@/lib/pg-workflows";
import { publicOrigin, rejectCrossOrigin } from "@/lib/request-origin";
import { localWorkflowsEnabled } from "@/lib/deployment.mjs";

const requestSchema = z.object({
  action: z.enum(["lead.create", "lead.update", "profile.update", "filing.create", "filing.submit", "filing.assign", "filing.status", "filing.external-milestone", "filing.customer-review", "filing.request-correction", "questionnaire.save", "filing.confirm-information", "message.create", "message.read", "support.create", "support.update", "support.reply", "notification.read", "notification.read-all", "notification.preferences", "staff.update", "staff.invite", "staff.revoke-sessions", "staff.reset-mfa", "document.upload", "document.review", "document.request", "task.create", "task.update", "invoice.create", "referral.campaign.create", "referral.update", "referral.approve", "referral.redeem", "filing.reopen", "document.request-cancel", "appointment.schedule", "appointment.cancel", "lead.convert", "invoice.adjust", "invoice.payment", "invoice.payment.report", "invoice.payment.resolve", "invoice.payment.reverse", "invoice.redeem-credit", "invoice.cancel", "payment.checkout", "referral.campaign.update", "referral.reverse", "content.save", "content.settings", "mfa-recovery.request", "mfa-recovery.decide"]),
  data: z.record(z.string(), z.unknown()),
});

const customerRoles = ["customer"] as const;
const staffRoles = ["tax_preparer", "tax_reviewer", "administrator", "super_administrator"] as const;
const adminRoles = ["administrator", "super_administrator"] as const;

/** A lost database is answered plainly. The cause is logged by name only. */
async function whileAvailable(work: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await work();
  } catch (error) {
    console.error("Workflow request failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "The service is temporarily unavailable. Try again shortly." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export async function GET(request: NextRequest) {
  const summary = request.nextUrl.searchParams.get("resource");
  if (summary === "staff-summary" || summary === "admin-overview") {
    const signedIn = await getActor();
    if (!signedIn) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
    return getPortalSummary(signedIn, summary);
  }
  if (isPostgresRuntime) {
    return whileAvailable(async () => {
      const actor = await getActor();
      if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
      return getPostgresWorkflow(actor, request);
    });
  }
  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  const resource = request.nextUrl.searchParams.get("resource");
  try {
    if (resource === "profile" || resource === "filings" || resource === "messages" || resource === "support" || resource === "referrals" || resource === "invoices") {
      if (resource === "support" && actor.role !== "customer") {
        requireRole(actor, [...staffRoles]);
        const cases = adminRoles.includes(actor.role as typeof adminRoles[number])
          ? db.prepare(`SELECT s.id,s.customer_id,u.name AS customer_name,s.subject,s.body,s.status,s.category,s.priority,
              s.assigned_staff_id,s.due_at,s.created_at,s.resolved_at
            FROM support_requests s JOIN users u ON u.id=s.customer_id ORDER BY
              CASE s.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
              s.created_at`).all()
          : db.prepare(`SELECT s.id,s.customer_id,u.name AS customer_name,s.subject,s.body,s.status,s.category,s.priority,
              s.assigned_staff_id,s.due_at,s.created_at,s.resolved_at
            FROM support_requests s JOIN users u ON u.id=s.customer_id
            WHERE s.assigned_staff_id=? ORDER BY s.created_at`).all(actor.id);
        const caseIds = (cases as Array<{ id: string }>).map((item) => item.id);
        const replies = caseIds.length
          ? db.prepare(`SELECT m.id,m.request_id,m.author_id,u.name AS author_name,m.visibility,m.body,m.created_at
              FROM support_messages m JOIN users u ON u.id=m.author_id
              WHERE m.request_id IN (${caseIds.map(() => "?").join(",")}) ORDER BY m.created_at`).all(...caseIds)
          : [];
        return NextResponse.json({ supportRequests: cases, replies });
      }
      requireRole(actor, [...customerRoles]);
      if (resource === "profile") {
        const profile = db.prepare("SELECT data_json,updated_at FROM profiles WHERE user_id=?").get(actor.id);
        return NextResponse.json({ profile: profile ?? null, account: { name: actor.name, email: actor.email } });
      }
      if (resource === "invoices") {
        const invoices = db.prepare("SELECT id,application_id,amount_cents,description,status,created_at FROM invoices WHERE customer_id=? ORDER BY created_at DESC LIMIT 100")
          .all(actor.id);
        return NextResponse.json({ invoices });
      }
      if (resource === "filings") {
        const filings = db.prepare("SELECT id,tax_year,filing_type,filing_scope,status,progress,questionnaire_json,taxpayer_json,submitted_at,created_at,updated_at FROM applications WHERE customer_id=? ORDER BY tax_year DESC,created_at DESC")
          .all(actor.id);
        const household = db.prepare(`SELECT h.id,h.application_id,h.member_type,h.first_name,h.last_name,h.relationship,h.tax_year,h.details_json
          FROM application_household h JOIN applications a ON a.id=h.application_id
          WHERE a.customer_id=? ORDER BY h.application_id,h.member_type,h.created_at`).all(actor.id);
        const events = db.prepare(`SELECT e.id,e.application_id,e.event_type,e.from_status,e.to_status,e.created_at
          FROM application_events e JOIN applications a ON a.id=e.application_id
          WHERE a.customer_id=? ORDER BY e.created_at DESC LIMIT 300`).all(actor.id);
        const invoices = db.prepare("SELECT id,application_id,amount_cents,description,status,created_at FROM invoices WHERE customer_id=? ORDER BY created_at DESC LIMIT 100")
          .all(actor.id);
        return NextResponse.json({ filings, household, events, invoices });
      }
      if (resource === "messages") {
        const messages = db.prepare(`
          SELECT m.id,m.body,m.created_at,m.sender_id,m.recipient_id,u.name AS sender_name
          FROM messages m JOIN applications a ON a.id=m.application_id
          JOIN users u ON u.id=m.sender_id
          WHERE a.customer_id=? AND (m.sender_id=? OR m.recipient_id=?)
            AND m.visibility='customer'
          ORDER BY m.created_at DESC LIMIT 100
        `).all(actor.id, actor.id, actor.id);
        const assignedFilings = db.prepare("SELECT id,tax_year,filing_type FROM applications WHERE customer_id=? AND assigned_preparer_id IS NOT NULL ORDER BY created_at DESC")
          .all(actor.id);
        return NextResponse.json({ messages, assignedFilings });
      }
      if (resource === "referrals") {
        const user = db.prepare("SELECT referral_code FROM users WHERE id=?").get(actor.id) as { referral_code: string | null } | undefined;
        const referrals = db.prepare(`
          SELECT r.id,r.status,r.created_at,u.name AS referred_name
          FROM referrals r LEFT JOIN users u ON u.id=r.referred_user_id
          WHERE r.referrer_id=? ORDER BY r.created_at DESC LIMIT 100
        `).all(actor.id);
        const ledger = db.prepare(`SELECT l.id,l.entry_type,l.amount,l.note,l.created_at,
            EXISTS(SELECT 1 FROM referral_redemptions r WHERE r.ledger_entry_id=l.id) AS redeemed
          FROM referral_ledger l WHERE l.user_id=? ORDER BY l.created_at DESC LIMIT 100`)
          .all(actor.id);
        const balance = db.prepare(`SELECT COALESCE(SUM(CASE WHEN entry_type='credit' THEN amount WHEN entry_type IN ('redemption','reversal') THEN -amount ELSE amount END),0) AS balance
          FROM referral_ledger WHERE user_id=?`).get(actor.id) as { balance: number };
        return NextResponse.json({ referralCode: user?.referral_code ?? null, referrals, ledger, balance: balance.balance });
      }
      const supportRequests = db.prepare("SELECT id,subject,body,status,category,priority,assigned_staff_id,due_at,created_at,resolved_at FROM support_requests WHERE customer_id=? ORDER BY created_at DESC LIMIT 100")
        .all(actor.id);
      const replies = db.prepare(`SELECT m.id,m.request_id,m.author_id,u.name AS author_name,m.visibility,m.body,m.created_at
        FROM support_messages m JOIN support_requests s ON s.id=m.request_id JOIN users u ON u.id=m.author_id
        WHERE s.customer_id=? AND m.visibility='customer' ORDER BY m.created_at`).all(actor.id);
      return NextResponse.json({ supportRequests, replies });
    }
    if (resource === "notifications") {
      const notifications = db.prepare(`SELECT id,category,title,message,href,read_at,created_at
        FROM user_notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100`).all(actor.id);
      const unreadCount = db.prepare("SELECT COUNT(*) AS count FROM user_notifications WHERE user_id=? AND read_at IS NULL")
        .get(actor.id) as { count: number };
      const preferences = db.prepare("SELECT category,enabled FROM notification_preferences WHERE user_id=? ORDER BY category").all(actor.id);
      return NextResponse.json({ notifications, unreadCount: unreadCount.count, preferences });
    }
    if (resource === "reports") {
      requireRole(actor, [...adminRoles]);
      const metrics = {
        customers: (db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='customer'").get() as { count: number }).count,
        newCustomers30d: (db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='customer' AND created_at>=datetime('now','-30 days')").get() as { count: number }).count,
        activeApplications: (db.prepare("SELECT COUNT(*) AS count FROM applications WHERE status NOT IN ('Customer Acknowledged Review','Cancelled','Completed')").get() as { count: number }).count,
        completedApplications: (db.prepare("SELECT COUNT(*) AS count FROM applications WHERE status IN ('Customer Acknowledged Review','Completed')").get() as { count: number }).count,
        requiringAttention: (db.prepare("SELECT COUNT(*) AS count FROM applications WHERE status IN ('Awaiting Customer Documents','Needs Preparation Changes','On Hold')").get() as { count: number }).count,
        openLeads: (db.prepare("SELECT COUNT(*) AS count FROM leads WHERE status NOT IN ('Closed','Converted')").get() as { count: number }).count,
        openSupport: (db.prepare("SELECT COUNT(*) AS count FROM support_requests WHERE status NOT IN ('resolved','closed')").get() as { count: number }).count,
        revenueCollectedCents: (db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM invoices WHERE status='paid'").get() as { total: number }).total,
        accountsReceivableCents: (db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM invoices WHERE status='outstanding'").get() as { total: number }).total,
        staffWorkload: db.prepare(`SELECT u.id,u.name,u.role,COUNT(a.id) AS assigned_applications
          FROM users u LEFT JOIN applications a ON
            (u.role='tax_preparer' AND a.assigned_preparer_id=u.id) OR
            (u.role='tax_reviewer' AND a.assigned_reviewer_id=u.id)
          WHERE u.role IN ('tax_preparer','tax_reviewer') GROUP BY u.id ORDER BY u.name`).all(),
        filingStatuses: db.prepare("SELECT tax_year,status,COUNT(*) AS count FROM applications GROUP BY tax_year,status ORDER BY tax_year DESC,status").all(),
      };
      return NextResponse.json({ metrics });
    }
    if (resource === "customers") {
      requireRole(actor, [...adminRoles]);
      const customers = db.prepare(`SELECT u.id,u.name,u.email,u.is_active,
          COUNT(a.id) AS filing_count,
          (SELECT latest.tax_year FROM applications latest WHERE latest.customer_id=u.id ORDER BY latest.updated_at DESC LIMIT 1) AS latest_tax_year,
          (SELECT latest.status FROM applications latest WHERE latest.customer_id=u.id ORDER BY latest.updated_at DESC LIMIT 1) AS latest_status
        FROM users u LEFT JOIN applications a ON a.customer_id=u.id
        WHERE u.role='customer' GROUP BY u.id ORDER BY u.created_at DESC LIMIT 500`).all();
      return NextResponse.json({ customers });
    }
    if (resource === "staff") {
      requireRole(actor, [...adminRoles]);
      const staff = db.prepare(`SELECT u.id,u.name,u.email,u.role,u.is_active,
          COUNT(DISTINCT CASE WHEN u.role='tax_preparer' THEN a.id WHEN u.role='tax_reviewer' THEN a.id END) AS assigned_applications
        FROM users u LEFT JOIN applications a ON a.assigned_preparer_id=u.id OR a.assigned_reviewer_id=u.id
        WHERE u.role IN ('tax_preparer','tax_reviewer','administrator','super_administrator')
        GROUP BY u.id ORDER BY u.role,u.name`).all();
      return NextResponse.json({ staff });
    }
    if (resource === "audit") {
      requireRole(actor, [...adminRoles]);
      const events = db.prepare(`SELECT l.id,l.actor_id,COALESCE(u.name,'System') AS actor_name,l.action,l.target_id,l.created_at
        FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_id ORDER BY l.created_at DESC,l.id DESC LIMIT 500`).all();
      return NextResponse.json({ events });
    }
    if (resource === "leads") {
      requireRole(actor, [...adminRoles]);
      const leads = db.prepare("SELECT id,name,email,phone,service,note,status,assigned_staff_id,appointment_at,appointment_timezone,created_at FROM leads ORDER BY created_at DESC LIMIT 200").all();
      return NextResponse.json({ leads });
    }
    if (resource === "documents") {
      requireRole(actor, [...customerRoles, ...staffRoles]);
      const applicationId = request.nextUrl.searchParams.get("applicationId");
      const filing = accessibleFiling(actor, applicationId ?? undefined);
      if (!filing) return NextResponse.json({ error: "Filing not found." }, { status: 404 });
      const documents = db.prepare(`SELECT id,category,tax_year,safe_name,mime_type,byte_size,sha256,status,review_note,version_number,replaces_document_id,created_at,reviewed_at
        FROM documents WHERE application_id=? AND customer_id=? AND deleted_at IS NULL
        ORDER BY category,created_at DESC`).all(filing.id, filing.customer_id);
      const requests = db.prepare(`SELECT id,category,instructions,status,created_at FROM document_requests
        WHERE application_id=? ${actor.role === "customer" ? "AND status='open'" : ""} ORDER BY created_at`)
        .all(filing.id);
      return NextResponse.json({ documents, requests });
    }
    if (resource === "application") {
      requireRole(actor, [...customerRoles, ...staffRoles]);
      const filingId = request.nextUrl.searchParams.get("applicationId");
      const filing = accessibleFiling(actor, filingId ?? undefined);
      if (!filing) return NextResponse.json({ error: "Filing not found or not assigned to you." }, { status: 404 });
      const application = db.prepare(`SELECT a.id,a.customer_id,a.tax_year,a.filing_type,a.filing_scope,a.status,a.progress,a.questionnaire_json,a.taxpayer_json,a.submitted_at,a.assigned_reviewer_id,
          u.name AS customer_name,u.email AS customer_email
        FROM applications a JOIN users u ON u.id=a.customer_id WHERE a.id=?`).get(filing.id);
      const household = db.prepare("SELECT member_type,first_name,last_name,relationship,details_json FROM application_household WHERE application_id=? ORDER BY member_type,created_at")
        .all(filing.id);
      const events = db.prepare("SELECT event_type,from_status,to_status,details_json,created_at FROM application_events WHERE application_id=? ORDER BY created_at DESC LIMIT 100")
        .all(filing.id);
      if (actor.role === "customer") return NextResponse.json({ application, household, events });
      // Staff receive masked values from the server, not the stored ones.
      const stored = application as Record<string, string>;
      return NextResponse.json({
        application: { ...stored, taxpayer_json: protectJson(stored.taxpayer_json), questionnaire_json: protectJson(stored.questionnaire_json) },
        household: (household as Array<Record<string, string>>).map((member) => ({ ...member, details_json: protectJson(member.details_json) })),
        events: (events as Array<Record<string, string>>).map((event) => ({ ...event, details_json: protectJson(event.details_json) })),
      });
    }
    if (resource === "queue" || resource === "tasks") {
      requireRole(actor, [...staffRoles]);
      const tasks = resource === "tasks"
        ? db.prepare(`SELECT t.id,t.application_id,t.title,t.details,t.status,t.assigned_to,t.created_at,a.tax_year
            FROM preparation_tasks t JOIN applications a ON a.id=t.application_id
            WHERE (? IN ('administrator','super_administrator') OR t.assigned_to=?)
            ORDER BY t.updated_at DESC LIMIT 300`).all(actor.role, actor.id)
        : [];
      const applications = resource === "queue"
        ? adminRoles.includes(actor.role as typeof adminRoles[number])
          ? db.prepare(`SELECT a.id,a.customer_id,u.name AS customer_name,a.tax_year,a.filing_type,a.status,a.assigned_preparer_id,a.assigned_reviewer_id,a.submitted_at
              FROM applications a JOIN users u ON u.id=a.customer_id ORDER BY a.updated_at DESC LIMIT 300`).all()
          : actor.role === "tax_preparer"
            ? db.prepare(`SELECT a.id,a.customer_id,u.name AS customer_name,a.tax_year,a.filing_type,a.status,a.assigned_preparer_id,a.assigned_reviewer_id,a.submitted_at
                FROM applications a JOIN users u ON u.id=a.customer_id WHERE a.assigned_preparer_id=? ORDER BY a.updated_at DESC LIMIT 300`).all(actor.id)
            : db.prepare(`SELECT a.id,a.customer_id,u.name AS customer_name,a.tax_year,a.filing_type,a.status,a.assigned_preparer_id,a.assigned_reviewer_id,a.submitted_at
                FROM applications a JOIN users u ON u.id=a.customer_id WHERE a.assigned_reviewer_id=? ORDER BY a.updated_at DESC LIMIT 300`).all(actor.id)
        : [];
      return NextResponse.json({ applications, tasks });
    }
    if (resource === "referral-admin") {
      requireRole(actor, [...adminRoles]);
      const campaigns = db.prepare("SELECT id,name,enabled,reward_type,reward_value,qualifying_event,max_rewards,terms,created_at FROM referral_campaigns ORDER BY created_at DESC").all();
      const referrals = db.prepare(`
        SELECT r.id,r.status,r.referral_code,r.created_at,c.name AS campaign_name,
          referrer.name AS referrer_name,referred.name AS referred_name
        FROM referrals r JOIN referral_campaigns c ON c.id=r.campaign_id
        JOIN users referrer ON referrer.id=r.referrer_id
        LEFT JOIN users referred ON referred.id=r.referred_user_id
        ORDER BY r.created_at DESC LIMIT 300
      `).all();
      return NextResponse.json({ campaigns, referrals });
    }
    return NextResponse.json({ error: "Unknown workflow resource." }, { status: 400 });
  } catch (error) {
    if (error instanceof AuthorizationError) return NextResponse.json({ error: error.message }, { status: 403 });
    throw error;
  }
}

function text(data: Record<string, unknown>, key: string, maxLength: number): string | null {
  const value = data[key];
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLength
    ? value.trim()
    : null;
}

function zonedLocalToUtc(value: string, timezone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  const expected = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
  if (new Date(expected).toISOString().slice(0, 16) !== value) return null;
  let candidate = expected;
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      }).formatToParts(new Date(candidate));
      const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
      const actual = Date.UTC(Number(fields.year), Number(fields.month) - 1, Number(fields.day), Number(fields.hour), Number(fields.minute));
      const difference = expected - actual;
      if (difference === 0) return new Date(candidate).toISOString();
      candidate += difference;
    }
  } catch {
    return null;
  }
  return null;
}


type FilingRecord = { id: string; customer_id: string; assigned_preparer_id: string | null; assigned_reviewer_id: string | null; tax_year?: number; status: string };

function accessibleFiling(actor: NonNullable<Awaited<ReturnType<typeof getActor>>>, applicationId?: string): FilingRecord | undefined {
  const record = applicationId
    ? db.prepare("SELECT id,customer_id,assigned_preparer_id,assigned_reviewer_id,tax_year,status FROM applications WHERE id=?").get(applicationId)
    : db.prepare("SELECT id,customer_id,assigned_preparer_id,assigned_reviewer_id,tax_year,status FROM applications WHERE customer_id=? ORDER BY created_at DESC LIMIT 1").get(actor.id);
  const filing = record as FilingRecord | undefined;
  if (!filing) return undefined;
  if (actor.role === "customer" && filing.customer_id !== actor.id) throw new AuthorizationError();
  if (actor.role === "tax_preparer" && filing.assigned_preparer_id !== actor.id) throw new AuthorizationError();
  if (actor.role === "tax_reviewer" && filing.assigned_reviewer_id !== actor.id) throw new AuthorizationError();
  return filing;
}

export async function POST(request: NextRequest) {
  const originError = rejectCrossOrigin(request);
  if (originError) return originError;

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid workflow request." }, { status: 400 });
  const { action, data } = parsed.data;

  if (isPostgresRuntime) {
    return whileAvailable(async () => {
      if (action === "lead.create") return createPostgresLead(request, data);
      const principal = await getPostgresPrincipal();
      if (!principal || principal.enrollmentOnly) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
      return postPostgresWorkflow(principal.actor, { action, data }, publicOrigin(request), principal.sessionHash);
    });
  }

  if (action === "lead.create") {
    if (!localWorkflowsEnabled()) {
      return NextResponse.json({ error: "Contact submissions are not enabled until an approved support workflow is configured." }, { status: 503 });
    }
    const name = text(data, "name", 160);
    const email = text(data, "email", 254);
    const note = text(data, "message", 4000);
    if (!name || !email || !z.string().email().safeParse(email).success || !note) {
      return NextResponse.json({ error: "Enter your name, a valid email, and a message (up to 4,000 characters)." }, { status: 400 });
    }
    const id = randomUUID();
    db.transaction(() => {
      db.prepare("INSERT INTO leads (id,name,email,service,note,source) VALUES (?,?,?,'General inquiry',?,'website')")
        .run(id, name, email.toLowerCase(), note);
      recordAudit(null, "lead.created", id, { source: "website" });
    })();
    return NextResponse.json({ ok: true, message: "Your inquiry was saved locally for this demo." }, { status: 201 });
  }

  if (action === "document.upload") {
    return NextResponse.json({ error: "Document upload is disabled until private quarantine storage and malware scanning are configured. No file was uploaded." }, { status: 503 });
  }

  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });

  try {
    switch (action) {
      case "profile.update": {
        requireRole(actor, [...customerRoles]);
        let refused: { status: number; error: string } | null = null;
        db.transaction(() => {
          const current = db.prepare("SELECT data_json FROM profiles WHERE user_id=?").get(actor.id) as { data_json: string } | undefined;
          const merged = mergeProfile(current ? JSON.parse(current.data_json) as Record<string, unknown> : {}, data, actor);
          if ("error" in merged) { refused = merged; return; }
          db.prepare("UPDATE users SET name=? WHERE id=?").run(merged.name, actor.id);
          db.prepare("INSERT INTO profiles (user_id,data_json) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET data_json=excluded.data_json,updated_at=CURRENT_TIMESTAMP")
            .run(actor.id, JSON.stringify(merged.profile));
          recordAudit(actor.id, "profile.updated", actor.id);
        })();
        const rejection = refused as { status: number; error: string } | null;
        if (rejection) return NextResponse.json({ error: rejection.error }, { status: rejection.status });
        return NextResponse.json({ ok: true, message: "Profile saved." });
      }
      case "filing.create": {
        requireRole(actor, [...customerRoles]);
        const taxYear = Number(data.taxYear);
        const filingType = text(data, "filingType", 40);
        const filingScope = text(data, "filingScope", 40);
        if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100 ||
            !["Original return", "Amended return", "Prior-year return"].includes(filingType ?? "") ||
            !["Federal", "State", "Federal and state"].includes(filingScope ?? "")) {
          return NextResponse.json({ error: "Choose a valid tax year, filing type, and filing scope." }, { status: 400 });
        }
        const duplicate = db.prepare("SELECT 1 FROM applications WHERE customer_id=? AND tax_year=? AND filing_type=?").get(actor.id, taxYear, filingType);
        if (duplicate) return NextResponse.json({ error: "A filing of this type already exists for that tax year." }, { status: 409 });
        const profile = db.prepare("SELECT data_json FROM profiles WHERE user_id=?").get(actor.id) as { data_json: string } | undefined;
        const id = randomUUID();
        db.transaction(() => {
          db.prepare("INSERT INTO applications (id,customer_id,tax_year,filing_type,filing_scope,status,progress,questionnaire_json,taxpayer_json) VALUES (?,?,?,?,?,'Draft',0,'{}',?)")
            .run(id, actor.id, taxYear, filingType, filingScope, profile?.data_json ?? "{}");
          db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,to_status,details_json) VALUES (?,?,?,'filing.created','Draft',?)")
            .run(randomUUID(), id, actor.id, JSON.stringify({ taxYear }));
          recordAudit(actor.id, "filing.created", id, { taxYear });
        })();
        return NextResponse.json({ ok: true, filingId: id, message: "Filing workspace created." }, { status: 201 });
      }
      case "questionnaire.save": {
        requireRole(actor, [...customerRoles]);
        const filing = accessibleFiling(actor, text(data, "filingId", 64) ?? undefined);
        if (!filing) return NextResponse.json({ error: "Create a filing before saving questionnaire answers." }, { status: 404 });
        const answers = data.answers;
        if (!answers || typeof answers !== "object" || Array.isArray(answers) || JSON.stringify(answers).length > 20_000) {
          return NextResponse.json({ error: "Questionnaire answers must be a valid object under 20 KB." }, { status: 400 });
        }
        const householdSchema = z.object({
          spouse: z.object({ firstName: z.string().trim().max(80), lastName: z.string().trim().max(80), relationship: z.literal("spouse") }).nullable(),
          dependents: z.array(z.object({
            firstName: z.string().trim().min(1).max(80),
            lastName: z.string().trim().min(1).max(80),
            relationship: z.enum(["child", "parent", "other"]),
            details: z.string().max(300).optional().default(""),
          })).max(20),
        });
        const parsedHousehold = householdSchema.safeParse(data.household ?? { spouse: null, dependents: [] });
        if (!parsedHousehold.success) return NextResponse.json({ error: "Check spouse and dependent names and relationships." }, { status: 400 });
        const spouse = parsedHousehold.data.spouse;
        if (spouse && Boolean(spouse.firstName) !== Boolean(spouse.lastName)) {
          return NextResponse.json({ error: "Enter both spouse names or leave both blank." }, { status: 400 });
        }
        const saved = db.transaction(() => {
          const current = db.prepare("SELECT status,progress FROM applications WHERE id=? AND customer_id=?").get(filing.id, actor.id) as
            | { status: string; progress: number }
            | undefined;
          if (!current || !["Draft", "In Progress", "Awaiting Customer Documents"].includes(current.status)) return false;
          const nextStatus = current.status === "Draft" ? "In Progress" : current.status;
          db.prepare("UPDATE applications SET questionnaire_json=?,status=?,progress=MAX(progress,40),updated_at=CURRENT_TIMESTAMP WHERE id=? AND customer_id=?")
            .run(JSON.stringify(answers), nextStatus, filing.id, actor.id);
          db.prepare("DELETE FROM application_household WHERE application_id=?").run(filing.id);
          const insertMember = db.prepare("INSERT INTO application_household (id,application_id,member_type,first_name,last_name,relationship,tax_year,details_json) VALUES (?,?,?,?,?,?,?,?)");
          if (spouse && (spouse.firstName || spouse.lastName)) {
            insertMember.run(randomUUID(), filing.id, "spouse", spouse.firstName, spouse.lastName, "spouse", filing.tax_year, "{}");
          }
          for (const dependent of parsedHousehold.data.dependents) {
            insertMember.run(randomUUID(), filing.id, "dependent", dependent.firstName, dependent.lastName, dependent.relationship, filing.tax_year, JSON.stringify({ notes: dependent.details ?? "" }));
          }
          db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,from_status,to_status) VALUES (?,?,?,'questionnaire.saved',?,?)")
            .run(randomUUID(), filing.id, actor.id, current.status, nextStatus);
          if (current.status !== nextStatus) {
            db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,from_status,to_status) VALUES (?,?,?,'filing.status_changed',?,?)")
              .run(randomUUID(), filing.id, actor.id, current.status, nextStatus);
          }
          recordAudit(actor.id, "questionnaire.saved", filing.id);
          return true;
        }).immediate();
        if (!saved) return NextResponse.json({ error: "Questionnaire cannot be changed for this filing status." }, { status: 409 });
        return NextResponse.json({ ok: true, message: "Questionnaire answers saved." });
      }
      case "filing.submit": {
        requireRole(actor, [...customerRoles]);
        const filing = accessibleFiling(actor, text(data, "filingId", 64) ?? undefined);
        if (!filing) return NextResponse.json({ error: "Filing not found." }, { status: 404 });
        const result = db.transaction(() => {
          const current = db.prepare("SELECT status,questionnaire_json FROM applications WHERE id=? AND customer_id=?").get(filing.id, actor.id) as
            | { status: string; questionnaire_json: string }
            | undefined;
          if (!current || !["In Progress", "Awaiting Customer Documents"].includes(current.status)) return null;
          const answers = JSON.parse(current.questionnaire_json) as { filingStatus?: unknown; incomeSources?: unknown };
          if (typeof answers.filingStatus !== "string" || !Array.isArray(answers.incomeSources) || answers.incomeSources.length === 0) return null;
          const changed = db.prepare("UPDATE applications SET status='Submitted',submitted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND customer_id=?")
            .run(filing.id, actor.id);
          if (changed.changes !== 1) return null;
          db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,from_status,to_status) VALUES (?,?,?,'filing.submitted',?,'Submitted')")
            .run(randomUUID(), filing.id, actor.id, current.status);
          recordAudit(actor.id, "filing.submitted", filing.id);
          return true;
        }).immediate();
        if (!result) return NextResponse.json({ error: "Save the questionnaire and ensure the filing is in a customer-submittable status before submitting." }, { status: 409 });
        return NextResponse.json({ ok: true, message: "Filing submitted for staff review. This does not file a return with a tax authority." });
      }
      case "filing.assign": {
        requireRole(actor, [...adminRoles]);
        const filingId = text(data, "filingId", 64);
        const preparerEmail = text(data, "preparerEmail", 254)?.toLowerCase();
        const reviewerEmail = text(data, "reviewerEmail", 254)?.toLowerCase() ?? null;
        if (!filingId || !preparerEmail) return NextResponse.json({ error: "Select a filing and a preparer." }, { status: 400 });
        const filing = db.prepare("SELECT id,status FROM applications WHERE id=?").get(filingId) as { id: string; status: string } | undefined;
        if (!filing) return NextResponse.json({ error: "Filing not found." }, { status: 404 });
        const preparer = db.prepare("SELECT id FROM users WHERE email=? AND role='tax_preparer' AND is_active=1").get(preparerEmail) as { id: string } | undefined;
        const reviewer = reviewerEmail
          ? db.prepare("SELECT id FROM users WHERE email=? AND role='tax_reviewer' AND is_active=1").get(reviewerEmail) as { id: string } | undefined
          : undefined;
        if (!preparer || (reviewerEmail && !reviewer)) return NextResponse.json({ error: "Choose an active preparer and, if supplied, an active reviewer." }, { status: 400 });
        db.transaction(() => {
          db.prepare("UPDATE applications SET assigned_preparer_id=?,assigned_reviewer_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
            .run(preparer.id, reviewer?.id ?? null, filingId);
          db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,from_status,to_status,details_json) VALUES (?,?,?,'filing.assigned',?,?,?)")
            .run(randomUUID(), filingId, actor.id, filing.status, filing.status, JSON.stringify({ preparerId: preparer.id, reviewerId: reviewer?.id ?? null }));
          recordAudit(actor.id, "filing.assigned", filingId, { preparerId: preparer.id, reviewerId: reviewer?.id ?? null });
          createNotification({ userId: preparer.id, category: "application", title: "Tax application assigned", message: "A tax-year application was assigned to your work queue.", href: "/workspace", sourceKey: `assignment:${filingId}:${preparer.id}:${randomUUID()}` });
          if (reviewer) createNotification({ userId: reviewer.id, category: "application", title: "Review assignment updated", message: "A tax-year application was assigned to your review queue.", href: "/workspace", sourceKey: `review-assignment:${filingId}:${reviewer.id}:${randomUUID()}` });
        })();
        return NextResponse.json({ ok: true, message: "Filing assigned." });
      }
      case "filing.customer-review": {
        requireRole(actor, [...customerRoles]);
        const filing = accessibleFiling(actor, text(data, "filingId", 64) ?? undefined);
        if (!filing) return NextResponse.json({ error: "Filing not found." }, { status: 404 });
        const approvedReturn = db.prepare("SELECT 1 FROM documents WHERE application_id=? AND category='Prepared return' AND status='approved' AND deleted_at IS NULL")
          .get(filing.id);
        if (!approvedReturn) return NextResponse.json({ error: "A staff-approved return copy is required before acknowledging review." }, { status: 409 });
        const changed = db.transaction(() => {
          const result = db.prepare("UPDATE applications SET status='Customer Acknowledged Review',updated_at=CURRENT_TIMESTAMP WHERE id=? AND customer_id=? AND status='Ready for Customer Review'")
            .run(filing.id, actor.id);
          if (result.changes !== 1) return false;
          db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,from_status,to_status) VALUES (?,?,?,'customer.review_acknowledged','Ready for Customer Review','Customer Acknowledged Review')")
            .run(randomUUID(), filing.id, actor.id);
          recordAudit(actor.id, "filing.customer_review_acknowledged", filing.id, { legalAuthorization: false });
          return true;
        })();
        if (!changed) return NextResponse.json({ error: "Only a return marked ready for review can be acknowledged." }, { status: 409 });
        return NextResponse.json({ ok: true, message: "Review receipt acknowledged locally. This is not a signature or filing authorization." });
      }
      case "filing.status": {
        const filingId = text(data, "filingId", 64);
        const status = text(data, "status", 40);
        if (!filingId || !status) return NextResponse.json({ error: "Choose a filing and a valid workflow status." }, { status: 400 });
        const filing = accessibleFiling(actor, filingId);
        if (!filing) return NextResponse.json({ error: "Filing not found or not assigned to you." }, { status: 404 });
        const transitions: Record<string, string[]> = {
          "Submitted": ["In Preparation"],
          "In Preparation": ["Awaiting Customer Documents", "Ready for Quality Review"],
          "Awaiting Customer Documents": ["In Preparation"],
          "Ready for Quality Review": ["In Quality Review"],
          "In Quality Review": ["Needs Preparation Changes", "Ready for Customer Review"],
          "Needs Preparation Changes": ["In Preparation"],
          "Ready for Customer Review": ["In Preparation"],
        };
        const canPrepare = actor.role === "tax_preparer" && filing.assigned_preparer_id === actor.id;
        const canReview = actor.role === "tax_reviewer" && filing.assigned_reviewer_id === actor.id;
        const canAdmin = adminRoles.includes(actor.role as typeof adminRoles[number]);
        if (status === "Ready for Customer Review") {
          const approvedReturn = db.prepare("SELECT 1 FROM documents WHERE application_id=? AND category='Prepared return' AND status='approved' AND deleted_at IS NULL")
            .get(filing.id);
          if (!approvedReturn) return NextResponse.json({ error: "An approved prepared-return copy is required before customer review." }, { status: 409 });
        }
        const allowed = canAdmin
          ? Object.values(transitions).some((targets) => targets.includes(status))
          : canPrepare
            ? ["In Preparation", "Awaiting Customer Documents", "Ready for Quality Review"].includes(status)
            : canReview
              ? ["In Quality Review", "Needs Preparation Changes", "Ready for Customer Review"].includes(status)
              : false;
        if (!allowed) return NextResponse.json({ error: "Your role cannot set that filing status." }, { status: 403 });
        const result = db.transaction(() => {
          const current = db.prepare("SELECT status FROM applications WHERE id=?").get(filing.id) as { status: string } | undefined;
          if (!current || !(transitions[current.status] ?? []).includes(status)) return false;
          db.prepare("UPDATE applications SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status, filing.id);
          db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,from_status,to_status) VALUES (?,?,?,'filing.status_changed',?,?)")
            .run(randomUUID(), filing.id, actor.id, current.status, status);
          recordAudit(actor.id, "filing.status_changed", filing.id, { from: current.status, to: status });
          createNotification({ userId: filing.customer_id, category: "application", title: "Filing status updated", message: "There is an update to your tax application.", href: "/filings", sourceKey: `filing-status:${randomUUID()}` });
          return true;
        })();
        if (!result) return NextResponse.json({ error: "Filing changed before this update; reload the queue." }, { status: 409 });
        return NextResponse.json({ ok: true, message: "Filing status updated." });
      }
      case "document.request": {
        requireRole(actor, [...staffRoles]);
        const filingId = text(data, "filingId", 64);
        const category = text(data, "category", 40);
        const instructions = text(data, "instructions", 1000);
        if (!filingId || !category || !["W-2", "1099", "1098", "Mortgage interest", "Charitable contributions", "Prepared return", "Other supporting document"].includes(category) || !instructions) {
          return NextResponse.json({ error: "Choose a supported document category and enter a request." }, { status: 400 });
        }
        const filing = accessibleFiling(actor, filingId);
        if (!filing) return NextResponse.json({ error: "Filing not found or not assigned to you." }, { status: 404 });
        const id = randomUUID();
        db.transaction(() => {
          db.prepare("INSERT INTO document_requests (id,application_id,requested_by,category,instructions) VALUES (?,?,?,?,?)")
            .run(id, filing.id, actor.id, category, instructions);
          db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,details_json) VALUES (?,?,?,'document.requested',?)")
            .run(randomUUID(), filing.id, actor.id, JSON.stringify({ requestId: id, category }));
          recordAudit(actor.id, "document.requested", id, { applicationId: filing.id, category });
          createNotification({ userId: filing.customer_id, category: "documents", title: "Additional document requested", message: "Your tax professional requested another document for your application.", href: "/documents", sourceKey: `document-request:${id}` });
        })();
        return NextResponse.json({ ok: true, message: "Additional document request saved." }, { status: 201 });
      }
      case "document.review": {
        requireRole(actor, [...staffRoles]);
        const documentId = text(data, "documentId", 64);
        const decision = text(data, "decision", 16);
        const note = text(data, "note", 1000) ?? "";
        if (!documentId || !["approved", "rejected"].includes(decision ?? "")) {
          return NextResponse.json({ error: "Choose a document and a review decision." }, { status: 400 });
        }
        const document = db.prepare("SELECT id,application_id,status,category,uploaded_by,scan_engine,scanned_at,replaces_document_id,request_id FROM documents WHERE id=? AND deleted_at IS NULL")
          .get(documentId) as { id: string; application_id: string; status: string; category: string; uploaded_by: string | null; scan_engine: string | null; scanned_at: string | null; replaces_document_id: string | null; request_id: string | null } | undefined;
        const filing = document ? accessibleFiling(actor, document.application_id) : undefined;
        if (!document || !filing) return NextResponse.json({ error: "Document not found or not assigned to you." }, { status: 404 });
        if (document.status !== "pending_review" || !document.scan_engine || !document.scanned_at) {
          return NextResponse.json({ error: "Only a successfully scanned document awaiting review can be reviewed." }, { status: 409 });
        }
        if (document.category === "Prepared return" &&
            (actor.role !== "tax_reviewer" || filing.assigned_reviewer_id !== actor.id || document.uploaded_by === actor.id ||
              (decision === "approved" && (filing.status !== "In Quality Review" || document.replaces_document_id &&
                !db.prepare("SELECT 1 FROM documents WHERE id=? AND status='approved'").get(document.replaces_document_id))))) {
          return NextResponse.json({ error: "Prepared returns require review by the separately assigned reviewer during quality review; replacements retain the prior approved copy until approved." }, { status: 403 });
        }
        const updated = db.transaction(() => {
          const result = db.prepare("UPDATE documents SET status=?,review_note=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending_review'")
            .run(decision, note, actor.id, document.id);
          if (result.changes !== 1) return false;
          if (decision === "approved" && document.replaces_document_id) {
            db.prepare("UPDATE documents SET status='superseded' WHERE id=? AND status='approved'").run(document.replaces_document_id);
          }
          if (decision === "approved" && document.request_id) {
            db.prepare("UPDATE document_requests SET status='fulfilled',fulfilled_by_document_id=?,fulfilled_at=CURRENT_TIMESTAMP WHERE id=? AND status='open'")
              .run(document.id, document.request_id);
          }
          db.prepare("INSERT INTO application_events (id,application_id,actor_id,event_type,details_json) VALUES (?,?,?,'document.reviewed',?)")
            .run(randomUUID(), document.application_id, actor.id, JSON.stringify({ documentId: document.id, decision }));
          recordAudit(actor.id, `document.${decision}`, document.id);
          createNotification({ userId: filing.customer_id, category: "documents", title: decision === "approved" ? "Document reviewed" : "Document needs attention", message: decision === "approved" ? "A document in your application was reviewed." : "A document needs your attention. Visit the document center to review next steps.", href: "/documents", sourceKey: `document-review:${document.id}` });
          return true;
        })();
        if (!updated) return NextResponse.json({ error: "Document changed before review; reload the queue." }, { status: 409 });
        return NextResponse.json({ ok: true, message: `Document ${decision}.` });
      }
      case "task.create": {
        requireRole(actor, [...staffRoles]);
        const filingId = text(data, "filingId", 64);
        const title = text(data, "title", 160);
        const details = text(data, "details", 1000) ?? "";
        if (!filingId || !title) return NextResponse.json({ error: "Choose a filing and enter a task title." }, { status: 400 });
        const filing = accessibleFiling(actor, filingId);
        if (!filing) return NextResponse.json({ error: "Filing not found or not assigned to you." }, { status: 404 });
        const id = randomUUID();
        db.transaction(() => {
          db.prepare("INSERT INTO preparation_tasks (id,application_id,assigned_to,title,details,created_by) VALUES (?,?,?,?,?,?)")
            .run(id, filing.id, actor.id, title, details, actor.id);
          recordAudit(actor.id, "task.created", id, { applicationId: filing.id });
        })();
        return NextResponse.json({ ok: true, message: "Preparation task saved." }, { status: 201 });
      }
      case "task.update": {
        requireRole(actor, [...staffRoles]);
        const id = text(data, "taskId", 64);
        const status = text(data, "status", 16);
        if (!id || !["open", "in_progress", "completed", "blocked"].includes(status ?? "")) {
          return NextResponse.json({ error: "Choose a task and valid task status." }, { status: 400 });
        }
        const task = db.prepare("SELECT application_id,assigned_to FROM preparation_tasks WHERE id=?").get(id) as
          | { application_id: string; assigned_to: string | null }
          | undefined;
        if (!task || !accessibleFiling(actor, task.application_id) || (!adminRoles.includes(actor.role as typeof adminRoles[number]) && task.assigned_to !== actor.id)) {
          return NextResponse.json({ error: "Task not found or not assigned to you." }, { status: 404 });
        }
        db.prepare("UPDATE preparation_tasks SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status, id);
        recordAudit(actor.id, "task.updated", id, { status });
        return NextResponse.json({ ok: true, message: "Task status updated." });
      }
      case "invoice.create": {
        requireRole(actor, [...adminRoles]);
        const customerId = text(data, "customerId", 64);
        const filingId = text(data, "filingId", 64);
        const description = text(data, "description", 240);
        const amountCents = Number(data.amountCents);
        if (!customerId || !description || !Number.isInteger(amountCents) || amountCents < 0 || amountCents > 100_000_000) {
          return NextResponse.json({ error: "Enter a customer, description, and valid invoice amount." }, { status: 400 });
        }
        const customer = db.prepare("SELECT 1 FROM users WHERE id=? AND role='customer'").get(customerId);
        const filing = filingId ? db.prepare("SELECT id,customer_id FROM applications WHERE id=?").get(filingId) as { id: string; customer_id: string } | undefined : undefined;
        if (!customer || (filingId && (!filing || filing.customer_id !== customerId))) return NextResponse.json({ error: "Customer or filing was not found." }, { status: 404 });
        const id = randomUUID();
        db.transaction(() => {
          db.prepare("INSERT INTO invoices (id,customer_id,application_id,amount_cents,description,status,created_by) VALUES (?,?,?,?,?,'outstanding',?)")
            .run(id, customerId, filing?.id ?? null, amountCents, description, actor.id);
          recordAudit(actor.id, "invoice.created", id, { amountCents });
          createNotification({ userId: customerId, category: "billing", title: "Invoice available", message: "A local invoice record is available in your account.", href: "/payments", sourceKey: `invoice-created:${id}` });
        })();
        return NextResponse.json({ ok: true, invoiceId: id, message: "Invoice saved locally; no payment was charged." }, { status: 201 });
      }
      case "message.create": {
        const filing = accessibleFiling(actor, text(data, "filingId", 64) ?? undefined);
        if (!filing) return NextResponse.json({ error: "No accessible filing is available for this message." }, { status: 404 });
        const body = text(data, "message", 4000);
        if (!body) return NextResponse.json({ error: "Enter a message of up to 4,000 characters." }, { status: 400 });
        let recipientId: string;
        if (actor.role === "customer") {
          requireRole(actor, [...customerRoles]);
          if (!filing.assigned_preparer_id) return NextResponse.json({ error: "A staff member must be assigned before secure messaging is available." }, { status: 409 });
          recipientId = filing.assigned_preparer_id;
        } else {
          requireRole(actor, [...staffRoles]);
          recipientId = filing.customer_id;
        }
        const id = randomUUID();
        db.transaction(() => {
          db.prepare("INSERT INTO messages (id,application_id,sender_id,recipient_id,body) VALUES (?,?,?,?,?)")
            .run(id, filing.id, actor.id, recipientId, body);
          recordAudit(actor.id, "message.created", id, { applicationId: filing.id });
          createNotification({ userId: recipientId, category: "messages", title: "New secure message", message: "You have a new message in your tax workspace.", href: actor.role === "customer" ? "/workspace" : "/messages", sourceKey: `message:${id}` });
        })();
        return NextResponse.json({ ok: true, message: "Secure message saved." }, { status: 201 });
      }
      case "support.create": {
        requireRole(actor, [...customerRoles]);
        const subject = text(data, "subject", 160);
        const body = text(data, "message", 4000);
        const category = text(data, "category", 32) ?? "general";
        if (!subject || !body) return NextResponse.json({ error: "Enter a subject and a message." }, { status: 400 });
        if (!["general","account","documents","filing","billing"].includes(category)) return NextResponse.json({ error: "Choose a valid support category." }, { status: 400 });
        const id = randomUUID();
        db.transaction(() => {
          db.prepare("INSERT INTO support_requests (id,customer_id,subject,body,category,priority) VALUES (?,?,?,?,?,'normal')").run(id, actor.id, subject, body, category);
          recordAudit(actor.id, "support.created", id);
          const administrators = db.prepare("SELECT id FROM users WHERE role IN ('administrator','super_administrator')").all() as Array<{ id: string }>;
          for (const admin of administrators) createNotification({ userId: admin.id, category: "support", title: "New support request", message: "A customer created a local support case.", href: "/support", sourceKey: `support-created:${id}:${admin.id}` });
        })();
        return NextResponse.json({ ok: true, message: "Support request saved." }, { status: 201 });
      }
      case "support.update": {
        requireRole(actor, [...staffRoles]);
        const id = text(data, "id", 64);
        const status = text(data, "status", 16);
        const priority = text(data, "priority", 16);
        const staffEmail = text(data, "staffEmail", 254)?.toLowerCase();
        if (!id || (status && !["open","in_progress","resolved","closed"].includes(status)) ||
            (priority && !["low","normal","high","urgent"].includes(priority))) {
          return NextResponse.json({ error: "Choose a case and valid support status/priority." }, { status: 400 });
        }
        const supportCase = db.prepare("SELECT id,customer_id,assigned_staff_id FROM support_requests WHERE id=?").get(id) as
          | { id: string; customer_id: string; assigned_staff_id: string | null } | undefined;
        if (!supportCase || (!adminRoles.includes(actor.role as typeof adminRoles[number]) && supportCase.assigned_staff_id !== actor.id)) {
          return NextResponse.json({ error: "Support case not found or not assigned to you." }, { status: 404 });
        }
        let assignedStaffId: string | null = null;
        if (staffEmail) {
          if (!adminRoles.includes(actor.role as typeof adminRoles[number])) return NextResponse.json({ error: "Only administrators can assign support cases." }, { status: 403 });
          const staff = db.prepare("SELECT id FROM users WHERE email=? AND is_active=1 AND role IN ('tax_preparer','tax_reviewer','administrator','super_administrator')").get(staffEmail) as { id: string } | undefined;
          if (!staff) return NextResponse.json({ error: "Choose an active staff account." }, { status: 400 });
          assignedStaffId = staff.id;
        }
        db.transaction(() => {
          db.prepare(`UPDATE support_requests SET status=COALESCE(?,status),priority=COALESCE(?,priority),
            assigned_staff_id=COALESCE(?,assigned_staff_id),
            resolved_at=CASE WHEN ?='resolved' THEN CURRENT_TIMESTAMP WHEN ? IN ('open','in_progress') THEN NULL ELSE resolved_at END
            WHERE id=?`).run(status, priority, assignedStaffId, status, status, id);
          recordAudit(actor.id, "support.updated", id, { status: status ?? null, priority: priority ?? null, assigned: Boolean(assignedStaffId) });
          if (assignedStaffId) createNotification({ userId: assignedStaffId, category: "support", title: "Support case assigned", message: "A customer support case was assigned to you.", href: "/support", sourceKey: `support-assigned:${id}:${randomUUID()}` });
        })();
        return NextResponse.json({ ok: true, message: "Support case updated." });
      }
      case "support.reply": {
        const id = text(data, "id", 64);
        const body = text(data, "message", 4000);
        const internal = data.internal === true;
        if (!id || !body) return NextResponse.json({ error: "Choose a case and enter a message." }, { status: 400 });
        const supportCase = db.prepare("SELECT id,customer_id,assigned_staff_id FROM support_requests WHERE id=?").get(id) as
          | { id: string; customer_id: string; assigned_staff_id: string | null } | undefined;
        if (!supportCase) return NextResponse.json({ error: "Support case not found." }, { status: 404 });
        let visibility: "customer" | "internal" = "customer";
        let recipientId = supportCase.customer_id;
        if (actor.role === "customer") {
          requireRole(actor, [...customerRoles]);
          if (supportCase.customer_id !== actor.id || internal) return NextResponse.json({ error: "Support case not found." }, { status: 404 });
        } else {
          requireRole(actor, [...staffRoles]);
          if (!adminRoles.includes(actor.role as typeof adminRoles[number]) && supportCase.assigned_staff_id !== actor.id) return NextResponse.json({ error: "Support case not found or not assigned to you." }, { status: 404 });
          visibility = internal ? "internal" : "customer";
          recipientId = supportCase.customer_id;
        }
        const replyId = randomUUID();
        db.transaction(() => {
          if (actor.role === "customer") {
            db.prepare("UPDATE support_requests SET status=CASE WHEN status IN ('resolved','closed') THEN 'open' ELSE status END,resolved_at=NULL WHERE id=?").run(id);
          }
          db.prepare("INSERT INTO support_messages (id,request_id,author_id,visibility,body) VALUES (?,?,?,?,?)")
            .run(replyId, id, actor.id, visibility, body);
          recordAudit(actor.id, visibility === "internal" ? "support.internal_note" : "support.reply", id);
          if (visibility === "customer" && actor.role !== "customer") createNotification({ userId: recipientId, category: "support", title: "Support replied", message: "Your support case has a new response.", href: "/help", sourceKey: `support-reply:${replyId}` });
          if (visibility === "customer" && actor.role === "customer") {
            if (supportCase.assigned_staff_id) createNotification({ userId: supportCase.assigned_staff_id, category: "support", title: "Customer replied to support", message: "An assigned support case has a new customer response.", href: "/support-queue", sourceKey: `support-customer-reply:${replyId}` });
            else {
              const admins = db.prepare("SELECT id FROM users WHERE role IN ('administrator','super_administrator')").all() as Array<{ id: string }>;
              for (const admin of admins) createNotification({ userId: admin.id, category: "support", title: "Customer replied to support", message: "A support case has a new customer response.", href: "/support", sourceKey: `support-customer-reply:${replyId}:${admin.id}` });
            }
          }
        })();
        return NextResponse.json({ ok: true, message: "Support response saved locally." }, { status: 201 });
      }
      case "notification.read": {
        const id = text(data, "id", 64);
        if (!id) return NextResponse.json({ error: "Choose a notification." }, { status: 400 });
        const updated = db.prepare("UPDATE user_notifications SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE id=? AND user_id=?").run(id, actor.id);
        if (!updated.changes) return NextResponse.json({ error: "Notification not found." }, { status: 404 });
        return NextResponse.json({ ok: true, message: "Notification marked as read." });
      }
      case "notification.read-all": {
        db.prepare("UPDATE user_notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=? AND read_at IS NULL").run(actor.id);
        return NextResponse.json({ ok: true, message: "Notifications marked as read." });
      }
      case "notification.preferences": {
        const category = text(data, "category", 32);
        if (!category || !["application","documents","messages","support","billing","referrals"].includes(category) || typeof data.enabled !== "boolean") {
          return NextResponse.json({ error: "Choose a valid notification category and preference." }, { status: 400 });
        }
        db.prepare(`INSERT INTO notification_preferences (user_id,category,enabled) VALUES (?,?,?)
          ON CONFLICT(user_id,category) DO UPDATE SET enabled=excluded.enabled,updated_at=CURRENT_TIMESTAMP`)
          .run(actor.id, category, data.enabled ? 1 : 0);
        recordAudit(actor.id, "notification.preference_updated", actor.id, { category, enabled: data.enabled });
        return NextResponse.json({ ok: true, message: "Notification preference saved." });
      }
      case "staff.update": {
        requireRole(actor, [...adminRoles]);
        const id = text(data, "id", 64);
        const role = text(data, "role", 32);
        if (!id || !role || !["tax_preparer","tax_reviewer","administrator","super_administrator"].includes(role) || typeof data.isActive !== "boolean") {
          return NextResponse.json({ error: "Choose a staff account, supported role, and active state." }, { status: 400 });
        }
        if (id === actor.id) return NextResponse.json({ error: "You cannot change your own role or access state." }, { status: 409 });
        if (actor.role !== "super_administrator" && ["administrator","super_administrator"].includes(role)) {
          return NextResponse.json({ error: "Only a super-administrator can grant administrator privileges." }, { status: 403 });
        }
        const target = db.prepare("SELECT role,is_active FROM users WHERE id=? AND role IN ('tax_preparer','tax_reviewer','administrator','super_administrator')").get(id) as
          | { role: string; is_active: number } | undefined;
        if (!target) return NextResponse.json({ error: "Staff account not found." }, { status: 404 });
        if (actor.role !== "super_administrator" && ["administrator","super_administrator"].includes(target.role)) {
          return NextResponse.json({ error: "You cannot change this account's access level." }, { status: 403 });
        }
        if (target.role === "super_administrator" && (role !== "super_administrator" || !data.isActive)) {
          const activeSupers = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='super_administrator' AND is_active=1").get() as { count: number };
          if (target.is_active && activeSupers.count <= 1) return NextResponse.json({ error: "The last active super-administrator cannot be suspended or demoted." }, { status: 409 });
        }
        db.transaction(() => {
          db.prepare("UPDATE users SET role=?,is_active=? WHERE id=?").run(role, data.isActive ? 1 : 0, id);
          if (!data.isActive) revokeUserSessions(id);
          recordAudit(actor.id, "staff.access_updated", id, { fromRole: target.role, toRole: role, active: data.isActive });
        }).immediate();
        return NextResponse.json({ ok: true, message: `Staff account ${data.isActive ? "updated" : "suspended"}; active sessions were revoked if access was suspended.` });
      }
      case "lead.update": {
        requireRole(actor, [...adminRoles]);
        const id = text(data, "id", 64);
        const status = text(data, "status", 32);
        const internalNote = text(data, "internalNote", 2000) ?? "";
        const staffEmail = text(data, "staffEmail", 254);
        const appointment = text(data, "appointmentAt", 64);
        const timezone = text(data, "timezone", 80);
        if (!id || !["New", "Contacted", "Qualified", "Closed"].includes(status ?? "")) {
          return NextResponse.json({ error: "Choose a lead and a valid status." }, { status: 400 });
        }
        const lead = db.prepare("SELECT id,assigned_staff_id FROM leads WHERE id=?").get(id) as { id: string; assigned_staff_id: string | null } | undefined;
        if (!lead) return NextResponse.json({ error: "Lead not found." }, { status: 404 });
        let staffId: string | null = null;
        if (staffEmail) {
          const staff = db.prepare("SELECT id FROM users WHERE email=? AND is_active=1 AND role IN ('tax_preparer','tax_reviewer','administrator','super_administrator')")
            .get(staffEmail.toLowerCase()) as { id: string } | undefined;
          if (!staff) return NextResponse.json({ error: "Assigned staff email was not found." }, { status: 400 });
          staffId = staff.id;
        }
        let appointmentAt: string | null = null;
        if (appointment) {
          appointmentAt = timezone ? zonedLocalToUtc(appointment, timezone) : null;
          if (!appointmentAt) return NextResponse.json({ error: "Provide a valid local appointment time and IANA time zone; nonexistent daylight-saving times are not accepted." }, { status: 400 });
        }
        const updated = db.transaction(() => {
          const assignedStaffId = staffId ?? lead.assigned_staff_id;
          if (appointmentAt && assignedStaffId) {
            const conflict = db.prepare("SELECT 1 FROM leads WHERE id<>? AND assigned_staff_id=? AND appointment_at=? AND status NOT IN ('Closed','Converted')").get(id, assignedStaffId, appointmentAt);
            if (conflict) return false;
          }
          db.prepare("UPDATE leads SET status=?,internal_note=COALESCE(NULLIF(?,''),internal_note),assigned_staff_id=COALESCE(?,assigned_staff_id),appointment_at=COALESCE(?,appointment_at),appointment_timezone=COALESCE(?,appointment_timezone) WHERE id=?")
            .run(status, internalNote, staffId, appointmentAt, appointmentAt ? timezone : null, id);
          recordAudit(actor.id, "lead.updated", id, { status, assigned: Boolean(staffId), appointmentSet: Boolean(appointmentAt) });
          return true;
        }).immediate();
        if (!updated) return NextResponse.json({ error: "That staff member already has an appointment at the selected time." }, { status: 409 });
        return NextResponse.json({ ok: true, message: "Lead updated." });
      }
      case "referral.campaign.create": {
        requireRole(actor, [...adminRoles]);
        const name = text(data, "name", 100);
        const terms = text(data, "terms", 2000);
        const rewardType = text(data, "rewardType", 16);
        const qualifyingEvent = text(data, "qualifyingEvent", 40);
        const rewardValue = Number(data.rewardValue);
        const maxRewards = data.maxRewards === "" || data.maxRewards === undefined ? null : Number(data.maxRewards);
        const enabled = data.enabled === "true" || data.enabled === true;
        if (!name || !terms || !["fixed", "percentage"].includes(rewardType ?? "") ||
            !["application_completed", "invoice_paid"].includes(qualifyingEvent ?? "") ||
            !Number.isFinite(rewardValue) || rewardValue <= 0 ||
            (rewardType === "percentage" && rewardValue > 100) ||
            (maxRewards !== null && (!Number.isInteger(maxRewards) || maxRewards < 1))) {
          return NextResponse.json({ error: "Check campaign name, reward type/value, qualifying event, terms, and reward limit." }, { status: 400 });
        }
        const id = randomUUID();
        db.transaction(() => {
          db.prepare("INSERT INTO referral_campaigns (id,name,enabled,reward_type,reward_value,qualifying_event,max_rewards,terms) VALUES (?,?,?,?,?,?,?,?)")
            .run(id, name, enabled ? 1 : 0, rewardType, rewardValue, qualifyingEvent, maxRewards, terms);
          recordAudit(actor.id, "referral.campaign_created", id, { enabled, rewardType, rewardValue });
        })();
        return NextResponse.json({ ok: true, message: "Referral campaign created." }, { status: 201 });
      }
      case "referral.update": {
        requireRole(actor, [...adminRoles]);
        const id = text(data, "id", 64);
        const status = text(data, "status", 16);
        if (!id || !["qualified", "rejected"].includes(status ?? "")) {
          return NextResponse.json({ error: "Choose a referral and mark it qualified or rejected." }, { status: 400 });
        }
        const result = db.transaction(() => {
          const updated = db.prepare("UPDATE referrals SET status=?,qualified_at=CASE WHEN ?='qualified' THEN CURRENT_TIMESTAMP ELSE qualified_at END WHERE id=? AND status='pending'")
            .run(status, status, id);
          if (updated.changes === 1) recordAudit(actor.id, "referral.reviewed", id, { status });
          return updated;
        })();
        if (result.changes !== 1) return NextResponse.json({ error: "Referral not found or no longer pending review." }, { status: 409 });
        return NextResponse.json({ ok: true, message: "Referral reviewed." });
      }
      case "referral.approve": {
        requireRole(actor, [...adminRoles]);
        const id = text(data, "id", 64);
        if (!id) return NextResponse.json({ error: "Referral ID is required." }, { status: 400 });
        const outcome = db.transaction((): { kind: "approved"; amount: number } | { kind: string } => {
          const referral = db.prepare(`
            SELECT r.id,r.referrer_id,r.referred_user_id,r.campaign_id,c.enabled,c.reward_type,c.reward_value,c.max_rewards
            FROM referrals r JOIN referral_campaigns c ON c.id=r.campaign_id
            WHERE r.id=? AND r.status='qualified'
          `).get(id) as {
            id: string; referrer_id: string; referred_user_id: string | null; campaign_id: string;
            enabled: number; reward_type: string; reward_value: number; max_rewards: number | null;
          } | undefined;
          if (!referral || !referral.referred_user_id) return { kind: "not-qualified" };
          if (!referral.enabled) return { kind: "campaign-disabled" };
          if (referral.max_rewards !== null) {
            const approved = db.prepare("SELECT COUNT(*) AS count FROM referrals WHERE campaign_id=? AND status='approved'").get(referral.campaign_id) as { count: number };
            if (approved.count >= referral.max_rewards) return { kind: "reward-limit" };
          }
          let amount = referral.reward_value;
          if (referral.reward_type === "percentage") {
            const paid = db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS cents FROM invoices WHERE customer_id=? AND status='paid'").get(referral.referred_user_id) as { cents: number };
            if (paid.cents <= 0) return { kind: "paid-invoice-required" };
            amount = Math.round(paid.cents * referral.reward_value) / 10000;
          }
          if (!Number.isFinite(amount) || amount <= 0) return { kind: "invalid-reward" };
          const updated = db.prepare("UPDATE referrals SET status='approved' WHERE id=? AND status='qualified'").run(id);
          if (updated.changes !== 1) return { kind: "conflict" };
          db.prepare("INSERT INTO referral_ledger (id,referral_id,user_id,entry_type,amount,idempotency_key,note,created_by) VALUES (?,?,?,'credit',?,?,?,?)")
            .run(randomUUID(), id, referral.referrer_id, amount, `${id}:approved-credit-v1`, "Local demo credit; not a cash payout.", actor.id);
          recordAudit(actor.id, "referral.approved", id, { amount });
          createNotification({ userId: referral.referrer_id, category: "referrals", title: "Referral credit approved", message: "A local referral credit was added to your account ledger.", href: "/referrals", sourceKey: `referral-approved:${id}` });
          return { kind: "approved", amount };
        }).immediate();
        if (outcome.kind !== "approved") {
          const messages: Record<string, string> = {
            "not-qualified": "Only a qualified referral can be approved.",
            "campaign-disabled": "The referral campaign is disabled.",
            "reward-limit": "The campaign reward limit has been reached.",
            "paid-invoice-required": "A paid invoice is required to calculate a percentage reward.",
            "invalid-reward": "The calculated reward is invalid.",
            conflict: "Referral changed before approval; reload the referral list.",
          };
          return NextResponse.json({ error: messages[outcome.kind] ?? "Referral approval could not be completed." }, { status: 409 });
        }
        return NextResponse.json({ ok: true, message: "Referral credit approved in the local demo ledger." });
      }
      case "referral.redeem": {
        requireRole(actor, [...customerRoles]);
        const creditId = text(data, "creditId", 64);
        if (!creditId) return NextResponse.json({ error: "Select a local credit to redeem." }, { status: 400 });
        const outcome = db.transaction(() => {
          const credit = db.prepare("SELECT id,referral_id,amount FROM referral_ledger WHERE id=? AND user_id=? AND entry_type='credit'")
            .get(creditId, actor.id) as { id: string; referral_id: string; amount: number } | undefined;
          if (!credit) return "credit-not-found";
          const existing = db.prepare("SELECT 1 FROM referral_redemptions WHERE ledger_entry_id=?").get(credit.id);
          if (existing) return "already-redeemed";
          if (!Number.isFinite(credit.amount) || credit.amount <= 0) return "invalid-credit";
          const redemptionId = randomUUID();
          const ledgerId = randomUUID();
          db.prepare("INSERT INTO referral_redemptions (id,user_id,ledger_entry_id,amount,idempotency_key,created_by) VALUES (?,?,?,?,?,?)")
            .run(redemptionId, actor.id, credit.id, credit.amount, `${credit.id}:local-redemption-v1`, actor.id);
          db.prepare("INSERT INTO referral_ledger (id,referral_id,user_id,entry_type,amount,idempotency_key,note,created_by) VALUES (?,?,?,'redemption',?,?,?,?)")
            .run(ledgerId, credit.referral_id, actor.id, credit.amount, `${credit.id}:local-redemption-v1`, "Local credit marked redeemed; not a payment or cash payout.", actor.id);
          recordAudit(actor.id, "referral.credit_redeemed", credit.id, { amount: credit.amount });
          return "redeemed";
        }).immediate();
        if (outcome !== "redeemed") {
          const messages: Record<string, string> = {
            "credit-not-found": "Local credit was not found.",
            "already-redeemed": "This local credit was already redeemed.",
            "invalid-credit": "This local credit cannot be redeemed.",
          };
          return NextResponse.json({ error: messages[outcome] ?? "Redemption could not be completed." }, { status: 409 });
        }
        return NextResponse.json({ ok: true, message: "Credit marked redeemed in the local ledger only. No payment was made." });
      }
      default:
        return NextResponse.json({ error: "Unsupported workflow action." }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof AuthorizationError) return NextResponse.json({ error: error.message }, { status: 403 });
    throw error;
  }
}
