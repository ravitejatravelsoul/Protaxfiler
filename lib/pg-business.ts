import { randomBytes, randomUUID } from "node:crypto";
import { clientAddress } from "@/lib/client-address.mjs";
import { paginate, pageRequest, pagination } from "@/lib/pg-pagination";
import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { Actor } from "@/lib/auth";
import { sha256 } from "@/lib/pg-auth";
import { pgRefusal } from "@/lib/pg-errors";
import { resetPasswordUrl } from "@/lib/pg-recovery";
import { localEmailWorkflowsEnabled } from "@/lib/pg-staff";
import { pgQuery, withPgActor } from "@/lib/postgres";

// Notifications, support, CRM, content, billing, referrals and administration.
// Authorisation, status rules and money rules are enforced by the functions in
// postgres/migrations/0007 to 0010; reads are filtered by forced RLS.

const id = z.string().uuid();
const shortText = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).optional().default("");
const email = z.string().trim().toLowerCase().email().max(254);
const optionalEmail = z.union([z.literal(""), email]).optional().default("");
const yes = z.union([z.boolean(), z.enum(["true", "false"])]).optional().default(false)
  .transform((value) => value === true || value === "true");
const cents = z.coerce.number().int().min(-100_000_000).max(100_000_000);

type Outcome = { message: string; status?: number };
type Action = { schema: z.ZodType; run: (client: PoolClient, actor: Actor, data: never, sessionHash: string | null) => Promise<Outcome> };

function action<S extends z.ZodType>(schema: S, run: (client: PoolClient, actor: Actor, data: z.output<S>, sessionHash: string | null) => Promise<Outcome>): Action {
  return { schema, run: run as Action["run"] };
}

class Refusal extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Referral rewards and test payment records never operate outside the local demo. */
function localOnly(what: string) {
  if (!localEmailWorkflowsEnabled()) throw new Refusal(`${what} is disabled outside the local demo.`, 503);
}

/** First name and last initial. */
function shortName(name: string) {
  const [first = "New customer", ...rest] = name.trim().split(/\s+/).filter(Boolean);
  return rest.length ? `${first} ${rest[rest.length - 1][0]}.` : first;
}

async function staffId(client: PoolClient, address: string): Promise<string | null> {
  if (!address) return null;
  const found = await client.query<{ id: string }>("SELECT id FROM users WHERE email=$1 AND role<>'customer' AND is_active", [address]);
  if (!found.rows[0]) throw new Refusal("Assigned staff email was not found.", 400);
  return found.rows[0].id;
}

