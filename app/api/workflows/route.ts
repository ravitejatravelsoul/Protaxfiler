import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthorizationError, getActor, recordAudit, requireRole } from "@/lib/auth";
import { db } from "@/lib/db";

const requestSchema = z.object({
  action: z.enum(["lead.create", "profile.update", "filing.create", "questionnaire.save", "message.create", "support.create", "document.upload"]),
  data: z.record(z.string(), z.unknown()),
});

const customerRoles = ["customer"] as const;
const staffRoles = ["tax_preparer", "tax_reviewer", "administrator", "super_administrator"] as const;
const adminRoles = ["administrator", "super_administrator"] as const;

export async function GET(request: NextRequest) {
  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  const resource = request.nextUrl.searchParams.get("resource");
  try {
    if (resource === "profile" || resource === "filings" || resource === "messages" || resource === "support") {
      requireRole(actor, [...customerRoles]);
      if (resource === "profile") {
        const profile = db.prepare("SELECT data_json,updated_at FROM profiles WHERE user_id=?").get(actor.id);
        return NextResponse.json({ profile: profile ?? null });
      }
      if (resource === "filings") {
        const filings = db.prepare("SELECT id,tax_year,filing_type,filing_scope,status,progress,created_at,updated_at FROM applications WHERE customer_id=? ORDER BY created_at DESC")
          .all(actor.id);
        return NextResponse.json({ filings });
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
      const supportRequests = db.prepare("SELECT id,subject,body,status,created_at FROM support_requests WHERE customer_id=? ORDER BY created_at DESC LIMIT 100")
        .all(actor.id);
      return NextResponse.json({ supportRequests });
    }
    if (resource === "leads") {
      requireRole(actor, [...adminRoles]);
      const leads = db.prepare("SELECT id,name,email,service,status,created_at FROM leads ORDER BY created_at DESC LIMIT 200").all();
      return NextResponse.json({ leads });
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

function rejectCrossOrigin(request: NextRequest): NextResponse | null {
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== request.nextUrl.host) {
    return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  }
  return null;
}

type FilingRecord = { id: string; customer_id: string; assigned_preparer_id: string | null };

function accessibleFiling(actor: NonNullable<Awaited<ReturnType<typeof getActor>>>, applicationId?: string): FilingRecord | undefined {
  const record = applicationId
    ? db.prepare("SELECT id,customer_id,assigned_preparer_id FROM applications WHERE id=?").get(applicationId)
    : db.prepare("SELECT id,customer_id,assigned_preparer_id FROM applications WHERE customer_id=? ORDER BY created_at DESC LIMIT 1").get(actor.id);
  const filing = record as FilingRecord | undefined;
  if (!filing) return undefined;
  if (actor.role === "customer" && filing.customer_id !== actor.id) throw new AuthorizationError();
  if (staffRoles.includes(actor.role as typeof staffRoles[number]) &&
      !adminRoles.includes(actor.role as typeof adminRoles[number]) &&
      filing.assigned_preparer_id !== actor.id) throw new AuthorizationError();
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

  if (action === "lead.create") {
    if (process.env.NODE_ENV === "production" || process.env.ENABLE_LOCAL_WORKFLOWS === "false") {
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
        const firstName = text(data, "firstName", 80);
        const lastName = text(data, "lastName", 80);
        const email = text(data, "email", 254);
        const phone = text(data, "phone", 40);
        const occupation = text(data, "occupation", 120);
        if (!firstName || !lastName || !email || !z.string().email().safeParse(email).success) {
          return NextResponse.json({ error: "First name, last name, and a valid email are required." }, { status: 400 });
        }
        if (email.toLowerCase() !== actor.email.toLowerCase()) {
          return NextResponse.json({ error: "Email changes require a separate verified account-email flow." }, { status: 409 });
        }
        const current = db.prepare("SELECT data_json FROM profiles WHERE user_id=?").get(actor.id) as { data_json: string } | undefined;
        const profile = current ? JSON.parse(current.data_json) as Record<string, unknown> : {};
        const updated = { ...profile, firstName, lastName, phone: phone ?? "", occupation: occupation ?? "" };
        const save = db.transaction(() => {
          db.prepare("UPDATE users SET name=? WHERE id=?").run(`${firstName} ${lastName}`, actor.id);
          db.prepare("INSERT INTO profiles (user_id,data_json) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET data_json=excluded.data_json,updated_at=CURRENT_TIMESTAMP")
            .run(actor.id, JSON.stringify(updated));
          recordAudit(actor.id, "profile.updated", actor.id);
        });
        save();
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
        const id = randomUUID();
        db.transaction(() => {
          db.prepare("INSERT INTO applications (id,customer_id,tax_year,filing_type,filing_scope,status,progress,questionnaire_json) VALUES (?,?,?,?,?,'Draft',0,'{}')")
            .run(id, actor.id, taxYear, filingType, filingScope);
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
        db.transaction(() => {
          db.prepare("UPDATE applications SET questionnaire_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND customer_id=?")
            .run(JSON.stringify(answers), filing.id, actor.id);
          recordAudit(actor.id, "questionnaire.saved", filing.id);
        })();
        return NextResponse.json({ ok: true, message: "Questionnaire answers saved." });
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
        })();
        return NextResponse.json({ ok: true, message: "Secure message saved." }, { status: 201 });
      }
      case "support.create": {
        requireRole(actor, [...customerRoles]);
        const subject = text(data, "subject", 160);
        const body = text(data, "message", 4000);
        if (!subject || !body) return NextResponse.json({ error: "Enter a subject and a message." }, { status: 400 });
        const id = randomUUID();
        db.transaction(() => {
          db.prepare("INSERT INTO support_requests (id,customer_id,subject,body) VALUES (?,?,?,?)").run(id, actor.id, subject, body);
          recordAudit(actor.id, "support.created", id);
        })();
        return NextResponse.json({ ok: true, message: "Support request saved." }, { status: 201 });
      }
      default:
        return NextResponse.json({ error: "Unsupported workflow action." }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof AuthorizationError) return NextResponse.json({ error: error.message }, { status: 403 });
    throw error;
  }
}
