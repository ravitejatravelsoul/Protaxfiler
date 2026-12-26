import { NextResponse } from "next/server";
import type { Actor } from "@/lib/auth";
import { db } from "@/lib/db";
import { conversationSummaries } from "@/lib/pg-filings";
import { isPostgresRuntime, withPgActor } from "@/lib/postgres";

// Read-only figures for the staff workspace and administrator overview. In PostgreSQL every
// query runs under row-level security; in the SQLite demo the same scope is applied in SQL.

export type StaffSummary = {
  stages: Array<{ status: string; count: number }>;
  pendingDocuments: Array<{ application_id: string; customer_name: string; tax_year: number; category: string }>;
  pendingDocumentCount: number;
  tasks: Array<{ id: string; application_id: string; title: string; tax_year: number }>;
  taskCount: number;
  unreadFilings: Array<{ application_id: string; customer_name: string; tax_year: number; unread: number }>;
  appointments: Array<{ id: string; contact_name: string; local_time: string; timezone: string }>;
};

export type AdminExtras = {
  registrations: Array<{ month: string; count: number }>;
  activity: Array<{ id: string; actor_name: string; action: string; created_at: string }>;
};

const open = "('open','in_progress','blocked')";

export async function getPortalSummary(actor: Actor, resource: "staff-summary" | "admin-overview"): Promise<NextResponse> {
  const admin = actor.role === "administrator" || actor.role === "super_administrator";
  const allowed = resource === "admin-overview" ? admin : actor.role !== "customer";
  if (!allowed) return NextResponse.json({ error: "You are not authorized to perform this action." }, { status: 403 });
  try {
    const body = resource === "staff-summary"
      ? isPostgresRuntime ? await staffPostgres(actor) : staffLocal(actor, admin)
      : isPostgresRuntime ? await adminPostgres(actor) : adminLocal();
    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Portal summary failed", { resource, errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "The summary could not be loaded." }, { status: 503 });
  }
}

/** The six most recent calendar months, including those with no registrations. */
function months(rows: Array<{ month: string; count: number }>) {
  const found = new Map(rows.map((row) => [row.month, row.count]));
  const now = new Date();
  return Array.from({ length: 6 }, (_, index) => {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + index, 1)).toISOString().slice(0, 7);
    return { month, count: found.get(month) ?? 0 };
  });
}

async function staffPostgres(actor: Actor): Promise<StaffSummary> {
  return withPgActor(actor.id, async (client) => {
    const rows = async <T>(sql: string) => (await client.query(sql)).rows as T[];
    const contacts = "JOIN app_filing_contacts() c ON c.application_id=a.id";
    const pending = `FROM documents d JOIN applications a ON a.id=d.application_id ${contacts} WHERE d.status='pending_review'`;
    const tasks = `FROM preparation_tasks t JOIN applications a ON a.id=t.application_id WHERE t.status IN ${open}`;
    const unread = (await conversationSummaries(client, actor)).filter((item) => item.unread > 0).slice(0, 5);
    const names = new Map((await rows<{ application_id: string; customer_name: string }>("SELECT application_id,customer_name FROM app_filing_contacts()"))
      .map((row) => [row.application_id, row.customer_name]));
    return {
      stages: await rows("SELECT status,count(*)::int AS count FROM applications GROUP BY status ORDER BY status"),
      pendingDocuments: await rows(`SELECT d.application_id,c.customer_name,a.tax_year,d.category ${pending} ORDER BY d.created_at LIMIT 5`),
      pendingDocumentCount: (await rows<{ count: number }>(`SELECT count(*)::int AS count ${pending}`))[0].count,
      tasks: await rows(`SELECT t.id,t.application_id,t.title,a.tax_year ${tasks} ORDER BY t.created_at LIMIT 5`),
      taskCount: (await rows<{ count: number }>(`SELECT count(*)::int AS count ${tasks}`))[0].count,
      unreadFilings: unread.map((item) => ({ application_id: item.id, customer_name: names.get(item.id) ?? "Customer", tax_year: item.tax_year, unread: item.unread })),
      // The join is the authorisation: the function names only this person's own upcoming appointments.
      appointments: await rows(`SELECT a.id,c.contact_name,to_char(a.starts_at AT TIME ZONE a.timezone,'YYYY-MM-DD HH24:MI') AS local_time,a.timezone
        FROM appointments a JOIN app_appointment_contacts() c ON c.appointment_id=a.id ORDER BY a.starts_at LIMIT 5`),
    };
  });
}

