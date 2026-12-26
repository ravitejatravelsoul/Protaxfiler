import type { Actor } from "@/lib/auth";
import { db } from "@/lib/db";
import { invoicesFor } from "@/lib/pg-business";
import { isPostgresRuntime, withPgActor } from "@/lib/postgres";

export type DashboardData = {
  filings: Array<{ id: string; tax_year: number; filing_type: string; status: string; professional: string | null; assigned: boolean }>;
  profileComplete: boolean;
  questionnaireComplete: boolean;
  documents: { uploaded: number; rejected: number };
  requests: Array<{ category: string; instructions: string }>;
  messages: Array<{ id: string; from: string; body: string; at: string; unread: boolean }>;
  unreadMessages: number;
  notifications: Array<{ id: string; title: string; message: string; href: string | null; unread: boolean }>;
  unreadNotifications: number;
  invoices: { count: number; outstandingCents: number };
  referrals: { signups: number; availableCents: number };
};

type FilingRow = { id: string; tax_year: number; filing_type: string; status: string; assigned_preparer_id: string | null; questionnaire_json: unknown };

const profileDone = (profile: Record<string, unknown>) => Boolean(profile.firstName && profile.lastName && profile.email);
const questionnaireDone = (raw: unknown) => {
  const answers = (typeof raw === "string" ? JSON.parse(raw || "{}") : raw ?? {}) as { filingStatus?: string; incomeSources?: unknown };
  return Boolean(answers.filingStatus && answers.incomeSources?.toString().length);
};

/** Everything the customer overview shows, read only from records this customer may see. */
export async function loadCustomerDashboard(actor: Actor): Promise<DashboardData> {
  return isPostgresRuntime ? loadPostgres(actor) : loadLocal(actor);
}

async function loadPostgres(actor: Actor): Promise<DashboardData> {
  return withPgActor(actor.id, async (client) => {
    const rows = async <T>(sql: string, values: unknown[] = []) => (await client.query(sql, values)).rows as T[];
    const profile = (await rows<{ data_json: Record<string, unknown> }>("SELECT data_json FROM profiles WHERE user_id=$1", [actor.id]))[0]?.data_json ?? {};
    const filings = await rows<FilingRow>(`SELECT id,tax_year,filing_type,status,assigned_preparer_id,questionnaire_json
      FROM applications WHERE customer_id=$1 ORDER BY tax_year DESC,created_at DESC`, [actor.id]);
    const names = new Map((await rows<{ application_id: string; professional_name: string }>("SELECT * FROM app_filing_professionals()"))
      .map((row) => [row.application_id, row.professional_name]));
    const active = filings[0]?.id ?? null;
    const documents = (await rows<{ uploaded: number; rejected: number }>(`SELECT
        count(*) FILTER (WHERE status<>'superseded' AND category<>'Prepared return')::int AS uploaded,
        count(*) FILTER (WHERE status='rejected')::int AS rejected
      FROM documents WHERE application_id=$1`, [active]))[0];
    const requests = await rows<{ category: string; instructions: string }>(
      "SELECT category,instructions FROM document_requests WHERE application_id=$1 AND status='open' ORDER BY created_at", [active]);
    const messages = await rows<{ id: string; from: string; body: string; at: Date; unread: boolean }>(
      `SELECT m.id,m.sender_name AS "from",m.body,m.created_at AS at,
          (m.sender_id<>$1 AND (r.last_read_at IS NULL OR m.created_at>r.last_read_at)) AS unread
        FROM application_messages m
        JOIN applications a ON a.id=m.application_id AND a.customer_id=$1
        LEFT JOIN message_reads r ON r.application_id=m.application_id AND r.user_id=$1
        WHERE m.visibility='customer' ORDER BY m.created_at DESC`, [actor.id]);
    const notifications = await rows<DashboardData["notifications"][number]>(
      "SELECT id,title,message,href,(read_at IS NULL) AS unread FROM user_notifications ORDER BY created_at DESC LIMIT 4");
    const unreadNotifications = (await rows<{ count: number }>("SELECT count(*)::int AS count FROM user_notifications WHERE read_at IS NULL"))[0].count;
    const invoices = await invoicesFor(client, actor.id);
    const referrals = (await rows<{ signups: number; cents: number }>(`SELECT (SELECT count(*) FROM referrals)::int AS signups,
      (SELECT COALESCE(sum(amount_cents),0) FROM referral_ledger)::float8 AS cents`))[0];
    return {
      filings: filings.map((item) => ({ id: item.id, tax_year: item.tax_year, filing_type: item.filing_type, status: item.status,
        professional: names.get(item.id) ?? null, assigned: Boolean(item.assigned_preparer_id) })),
      profileComplete: profileDone(profile),
      questionnaireComplete: questionnaireDone(filings[0]?.questionnaire_json),
      documents, requests,
      messages: messages.slice(0, 3).map((item) => ({ ...item, at: new Date(item.at).toISOString() })),
      unreadMessages: messages.filter((item) => item.unread).length,
      notifications, unreadNotifications,
      invoices: { count: invoices.length, outstandingCents: invoices.reduce((total, item) => total + Math.max(0, Number(item.balance_cents)), 0) },
      referrals: { signups: referrals.signups, availableCents: referrals.cents },
    };
  });
}

