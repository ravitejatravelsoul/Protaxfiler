import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { Actor } from "@/lib/auth";
import { pgRefusal } from "@/lib/pg-errors";
import { withPgActor } from "@/lib/postgres";

// Filing, document, preparation, review and messaging workflows. Authorisation and
// status rules are enforced by the functions in postgres/migrations/0006.

const id = z.string().uuid();
const shortText = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).optional().default("");

const actions = {
  "filing.submit": z.object({ filingId: id }),
  "filing.status": z.object({ filingId: id, status: shortText(40), reason: optionalText(1000) }),
  "filing.external-milestone": z.object({
    filingId: id,
    milestone: z.enum(["authorization_recorded", "submitted", "accepted", "rejected", "completed"]),
    occurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    authorizationSource: optionalText(40),
    reference: optionalText(120),
    note: optionalText(500),
  }),
  "filing.customer-review": z.object({ filingId: id, documentId: id }),
  "filing.request-correction": z.object({ filingId: id, documentId: id, message: shortText(1000) }),
  "filing.reopen": z.object({ filingId: id, reason: shortText(1000) }),
  "document.request-cancel": z.object({ requestId: id, reason: shortText(1000) }),
  "document.request": z.object({
    filingId: id,
    category: z.enum(["W-2", "1099", "1098", "Mortgage interest", "Charitable contributions", "Other supporting document"]),
    instructions: shortText(1000),
  }),
  "document.review": z.object({
    documentId: id,
    decision: z.enum(["approved", "rejected"]),
    note: optionalText(1000),
    checklistVerified: z.union([z.boolean(), z.enum(["true", "false"])]).optional().default(false),
  }),
  "task.create": z.object({ filingId: id, title: shortText(160), details: optionalText(1000) }),
  "task.update": z.object({ taskId: id, status: z.enum(["open", "in_progress", "completed", "blocked"]) }),
  "message.create": z.object({
    filingId: id,
    message: shortText(4000),
    internal: z.union([z.boolean(), z.enum(["true", "false"])]).optional().default(false),
  }),
  "message.read": z.object({ filingId: id, messageId: id }),
} as const;

type FilingAction = keyof typeof actions;

export function isFilingAction(action: string): action is FilingAction {
  return Object.prototype.hasOwnProperty.call(actions, action);
}

export async function postPostgresFilingAction(actor: Actor, action: FilingAction, raw: Record<string, unknown>): Promise<NextResponse> {
  const parsed = actions[action].safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Check the values you entered." }, { status: 400 });
  // Each schema above guarantees the fields its branch reads.
  const data = parsed.data as Record<string, string | boolean>;
  const yes = (value: string | boolean) => value === true || value === "true";
  const run = (sql: string, values: unknown[]) => withPgActor(actor.id, (client) => client.query(sql, values));
  const done = (message: string, status = 200) => NextResponse.json({ ok: true, message }, { status });
  try {
    switch (action) {
      case "filing.submit":
        await run("SELECT app_submit_filing($1)", [data.filingId]);
        return done("Filing submitted for staff review. This does not file a return with a tax authority.");
      case "filing.status":
        await run("SELECT app_transition_filing($1,$2,$3)", [data.filingId, data.status, data.reason]);
        return done("Filing status updated.");
      case "filing.external-milestone":
        await run("SELECT app_record_external_filing_milestone($1,$2,$3::date,$4,$5,$6)", [
          data.filingId, data.milestone, data.occurredOn, data.authorizationSource, data.reference, data.note,
        ]);
        return done("External tax-software milestone recorded. No return was submitted by this application.");
      case "filing.customer-review":
        await run("SELECT app_customer_return_decision($1,$2,'acknowledged','')", [data.filingId, data.documentId]);
        return done("Review receipt acknowledged locally. This is not a signature or filing authorization.");
      case "filing.request-correction":
        await run("SELECT app_customer_return_decision($1,$2,'changes_requested',$3)", [data.filingId, data.documentId, data.message]);
        return done("Correction request sent to your tax professional.");
      case "filing.reopen":
        await run("SELECT app_reopen_return($1,$2)", [data.filingId, data.reason]);
        return done("Return reopened for correction. Earlier versions and receipts are unchanged, and no filed return was amended.");
      case "document.request-cancel":
        await run("SELECT app_cancel_document_request($1,$2)", [data.requestId, data.reason]);
        return done("Document request cancelled.");
      case "document.request":
        await run("SELECT app_request_document($1,$2,$3,$4)", [randomUUID(), data.filingId, data.category, data.instructions]);
        return done("Additional document request saved.", 201);
      case "document.review":
        await run("SELECT app_review_document($1,$2,$3,$4)", [data.documentId, data.decision, data.note, yes(data.checklistVerified)]);
        return done(`Document ${data.decision}.`);
      case "task.create":
        await run("SELECT app_create_task($1,$2,$3,$4)", [randomUUID(), data.filingId, data.title, data.details]);
        return done("Preparation task saved.", 201);
      case "task.update":
        await run("SELECT app_update_task($1,$2)", [data.taskId, data.status]);
        return done("Task status updated.");
      case "message.create":
        await run("SELECT app_post_message($1,$2,$3,$4)", [randomUUID(), data.filingId, data.message, yes(data.internal)]);
        return done(yes(data.internal) ? "Internal note saved. The customer cannot see it." : "Secure message saved. No email was sent.", 201);
      case "message.read":
        await run("SELECT app_mark_messages_read($1,$2)", [data.filingId, data.messageId]);
        return done("Conversation marked as read.");
    }
  } catch (error) {
    const refusal = pgRefusal(error);
    if (refusal) return refusal;
    console.error("PostgreSQL filing action failed", { action, errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "PostgreSQL workflow update failed." }, { status: 503 });
  }
}