const actions: Record<string, Action> = {
  "notification.read": action(z.object({ id }), async (client, _actor, data) => {
    await client.query("SELECT app_mark_notification_read($1)", [data.id]);
    return { message: "Notification marked as read." };
  }),
  "notification.read-all": action(z.object({}), async (client) => {
    await client.query("SELECT app_mark_all_notifications_read()");
    return { message: "Notifications marked as read." };
  }),
  "notification.preferences": action(z.object({
    category: z.enum(["application", "documents", "messages", "support", "billing", "referrals", "appointments"]),
    enabled: z.boolean(),
  }), async (client, _actor, data) => {
    await client.query("SELECT app_set_notification_preference($1,$2)", [data.category, data.enabled]);
    return { message: "Notification preference saved." };
  }),

  "support.create": action(z.object({
    subject: shortText(160), message: shortText(4000),
    category: z.enum(["general", "account", "documents", "filing", "billing"]).default("general"),
  }), async (client, _actor, data) => {
    await client.query("SELECT app_create_support_request($1,$2,$3,$4)", [randomUUID(), data.subject, data.message, data.category]);
    return { message: "Support case saved. No email was sent.", status: 201 };
  }),
  "support.update": action(z.object({
    id, status: z.enum(["open", "in_progress", "resolved", "closed"]),
    priority: z.enum(["low", "normal", "high", "urgent"]), staffEmail: optionalEmail,
  }), async (client, _actor, data) => {
    const assignee = await staffId(client, data.staffEmail);
    await client.query("SELECT app_update_support_request($1,$2,$3,$4)", [data.id, data.status, data.priority, assignee]);
    return { message: "Support case updated." };
  }),
  "support.reply": action(z.object({ id, message: shortText(4000), internal: yes }), async (client, _actor, data) => {
    await client.query("SELECT app_reply_support_request($1,$2,$3,$4)", [data.id, randomUUID(), data.message, data.internal]);
    return { message: data.internal ? "Internal note saved. The customer cannot see it." : "Support response saved.", status: 201 };
  }),

  "lead.update": action(z.object({
    id, status: z.enum(["New", "Contacted", "Qualified", "Closed"]), staffEmail: optionalEmail, internalNote: optionalText(2000),
  }), async (client, _actor, data) => {
    const assignee = await staffId(client, data.staffEmail);
    await client.query("SELECT app_update_lead($1,$2,$3,$4)", [data.id, data.status, assignee, data.internalNote]);
    return { message: "Lead updated." };
  }),
  "appointment.schedule": action(z.object({
    leadId: id, appointmentAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/), timezone: shortText(80),
    minutes: z.coerce.number().int().min(15).max(180).default(30),
  }), async (client, _actor, data) => {
    await client.query("SELECT app_schedule_appointment($1,$2,$3::timestamp,$4,$5)",
      [randomUUID(), data.leadId, data.appointmentAt, data.timezone, data.minutes]);
    return { message: "Appointment saved. No invitation was sent." };
  }),
  "appointment.cancel": action(z.object({ appointmentId: id, reason: shortText(500) }), async (client, _actor, data) => {
    await client.query("SELECT app_cancel_appointment($1,$2)", [data.appointmentId, data.reason]);
    return { message: "Appointment cancelled." };
  }),
  "lead.convert": action(z.object({ id }), async (client, _actor, data) => {
    await client.query("SELECT app_convert_lead($1)", [data.id]);
    return { message: "Lead linked to the customer account." };
  }),

  "invoice.create": action(z.object({
    requestId: id, customerId: id, filingId: z.union([z.literal(""), id]).optional().default(""),
    description: shortText(240), amountCents: cents,
    issueDate: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional().default(""),
    dueDate: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional().default(""),
  }), async (client, _actor, data, sessionHash) => {
    if (!sessionHash) throw new Refusal("Sign in again before recording an invoice.", 401);
    const issueDate = data.issueDate || (await client.query<{ date: string }>("SELECT CURRENT_DATE::text AS date")).rows[0].date;
    await client.query("SELECT app_create_invoice_commercial($1,$2,$3,$4,$5,$6::date,$7::date,$8)",
      [data.requestId, data.customerId, data.filingId || null, data.description, data.amountCents,
        issueDate, data.dueDate || null, sessionHash]);
    return { message: "Invoice saved. No payment was requested or collected.", status: 201 };
  }),
  "invoice.adjust": action(z.object({
    requestId: id, invoiceId: id, kind: z.enum(["charge", "adjustment", "discount"]), amountCents: cents, description: shortText(240),
  }), async (client, _actor, data, sessionHash) => {
    if (!sessionHash) throw new Refusal("Sign in again before adjusting an invoice.", 401);
    await client.query("SELECT app_adjust_invoice_commercial($1,$2,$3,$4,$5,$6)",
      [data.requestId, data.invoiceId, data.kind, data.amountCents, data.description, sessionHash]);
    return { message: "Invoice entry recorded." };
  }),
  "invoice.payment": action(z.object({ requestId: id, invoiceId: id, amountCents: cents }), async (client, _actor, data) => {
    localOnly("Recording test payments");
    await client.query("SELECT app_record_test_payment($1,$2,$3)", [data.requestId, data.invoiceId, data.amountCents]);
    return { message: "Manual test payment recorded. No money moved." };
  }),
  "invoice.payment.report": action(z.object({
    requestId: id, invoiceId: id, paymentMethod: z.enum(["zelle", "ach"]),
    amountCents: z.number().int().min(1).max(100_000_000),
    receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reference: shortText(120),
  }), async (client, _actor, data) => {
    await client.query("SELECT app_report_external_payment($1,$2,$3,$4,$5,$6::date,$7)", [
      randomUUID(), data.requestId, data.invoiceId, data.paymentMethod, data.amountCents, data.receivedOn, data.reference,
    ]);
    return { message: "Payment report saved for staff verification. The invoice is not marked paid yet.", status: 201 };
  }),
  "invoice.payment.resolve": action(z.object({
    reportId: id, decision: z.enum(["verify", "reject"]), reason: optionalText(500),
  }), async (client, _actor, data, sessionHash) => {
    if (!sessionHash) throw new Refusal("Sign in again before resolving a payment report.", 401);
    await client.query("SELECT app_resolve_external_payment($1,$2,$3,$4)",
      [data.reportId, data.decision, data.reason, sessionHash]);
    return { message: data.decision === "verify" ? "Payment verified and recorded in the invoice ledger." : "Payment report rejected." };
  }),
  "invoice.payment.reverse": action(z.object({ reportId: id, reason: shortText(500) }),
    async (client, _actor, data, sessionHash) => {
      if (!sessionHash) throw new Refusal("Sign in again before reversing a payment.", 401);
      await client.query("SELECT app_reverse_external_payment($1,$2,$3)", [data.reportId, data.reason, sessionHash]);
      return { message: "Payment reversal recorded in the invoice ledger." };
    }),
  "invoice.redeem-credit": action(z.object({ requestId: id, invoiceId: id, amountCents: cents }), async (client, _actor, data) => {
    await client.query("SELECT app_redeem_credit($1,$2,$3)", [data.requestId, data.invoiceId, data.amountCents]);
    return { message: "Referral credit applied to the invoice." };
  }),
  "invoice.cancel": action(z.object({ invoiceId: id, reason: shortText(500) }), async (client, _actor, data, sessionHash) => {
    if (!sessionHash) throw new Refusal("Sign in again before cancelling an invoice.", 401);
    await client.query("SELECT app_cancel_invoice_commercial($1,$2,$3)", [data.invoiceId, data.reason, sessionHash]);
    return { message: "Invoice cancelled; applied credits and verified payment records were reversed." };
  }),
  "payment.checkout": action(z.object({}), async () => {
    throw new Refusal("Online payment is disabled: no payment provider is connected.", 503);
  }),

  "referral.campaign.create": action(z.object({
    name: shortText(100), terms: shortText(2000), rewardType: z.enum(["fixed", "percentage"]),
    // Dollars for fixed rewards, percent for percentage rewards; at most two decimals.
    rewardValue: z.string().trim().regex(/^\d{1,7}(\.\d{1,2})?$/),
    qualifyingEvent: z.enum(["account_verified", "return_acknowledged", "invoice_paid"]),
    maxRewards: z.union([z.literal(""), z.coerce.number().int().min(1).max(100_000)]).optional().default(""),
    enabled: yes,
    startsOn: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional().default(""),
    endsOn: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional().default(""),
  }), async (client, _actor, data) => {
    if (data.enabled) localOnly("Enabling referral rewards");
    const [whole, fraction = ""] = data.rewardValue.split(".");
    const value = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    if (value <= 0 || (data.rewardType === "percentage" && value > 10_000)) throw new Refusal("Check the reward value.", 400);
    await client.query("SELECT app_create_campaign_commercial($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date)", [
      randomUUID(), data.name, data.terms, data.rewardType, value, data.qualifyingEvent,
      data.maxRewards === "" ? null : data.maxRewards, data.enabled, data.startsOn || null, data.endsOn || null,
    ]);
    return { message: "Referral campaign created.", status: 201 };
  }),
  "referral.campaign.update": action(z.object({ id, enabled: yes }), async (client, _actor, data) => {
    if (data.enabled) localOnly("Enabling referral rewards");
    await client.query("SELECT app_set_campaign_enabled_commercial($1,$2)", [data.id, data.enabled]);
    return { message: data.enabled ? "Campaign enabled." : "Campaign disabled." };
  }),
  "referral.update": action(z.object({ id, status: z.enum(["qualified", "rejected"]) }), async (client, _actor, data) => {
    await client.query("SELECT app_review_referral($1,$2)", [data.id, data.status]);
    return { message: "Referral reviewed." };
  }),
  "referral.approve": action(z.object({ id }), async (client, _actor, data) => {
    localOnly("Approving referral rewards");
    await client.query("SELECT app_approve_referral($1)", [data.id]);
    return { message: "Referral credit approved in the local ledger." };
  }),
  "referral.reverse": action(z.object({ id, reason: shortText(500) }), async (client, _actor, data) => {
    await client.query("SELECT app_reverse_referral($1,$2)", [data.id, data.reason]);
    return { message: "Referral credit reversed." };
  }),

  "content.save": action(z.object({
    id: z.union([z.literal(""), id]).optional().default(""), kind: z.enum(["service", "faq"]),
    title: shortText(160), body: shortText(2000), position: z.coerce.number().int().min(0).max(1000).default(0), published: yes,
  }), async (client, _actor, data) => {
    await client.query("SELECT app_save_content_item($1,$2,$3,$4,$5,$6)",
      [data.id || randomUUID(), data.kind, data.title, data.body, data.position, data.published]);
    return { message: data.published ? "Content saved and published." : "Draft saved; it is not public." };
  }),
  "content.settings": action(z.object({
    displayName: shortText(120), supportEmail: optionalEmail, supportPhone: optionalText(40),
    legalName: optionalText(160), businessAddress: optionalText(500), websiteUrl: optionalText(254),
    paymentInstructions: optionalText(2000),
  }), async (client, _actor, data, sessionHash) => {
      if (!sessionHash) throw new Refusal("Sign in again before changing company settings.", 401);
      await client.query("SELECT app_save_commercial_settings($1,$2,$3,$4,$5,$6,$7,$8)", [
        data.displayName, data.supportEmail, data.supportPhone, data.legalName, data.businessAddress,
        data.websiteUrl, data.paymentInstructions, sessionHash,
      ]);
      return { message: "Company settings saved." };
    }),

  "mfa-recovery.request": action(z.object({ email, method: shortText(80), evidence: z.string().trim().min(4).max(120) }),
    async (client, _actor, data) => {
      await client.query("SELECT app_request_customer_mfa_recovery($1,$2,$3,$4)", [randomUUID(), data.email, data.method, data.evidence]);
      return { message: "Recovery request recorded. A different super-administrator must approve it.", status: 201 };
    }),
};