function staffLocal(actor: Actor, admin: boolean): StaffSummary {
  const all = <T>(sql: string, ...values: unknown[]) => db.prepare(sql).all(...values) as T[];
  const column = actor.role === "tax_reviewer" ? "assigned_reviewer_id" : "assigned_preparer_id";
  const scope = admin ? "?='all'" : `a.${column}=?`;
  const value = admin ? "all" : actor.id;
  const pending = `FROM documents d JOIN applications a ON a.id=d.application_id JOIN users u ON u.id=a.customer_id
    WHERE d.status='pending_review' AND d.deleted_at IS NULL AND ${scope}`;
  const tasks = `FROM preparation_tasks t JOIN applications a ON a.id=t.application_id WHERE t.status IN ${open} AND ${admin ? "?='all'" : "t.assigned_to=?"}`;
  return {
    stages: all(`SELECT a.status,COUNT(*) AS count FROM applications a WHERE ${scope} GROUP BY a.status ORDER BY a.status`, value),
    pendingDocuments: all(`SELECT d.application_id,u.name AS customer_name,a.tax_year,d.category ${pending} ORDER BY d.created_at LIMIT 5`, value),
    pendingDocumentCount: all<{ count: number }>(`SELECT COUNT(*) AS count ${pending}`, value)[0].count,
    tasks: all(`SELECT t.id,t.application_id,t.title,a.tax_year ${tasks} ORDER BY t.created_at LIMIT 5`, value),
    taskCount: all<{ count: number }>(`SELECT COUNT(*) AS count ${tasks}`, value)[0].count,
    // The SQLite demo does not track which messages have been read.
    unreadFilings: [],
    appointments: all(`SELECT id,name AS contact_name,appointment_at AS local_time,COALESCE(appointment_timezone,'UTC') AS timezone FROM leads
      WHERE appointment_at IS NOT NULL AND appointment_at>=datetime('now') AND ${admin ? "?='all'" : "assigned_staff_id=?"} ORDER BY appointment_at LIMIT 5`, value),
  };
}

async function adminPostgres(actor: Actor): Promise<AdminExtras> {
  return withPgActor(actor.id, async (client) => {
    const registrations = (await client.query(`SELECT to_char(created_at,'YYYY-MM') AS month,count(*)::int AS count FROM users
      WHERE role='customer' AND created_at>=date_trunc('month',now())-interval '5 months' GROUP BY 1`)).rows;
    // Event names and actors only: no record contents.
    const activity = (await client.query("SELECT id::text,actor_name,action,created_at FROM app_audit_page('','',NULL,NULL,6,0,false) WHERE id IS NOT NULL")).rows;
    return { registrations: months(registrations), activity: activity.map((row) => ({ ...row, created_at: new Date(row.created_at).toISOString() })) };
  });
}

function adminLocal(): AdminExtras {
  const registrations = db.prepare(`SELECT strftime('%Y-%m',created_at) AS month,COUNT(*) AS count FROM users
    WHERE role='customer' AND created_at>=date('now','start of month','-5 months') GROUP BY 1`).all() as Array<{ month: string; count: number }>;
  const activity = db.prepare(`SELECT CAST(l.id AS TEXT) AS id,COALESCE(u.name,'System') AS actor_name,l.action,l.created_at
    FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_id ORDER BY l.id DESC LIMIT 6`).all() as AdminExtras["activity"];
  return { registrations: months(registrations), activity };
}