function loadLocal(actor: Actor): DashboardData {
  const all = <T>(sql: string, ...values: unknown[]) => db.prepare(sql).all(...values) as T[];
  const one = <T>(sql: string, ...values: unknown[]) => db.prepare(sql).get(...values) as T;
  const profile = JSON.parse(one<{ data_json: string } | undefined>("SELECT data_json FROM profiles WHERE user_id=?", actor.id)?.data_json ?? "{}") as Record<string, unknown>;
  const filings = all<FilingRow & { professional: string | null }>(`SELECT a.id,a.tax_year,a.filing_type,a.status,a.assigned_preparer_id,a.questionnaire_json,u.name AS professional
    FROM applications a LEFT JOIN users u ON u.id=a.assigned_preparer_id WHERE a.customer_id=? ORDER BY a.tax_year DESC,a.created_at DESC`, actor.id);
  const active = filings[0]?.id ?? "";
  const documents = one<{ uploaded: number; rejected: number }>(`SELECT
      COALESCE(SUM(status<>'superseded' AND category<>'Prepared return'),0) AS uploaded,COALESCE(SUM(status='rejected'),0) AS rejected
    FROM documents WHERE application_id=? AND customer_id=? AND deleted_at IS NULL`, active, actor.id);
  const requests = all<{ category: string; instructions: string }>("SELECT category,instructions FROM document_requests WHERE application_id=? AND status='open' ORDER BY created_at", active);
  const messages = all<{ id: string; from: string; body: string; at: string }>(`SELECT m.id,u.name AS "from",m.body,m.created_at AS at
    FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.recipient_id=? AND m.visibility='customer' ORDER BY m.created_at DESC LIMIT 3`, actor.id);
  const notifications = all<DashboardData["notifications"][number]>("SELECT id,title,message,href,(read_at IS NULL) AS unread FROM user_notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 4", actor.id);
  const count = (sql: string) => one<{ count: number }>(sql, actor.id).count;
  return {
    filings: filings.map((item) => ({ id: item.id, tax_year: item.tax_year, filing_type: item.filing_type, status: item.status, professional: item.professional, assigned: Boolean(item.assigned_preparer_id) })),
    profileComplete: profileDone(profile),
    questionnaireComplete: questionnaireDone(filings[0]?.questionnaire_json),
    documents, requests,
    messages: messages.map((item) => ({ ...item, at: `${item.at.replace(" ", "T")}Z`, unread: false })),
    unreadMessages: 0,
    notifications: notifications.map((item) => ({ ...item, unread: Boolean(item.unread) })),
    unreadNotifications: count("SELECT COUNT(*) AS count FROM user_notifications WHERE user_id=? AND read_at IS NULL"),
    invoices: {
      count: count("SELECT COUNT(*) AS count FROM invoices WHERE customer_id=?"),
      outstandingCents: count("SELECT COALESCE(SUM(amount_cents),0) AS count FROM invoices WHERE customer_id=? AND status='outstanding'"),
    },
    referrals: {
      signups: count("SELECT COUNT(*) AS count FROM referrals WHERE referrer_id=?"),
      availableCents: Math.round(count("SELECT COALESCE(SUM(CASE WHEN entry_type IN ('redemption','reversal') THEN -amount ELSE amount END),0) AS count FROM referral_ledger WHERE user_id=?") * 100),
    },
  };
}