// The approval needs the request origin for the captured password link.
const decideSchema = z.object({ id, approve: yes });

export function isBusinessAction(name: string): boolean {
  return name === "mfa-recovery.decide" || Object.prototype.hasOwnProperty.call(actions, name);
}

export async function postPostgresBusinessAction(
  actor: Actor, name: string, raw: Record<string, unknown>, origin: string, sessionHash: string | null = null
): Promise<NextResponse> {
  const invalid = () => NextResponse.json({ error: "Check the values you entered." }, { status: 400 });
  try {
    if (name === "mfa-recovery.decide") {
      const parsed = decideSchema.safeParse(raw);
      if (!parsed.success) return invalid();
      if (parsed.data.approve && !localEmailWorkflowsEnabled()) {
        return NextResponse.json({ error: "Unavailable until an approved email delivery workflow is configured." }, { status: 503 });
      }
      const token = randomBytes(32).toString("base64url");
      await withPgActor(actor.id, (client) => client.query("SELECT app_decide_customer_mfa_recovery($1,$2,$3,$4,$5)", [
        parsed.data.id, parsed.data.approve, sha256(token), Math.floor(Date.now() / 1000) + 60 * 60, resetPasswordUrl(origin, token),
      ]));
      return NextResponse.json({ ok: true, message: parsed.data.approve
        ? "Recovery approved. Old credentials and sessions were removed; a password link is in the local email capture."
        : "Recovery request rejected." });
    }
    const definition = actions[name];
    const parsed = definition.schema.safeParse(raw);
    if (!parsed.success) return invalid();
    const outcome = await withPgActor(actor.id, (client) => definition.run(client, actor, parsed.data as never, sessionHash));
    return NextResponse.json({ ok: true, message: outcome.message }, { status: outcome.status ?? 200 });
  } catch (error) {
    if (error instanceof Refusal) return NextResponse.json({ error: error.message }, { status: error.status });
    const refusal = pgRefusal(error);
    if (refusal) return refusal;
    console.error("PostgreSQL business action failed", { action: name, errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "PostgreSQL workflow update failed." }, { status: 503 });
  }
}