const staffRoles = ["tax_preparer", "tax_reviewer", "administrator", "super_administrator"];

export function isFilingResource(resource: string | null): boolean {
  return resource === "documents" || resource === "messages" || resource === "tasks";
}

export async function getPostgresFilingResource(actor: Actor, resource: string | null, request: NextRequest): Promise<NextResponse> {
  const staff = staffRoles.includes(actor.role);
  const requested = request.nextUrl.searchParams.get("applicationId");
  const applicationId = requested && id.safeParse(requested).success ? requested : null;
  const notFound = () => NextResponse.json({ error: "Filing not found or not assigned to you." }, { status: 404 });
  if (requested && !applicationId) return notFound();

  if (resource === "tasks") {
    if (!staff) return NextResponse.json({ error: "You are not authorized to perform this action." }, { status: 403 });
    const tasks = await withPgActor(actor.id, async (client) => (await client.query(
      `SELECT t.id,t.application_id,t.title,t.details,t.status,t.assigned_to,t.created_at,a.tax_year
        FROM preparation_tasks t JOIN applications a ON a.id=t.application_id
        WHERE $1::uuid IS NULL OR t.application_id=$1 ORDER BY t.created_at LIMIT 300`, [applicationId])).rows);
    return NextResponse.json({ applications: [], tasks });
  }

  const data = await withPgActor(actor.id, async (client) => {
    if (applicationId && !(await client.query("SELECT 1 FROM applications WHERE id=$1", [applicationId])).rowCount) return null;
    if (resource === "documents") {
      if (!applicationId) return null;
      const documents = await client.query(`SELECT id,category,tax_year,safe_name,mime_type,byte_size,sha256,status,review_note,
          version_number,replaces_document_id,request_id,scan_engine,created_at,reviewed_at
        FROM documents WHERE application_id=$1 ORDER BY category,created_at DESC`, [applicationId]);
      const requests = await client.query(`SELECT id,category,instructions,status,cancel_reason,cancelled_at,created_at FROM document_requests
        WHERE application_id=$1 AND ($2 OR status IN ('open','cancelled')) ORDER BY created_at`, [applicationId, staff]);
      const reviews = await client.query(`SELECT id,document_id,version_number,stage,decision,note,checklist_verified,created_at
        FROM return_reviews WHERE application_id=$1 ORDER BY created_at DESC`, [applicationId]);
      return { documents: documents.rows, requests: requests.rows, reviews: reviews.rows, postgres: true };
    }
    const conversations = await conversationSummaries(client, actor);
    if (!applicationId) return { conversations };
    const messages = await client.query(`SELECT m.id,m.sender_id,m.sender_name,m.sender_role,m.body,m.visibility,m.created_at,
        (m.sender_id<>$2 AND (r.last_read_at IS NULL OR m.created_at>r.last_read_at)) AS unread
      FROM application_messages m
      LEFT JOIN message_reads r ON r.application_id=m.application_id AND r.user_id=$2
      WHERE m.application_id=$1 ORDER BY m.created_at DESC LIMIT 200`, [applicationId, actor.id]);
    return { conversations, messages: messages.rows.reverse(), actorId: actor.id };
  });
  return data ? NextResponse.json(data) : notFound();
}

/** One row per filing the actor can see, with the number of messages not yet read. */
export async function conversationSummaries(client: PoolClient, actor: Actor, filingIds: string[] | null = null) {
  const result = await client.query<{ id: string; tax_year: number; filing_type: string; status: string; assigned: boolean; unread: number }>(
    `SELECT a.id,a.tax_year,a.filing_type,a.status,(a.assigned_preparer_id IS NOT NULL) AS assigned,
        (count(m.id) FILTER (WHERE m.sender_id<>$1 AND (r.last_read_at IS NULL OR m.created_at>r.last_read_at)))::int AS unread
      FROM applications a
      LEFT JOIN application_messages m ON m.application_id=a.id
      LEFT JOIN message_reads r ON r.application_id=a.id AND r.user_id=$1
      WHERE ($2 OR a.customer_id=$1) AND ($3::uuid[] IS NULL OR a.id=ANY($3::uuid[]))
      GROUP BY a.id ORDER BY a.tax_year DESC,a.created_at DESC LIMIT 300`,
    [actor.id, actor.role !== "customer", filingIds]);
  return result.rows;
}