// Public contact form -------------------------------------------------------------

// Social Security / ITIN / EIN shapes and card or account length digit runs.
const sensitive = /\b\d{3}[- ]?\d{2}[- ]?\d{4}\b|\b\d{2}-\d{7}\b|\b(?:\d[ -]?){12,18}\d\b/;

export async function createPostgresLead(request: NextRequest, raw: Record<string, unknown>): Promise<NextResponse> {
  if (!localEmailWorkflowsEnabled()) {
    return NextResponse.json({ error: "Contact submissions are not enabled until an approved support workflow is configured." }, { status: 503 });
  }
  const saved = () => NextResponse.json({ ok: true, message: "Your inquiry was saved locally for this demo." }, { status: 201 });
  // Hidden field that people never fill in.
  if (typeof raw.website === "string" && raw.website !== "") return saved();
  const parsed = z.object({ name: shortText(160), email, phone: optionalText(40), message: shortText(4000) }).safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter your name, a valid email, and a message (up to 4,000 characters)." }, { status: 400 });
  }
  if (sensitive.test(`${parsed.data.name} ${parsed.data.message}`)) {
    return NextResponse.json({ error: "Remove Social Security, tax ID, bank or card numbers. Never send tax information through this form." }, { status: 400 });
  }
  const client = sha256(clientAddress(request.headers));
  try {
    await pgQuery("SELECT app_submit_lead($1,$2,$3,$4,$5,$6)",
      [randomUUID(), parsed.data.name, parsed.data.email, parsed.data.phone, parsed.data.message, client]);
    return saved();
  } catch (error) {
    const refusal = pgRefusal(error);
    if (refusal) return refusal;
    console.error("PostgreSQL contact submission failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "Your inquiry could not be saved." }, { status: 503 });
  }
}

export async function publicContent() {
  const items = await pgQuery("SELECT id,kind,title,body FROM content_items WHERE published ORDER BY kind,position,title");
  const settings = await pgQuery("SELECT display_name,support_email,support_phone FROM company_settings");
  return { items: items.rows, settings: settings.rows[0] ?? null };
}

// Reads ----------------------------------------------------------------------------

export async function invoicesFor(client: PoolClient, customerId: string | null) {
  const invoices = await client.query(`SELECT i.id,i.customer_id,i.customer_name,i.application_id,i.invoice_number,
      i.issue_date,i.due_date,i.description,i.created_at,
      i.cancelled_at,i.cancel_reason,
      COALESCE(sum(e.amount_cents) FILTER (WHERE e.kind IN ('charge','adjustment','discount')),0)::float8 AS amount_cents,
      COALESCE(-sum(e.amount_cents) FILTER (WHERE e.kind IN ('payment','payment_reversal')),0)::float8 AS paid_cents,
      COALESCE(-sum(e.amount_cents) FILTER (WHERE e.kind IN ('credit_applied','credit_reversal')),0)::float8 AS credit_cents,
      COALESCE(sum(e.amount_cents),0)::float8 AS balance_cents
    FROM invoices i JOIN invoice_entries e ON e.invoice_id=i.id
    WHERE $1::uuid IS NULL OR i.customer_id=$1
    GROUP BY i.id ORDER BY i.created_at DESC LIMIT 200`, [customerId]);
  const entries = await client.query(`SELECT e.id,e.invoice_id,e.kind,e.amount_cents::float8 AS amount_cents,e.description,e.created_at
    FROM invoice_entries e WHERE e.invoice_id=ANY($1::uuid[]) ORDER BY e.created_at,e.id`, [invoices.rows.map((row) => row.id)]);
  return invoices.rows.map((invoice) => ({
    ...invoice,
    status: invoice.cancelled_at ? "void" : invoice.balance_cents === 0 ? "paid"
      : invoice.paid_cents + invoice.credit_cents > 0 ? "partially_paid" : "outstanding",
    entries: entries.rows.filter((entry) => entry.invoice_id === invoice.id),
  }));
}

// Status is derived from the ledger, so it can be filtered and paged in the database.
const invoiceList = `SELECT * FROM (
  SELECT i.id,i.customer_id,i.customer_name,i.application_id,i.invoice_number,i.issue_date,i.due_date,
    i.description,i.created_at,i.cancelled_at,i.cancel_reason,
    COALESCE(sum(e.amount_cents) FILTER (WHERE e.kind IN ('charge','adjustment','discount')),0)::float8 AS amount_cents,
    COALESCE(-sum(e.amount_cents) FILTER (WHERE e.kind IN ('payment','payment_reversal')),0)::float8 AS paid_cents,
    COALESCE(-sum(e.amount_cents) FILTER (WHERE e.kind IN ('credit_applied','credit_reversal')),0)::float8 AS credit_cents,
    COALESCE(sum(e.amount_cents),0)::float8 AS balance_cents,
    CASE WHEN i.cancelled_at IS NOT NULL THEN 'void' WHEN COALESCE(sum(e.amount_cents),0)=0 THEN 'paid'
      WHEN COALESCE(sum(e.amount_cents) FILTER (WHERE e.kind IN ('payment','payment_reversal','credit_applied','credit_reversal')),0)<0 THEN 'partially_paid'
      ELSE 'outstanding' END AS status
  FROM invoices i JOIN invoice_entries e ON e.invoice_id=i.id
  WHERE $1='' OR strpos(lower(i.description||' '||i.customer_name),lower($1))>0
  GROUP BY i.id) listed WHERE $2='' OR status=$2`;

async function invoicePage(client: PoolClient, query: (key: string) => string) {
  const request = pageRequest(query, { created: "created_at", balance: "balance_cents", customer: "customer_name" }, "created");
  const values = [query("q"), query("status")];
  const page = await paginate(client, request, invoiceList, values);
  const entries = (await client.query(`SELECT e.id,e.invoice_id,e.kind,e.amount_cents::float8 AS amount_cents,e.description,e.created_at
    FROM invoice_entries e WHERE e.invoice_id=ANY($1::uuid[]) ORDER BY e.created_at,e.id`, [page.rows.map((row) => row.id)])).rows;
  const paymentReports = (await client.query(`SELECT id,invoice_id,payment_method,amount_cents::float8 AS amount_cents,
      received_on,transaction_reference,status,created_at,verified_at,rejected_at,resolution_note,reversal_reason,reversed_at
    FROM external_payment_reports WHERE invoice_id=ANY($1::uuid[]) ORDER BY created_at DESC,id`, [page.rows.map((row) => row.id)])).rows;
  // Totals cover every match, not only the visible page.
  const outstanding = (await client.query(`SELECT COALESCE(sum(balance_cents),0)::float8 AS cents FROM (${invoiceList}) totals WHERE status<>'void'`, values)).rows[0].cents;
  return {
    invoices: page.rows.map((invoice) => ({
      ...invoice,
      entries: entries.filter((entry) => entry.invoice_id === invoice.id),
      paymentReports: paymentReports.filter((report) => report.invoice_id === invoice.id),
    })),
    pagination: page.pagination,
    outstandingCents: outstanding as number,
  };
}

const adminResources = ["leads", "referral-admin", "reports", "audit", "content", "mfa-recovery", "customer"];
const customerResources = ["referrals"];
const businessResources = [...adminResources, ...customerResources, "support", "notifications", "invoices"];

export function isBusinessResource(resource: string | null): resource is string {
  return resource !== null && businessResources.includes(resource);
}

export async function getPostgresBusinessResource(actor: Actor, resource: string, request: NextRequest): Promise<NextResponse> {
  const admin = actor.role === "administrator" || actor.role === "super_administrator";
  const customer = actor.role === "customer";
  const forbidden = () => NextResponse.json({ error: "You are not authorized to perform this action." }, { status: 403 });
  if ((adminResources.includes(resource) && !admin) || (customerResources.includes(resource) && !customer)
    || (resource === "invoices" && !admin && !customer)) return forbidden();
  const query = (key: string) => request.nextUrl.searchParams.get(key)?.trim().slice(0, 100) ?? "";
  try {
    const body = await withPgActor(actor.id, (client) => read(client, actor, resource, query));
    return body ? NextResponse.json(body, { headers: { "Cache-Control": "no-store" } })
      : NextResponse.json({ error: "Record not found." }, { status: 404 });
  } catch (error) {
    const refusal = pgRefusal(error);
    if (refusal) return refusal;
    console.error("PostgreSQL business read failed", { resource, errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "PostgreSQL workflow query failed." }, { status: 503 });
  }
}

async function read(client: PoolClient, actor: Actor, resource: string, query: (key: string) => string): Promise<object | null> {
  const rows = async (sql: string, values: unknown[] = []) => (await client.query(sql, values)).rows;
  const admin = actor.role === "administrator" || actor.role === "super_administrator";
  switch (resource) {
    case "support": {
      const request = pageRequest(query, { priority: "priority_rank", created: "created_at", status: "status" }, "priority");
      // Priority reads urgent first; ties show the newest case.
      if (request.sort === "priority") request.orderBy = `priority_rank ${request.dir === "asc" ? "DESC" : "ASC"}, created_at DESC, id`;
      const page = await paginate(client, request, `SELECT id,customer_id,customer_name,subject,body,status,category,priority,
          assigned_staff_id,created_at,resolved_at,
          CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END AS priority_rank
        FROM support_requests WHERE ($1='' OR strpos(lower(subject||' '||customer_name),lower($1))>0) AND ($2='' OR status=$2)`,
      [query("q"), query("status")]);
      const replies = await rows(`SELECT id,request_id,author_id,author_name,visibility,body,created_at
        FROM support_messages WHERE request_id=ANY($1::uuid[]) ORDER BY created_at`, [page.rows.map((item) => item.id)]);
      return { supportRequests: page.rows, replies, pagination: page.pagination };
    }
    case "notifications": {
      const page = await paginate(client, pageRequest(query, { created: "created_at" }, "created"),
        `SELECT id,category,title,message,href,read_at,created_at FROM user_notifications
          WHERE ($1='' OR category=$1) AND ($2<>'1' OR read_at IS NULL)`, [query("category"), query("unread")]);
      const unread = await rows("SELECT count(*)::int AS count FROM user_notifications WHERE read_at IS NULL");
      const preferences = await rows("SELECT category,enabled FROM notification_preferences ORDER BY category");
      return { notifications: page.rows, pagination: page.pagination, unreadCount: unread[0].count, preferences, appointments: actor.role !== "customer" };
    }
    case "invoices": {
      const page = await invoicePage(client, query);
      const settings = await rows("SELECT legal_name,display_name,business_address,support_email,support_phone,website_url,payment_instructions FROM company_settings");
      // Customers see their own balance even when a page is empty; administrators only those on the page.
      const creditBalances = await rows(`SELECT user_id,sum(amount_cents)::float8 AS balance_cents
        FROM referral_ledger WHERE $1::uuid[] IS NULL OR user_id=ANY($1::uuid[]) GROUP BY user_id`,
      [admin ? [...new Set(page.invoices.map((item) => item.customer_id))] : null]);
      return {
        ...page,
        company: settings[0] ?? null,
        creditBalances: Object.fromEntries(creditBalances.map((row) => [row.user_id, row.balance_cents])),
        customers: admin ? await rows(`SELECT id,name,email FROM users WHERE role='customer' AND is_active
          AND ($1='' OR strpos(lower(name||' '||email),lower($1))>0) ORDER BY created_at DESC,id LIMIT 50`, [query("customerQuery")]) : [],
        paymentProviders: { enabled: false, manualExternalPayments: true },
      };
    }
    case "referrals": {
      const own = await rows("SELECT referral_code FROM users WHERE id=$1", [actor.id]);
      const referrals = await paginate(client, pageRequest(query, { created: "created_at", status: "status" }, "created"),
        "SELECT id,referred_name,status,created_at FROM referrals");
      const ledger = await paginate(client, pageRequest((key) => (key === "page" ? query("ledgerPage") : ""), { created: "created_at" }, "created"),
        "SELECT id,kind,amount_cents::float8 AS amount_cents,note,created_at FROM referral_ledger");
      const balance = await rows("SELECT COALESCE(sum(amount_cents),0)::float8 AS cents FROM referral_ledger");
      const totals = await rows(`SELECT
          COALESCE(sum(amount_cents) FILTER (WHERE kind='award'),0)::float8 AS earned,
          COALESCE(-sum(amount_cents) FILTER (WHERE kind IN ('redemption','redemption_reversal')),0)::float8 AS redeemed,
          COALESCE(-sum(amount_cents) FILTER (WHERE kind='award_reversal'),0)::float8 AS reversed
        FROM referral_ledger`);
      const conditions = await rows("SELECT * FROM app_referral_conditions()");
      return { referralCode: own[0]?.referral_code ?? null, pagination: referrals.pagination,
        // The referrer only needs to recognise who signed up.
        referrals: referrals.rows.map((item) => ({ ...item, referred_name: shortName(String(item.referred_name ?? "")) })),
        totals: totals[0], conditions: conditions[0] ?? null,
        ledger: ledger.rows, ledgerPagination: ledger.pagination, balanceCents: balance[0].cents };
    }
    case "referral-admin": {
      const page = await paginate(client, pageRequest(query, { created: "created_at", referrer: "referrer_name", status: "status" }, "created"),
        `SELECT r.id,r.status,r.referrer_name,r.referred_name,c.name AS campaign_name,c.qualifying_event,r.created_at
          FROM referrals r JOIN referral_campaigns c ON c.id=r.campaign_id
          WHERE ($1='' OR strpos(lower(r.referrer_name||' '||r.referred_name),lower($1))>0) AND ($2='' OR r.status=$2)`,
        [query("q"), query("status")]);
      return {
        campaigns: await rows(`SELECT id,name,terms,reward_type,reward_value,qualifying_event,max_rewards,enabled,starts_on,ends_on,created_at
          FROM referral_campaigns ORDER BY created_at DESC,id LIMIT 100`),
        referrals: page.rows, pagination: page.pagination,
        rewardsAllowed: localEmailWorkflowsEnabled(),
      };
    }
    case "leads": {
      const page = await paginate(client, pageRequest(query, { created: "created_at", name: "name", status: "status" }, "created"),
        `SELECT l.id,l.name,l.email,l.phone,l.service,l.note,l.status,l.created_at,
            l.assigned_staff_id,s.name AS assigned_staff_name,s.email AS assigned_staff_email
          FROM leads l LEFT JOIN users s ON s.id=l.assigned_staff_id
          WHERE ($1='' OR l.status=$1) AND ($2='' OR strpos(lower(l.name||' '||l.email),lower($2))>0)`, [query("status"), query("q")]);
      const ids = page.rows.map((lead) => lead.id);
      return {
        leads: page.rows, pagination: page.pagination,
        appointments: await rows(`SELECT id,lead_id,status,timezone,
            to_char(starts_at AT TIME ZONE timezone,'YYYY-MM-DD HH24:MI') AS local_time,
            (EXTRACT(epoch FROM ends_at-starts_at)/60)::int AS minutes
          FROM appointments WHERE lead_id=ANY($1::uuid[]) ORDER BY created_at DESC`, [ids]),
        events: await rows(`SELECT e.id,e.lead_id,e.event_type,e.note,e.created_at,u.name AS actor_name
          FROM lead_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.lead_id=ANY($1::uuid[]) ORDER BY e.created_at`, [ids]),
      };
    }
    case "content": return {
      items: await rows("SELECT id,kind,title,body,position,published FROM content_items ORDER BY kind,position,title"),
      settings: (await rows("SELECT display_name,support_email,support_phone,legal_name,business_address,website_url,payment_instructions FROM company_settings"))[0],
    };
    case "audit": {
      const date = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;
      const request = pageRequest(query, { time: "id" }, "time");
      const found = await rows("SELECT * FROM app_audit_page($1,$2,$3,$4,$5,$6,$7)", [query("action"), query("actor"), date(query("from")),
        date(query("to")), request.pageSize, (request.page - 1) * request.pageSize, request.dir === "asc"]);
      return {
        events: found.filter((row) => row.id !== null).map(({ total, ...event }) => (void total, event)),
        pagination: pagination(request, Number(found[0]?.total ?? 0)),
      };
    }
    case "mfa-recovery": return {
      policy: (await rows("SELECT version,methods,approved_by,approved_at FROM identity_verification_policies WHERE retired_at IS NULL"))[0] ?? null,
      requests: await rows(`SELECT r.id,r.customer_name,r.method,r.evidence_reference,r.status,r.requested_at,r.decided_at,
          q.name AS requested_by_name,r.requested_by,d.name AS decided_by_name
        FROM mfa_recovery_requests r JOIN users q ON q.id=r.requested_by LEFT JOIN users d ON d.id=r.decided_by
        ORDER BY r.requested_at DESC LIMIT 100`),
      actorId: actor.id,
      canApprove: actor.role === "super_administrator",
    };
    case "customer": {
      const customerId = id.safeParse(query("id"));
      if (!customerId.success) return null;
      const customer = (await rows("SELECT id,name,email,is_active FROM users WHERE id=$1 AND role='customer'", [customerId.data]))[0];
      if (!customer) return null;
      // Workflow summaries only: no questionnaire, taxpayer or document content.
      return {
        customer,
        filings: await rows("SELECT id,tax_year,filing_type,status FROM applications WHERE customer_id=$1 ORDER BY tax_year DESC", [customer.id]),
        invoices: (await invoicesFor(client, customer.id)).map(({ id: invoiceId, description, status, balance_cents }) => (
          { id: invoiceId, description, status, balance_cents })),
        supportCases: await rows("SELECT id,subject,status,priority FROM support_requests WHERE customer_id=$1 ORDER BY created_at DESC", [customer.id]),
      };
    }
    case "reports": return report(client, query);
    default: return null;
  }
}

async function report(client: PoolClient, query: (key: string) => string) {
  const rows = async (sql: string, values: unknown[] = []) => (await client.query(sql, values)).rows;
  const year = /^\d{4}$/.test(query("taxYear")) ? Number(query("taxYear")) : null;
  const status = query("status");
  const totals = (await rows(`SELECT
      (SELECT count(*) FROM users WHERE role='customer')::int AS customers,
      (SELECT count(*) FROM users WHERE role='customer' AND created_at>=now()-interval '30 days')::int AS "newCustomers30d",
      (SELECT count(*) FROM applications WHERE status NOT IN ('Customer Acknowledged Review','Cancelled','Completed'))::int AS "activeApplications",
      (SELECT count(*) FROM applications WHERE status='Customer Acknowledged Review')::int AS "completedApplications",
      (SELECT count(*) FROM applications WHERE status IN ('Awaiting Customer Documents','Needs Preparation Changes','On Hold'))::int AS "requiringAttention",
      (SELECT count(*) FROM leads WHERE status NOT IN ('Closed','Converted'))::int AS "openLeads",
      (SELECT count(*) FROM support_requests WHERE status NOT IN ('resolved','closed'))::int AS "openSupport",
      (SELECT COALESCE(-sum(amount_cents),0) FROM invoice_entries WHERE kind IN ('payment','payment_reversal'))::float8 AS "revenueCollectedCents",
      (SELECT COALESCE(sum(amount_cents),0) FROM invoice_entries)::float8 AS "accountsReceivableCents"`))[0];
  const filings = year === null && !status ? null : await paginate(client, pageRequest(query, { updated: "updated_at", customer: "customer_name" }, "updated"),
    `SELECT a.id,c.customer_name,a.tax_year,a.filing_type,a.status,a.updated_at
      FROM applications a JOIN app_filing_contacts() c ON c.application_id=a.id
      WHERE ($1::int IS NULL OR a.tax_year=$1) AND ($2='' OR a.status=$2)`, [year, status]);
  return {
    metrics: {
      ...totals,
      staffWorkload: await rows(`SELECT id,name,role,assigned_applications::int AS assigned_applications
        FROM app_staff_directory() WHERE role IN ('tax_preparer','tax_reviewer') ORDER BY name`),
      filingStatuses: await rows(`SELECT tax_year,status,count(*)::int AS count FROM applications
        WHERE ($1::int IS NULL OR tax_year=$1) GROUP BY tax_year,status ORDER BY tax_year DESC,status`, [year]),
      leadStatuses: await rows("SELECT status,count(*)::int AS count FROM leads GROUP BY status ORDER BY status"),
      supportStatuses: await rows("SELECT status,priority,count(*)::int AS count FROM support_requests GROUP BY status,priority ORDER BY status,priority"),
      averageResolutionHours: (await rows(`SELECT round((avg(EXTRACT(epoch FROM resolved_at-created_at))/3600)::numeric,1)::float8 AS hours
        FROM support_requests WHERE resolved_at IS NOT NULL`))[0].hours,
      referralStatuses: await rows("SELECT status,count(*)::int AS count FROM referrals GROUP BY status ORDER BY status"),
      referralCredit: (await rows(`SELECT
          COALESCE(sum(amount_cents) FILTER (WHERE kind IN ('award','award_reversal')),0)::float8 AS awarded,
          COALESCE(-sum(amount_cents) FILTER (WHERE kind IN ('redemption','redemption_reversal')),0)::float8 AS redeemed,
          COALESCE(sum(amount_cents),0)::float8 AS available
        FROM referral_ledger`))[0],
      balances: await rows(`SELECT i.customer_id,i.customer_name,sum(e.amount_cents)::float8 AS balance_cents
        FROM invoices i JOIN invoice_entries e ON e.invoice_id=i.id GROUP BY i.customer_id,i.customer_name
        HAVING sum(e.amount_cents)>0 ORDER BY 3 DESC LIMIT 100`),
      notifications: await rows("SELECT * FROM app_notification_stats()"),
    },
    filings: filings?.rows ?? [],
    pagination: filings?.pagination ?? null,
  };
}
