import Link from "next/link";
import { Bell, ChevronRight, CircleDollarSign, Upload, UserRound } from "lucide-react";
import { customerNavigation } from "@/lib/demo-pages";
import DynamicYear from "@/components/DynamicYear";
import SignOutButton from "@/components/SignOutButton";
import { getActor } from "@/lib/auth";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { db } from "@/lib/db";
import { isPostgresRuntime, withPgActor } from "@/lib/postgres";
import { conversationSummaries } from "@/lib/pg-filings";

export const instant = false;

export default async function DashboardPage() {
  await connection();
  const actor = await getActor();
  if (!actor) redirect("/login?next=%2Fdashboard");
  if (actor.role !== "customer") {
    redirect(actor.role === "tax_preparer" || actor.role === "tax_reviewer" ? "/workspace" : "/admin");
  }
  if (isPostgresRuntime) {
    const data = await withPgActor(actor.id, async (client) => {
      const [profile, filings] = await Promise.all([
        client.query<{ data_json: Record<string, unknown> }>("SELECT data_json FROM profiles WHERE user_id=$1", [actor.id]),
        client.query<{ id: string; tax_year: number; filing_type: string; status: string; progress: number }>(
          "SELECT id,tax_year,filing_type,status,progress FROM applications WHERE customer_id=$1 ORDER BY tax_year DESC,created_at DESC",
          [actor.id],
        ),
      ]);
      const conversations = await conversationSummaries(client, actor);
      const requests = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM document_requests r JOIN applications a ON a.id=r.application_id WHERE a.customer_id=$1 AND r.status='open'",
        [actor.id],
      );
      return {
        profile: profile.rows[0]?.data_json ?? {}, filings: filings.rows,
        unread: conversations.reduce((total, item) => total + item.unread, 0), requests: requests.rows[0].count,
      };
    });
    return (
      <main className="min-h-screen bg-[#f4f7f9]">
        <header className="border-b border-slate-200 bg-white px-6 py-5">
          <div className="mx-auto flex max-w-5xl items-center justify-between">
            <Link href="/" className="font-bold text-[#102a43]">Protaxfiler · PostgreSQL local</Link>
            <SignOutButton />
          </div>
        </header>
        <section className="mx-auto max-w-5xl px-5 py-10">
          <p className="text-sm font-semibold uppercase tracking-wide text-blue-700">PostgreSQL-backed local workflow</p>
          <h1 className="mt-2 text-3xl font-bold text-[#102a43]">Welcome back, {actor.name}</h1>
          <p className="mt-3 text-slate-600">Synthetic data only. Your profile and tax-year records are stored in the local PostgreSQL database.</p>
          <div className="mt-7 grid gap-4 sm:grid-cols-2">
            <Link href="/profile" className="rounded-xl border border-slate-200 bg-white p-5 font-semibold text-blue-800">Update profile</Link>
            <Link href="/new-filing" className="rounded-xl border border-slate-200 bg-white p-5 font-semibold text-blue-800">Create a tax-year application</Link>
            <Link href="/questionnaire" className="rounded-xl border border-slate-200 bg-white p-5 font-semibold text-blue-800">Save and resume questionnaire</Link>
            <Link href="/filings" className="rounded-xl border border-slate-200 bg-white p-5 font-semibold text-blue-800">View tax-year applications</Link>
            <Link href="/documents" className="rounded-xl border border-slate-200 bg-white p-5 font-semibold text-blue-800">Upload and track documents{data.requests ? ` · ${data.requests} requested` : ""}</Link>
            <Link href="/messages" className="rounded-xl border border-slate-200 bg-white p-5 font-semibold text-blue-800">Secure messages{data.unread ? ` · ${data.unread} unread` : ""}</Link>
            <Link href="/filing-review" className="rounded-xl border border-slate-200 bg-white p-5 font-semibold text-blue-800">Review your prepared return</Link>
            {[["/payments", "Invoices and balances"], ["/referrals", "Referrals"], ["/help", "Help and support"], ["/notifications", "Notifications"], ["/account-settings", "Account security"]].map(([href, text]) => <Link key={href} href={href} className="rounded-xl border border-slate-200 bg-white p-5 font-semibold text-blue-800">{text}</Link>)}
          </div>
          <section className="mt-8 rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-bold text-[#102a43]">Saved PostgreSQL applications</h2>
            {!data.filings.length && <p className="mt-3 text-sm text-slate-600">No applications saved yet.</p>}
            <ul className="mt-3 divide-y divide-slate-100">
              {data.filings.map((item) => <li key={item.id} className="py-3"><p className="font-semibold">{item.tax_year} {item.filing_type}</p><p className="text-sm text-slate-600">{item.status} · {item.progress}% complete</p></li>)}
            </ul>
            <p className="mt-3 text-xs text-slate-500">Profile contact fields: {Object.keys(data.profile).length}</p>
          </section>
        </section>
      </main>
    );
  }
  const filings = db.prepare("SELECT id,tax_year,filing_type,status,progress,assigned_preparer_id,updated_at FROM applications WHERE customer_id=? ORDER BY tax_year DESC,created_at DESC")
    .all(actor.id) as Array<{ id: string; tax_year: number; filing_type: string; status: string; progress: number; assigned_preparer_id: string | null; updated_at: string }>;
  const filing = filings[0];
  const profileRow = db.prepare("SELECT data_json FROM profiles WHERE user_id=?").get(actor.id) as { data_json: string } | undefined;
  const profile = JSON.parse(profileRow?.data_json ?? "{}") as Record<string, unknown>;
  const profileComplete = Boolean(profile.firstName && profile.lastName && profile.email);
  let questionnaireComplete = false;
  if (filing) {
    const answers = JSON.parse((db.prepare("SELECT questionnaire_json FROM applications WHERE id=?").get(filing.id) as { questionnaire_json: string }).questionnaire_json) as { filingStatus?: string; incomeSources?: string[] };
    questionnaireComplete = Boolean(answers.filingStatus && Array.isArray(answers.incomeSources));
  }
  const documentCount = filing
    ? (db.prepare("SELECT COUNT(*) AS count FROM documents WHERE application_id=? AND deleted_at IS NULL AND status<>'superseded'").get(filing.id) as { count: number }).count
    : 0;
  const messageCount = filing
    ? (db.prepare("SELECT COUNT(*) AS count FROM messages WHERE application_id=? AND recipient_id=?").get(filing.id, actor.id) as { count: number }).count
    : 0;
  const requestedDocuments = filing
    ? (db.prepare("SELECT COUNT(*) AS count FROM document_requests WHERE application_id=? AND status='open'").get(filing.id) as { count: number }).count
    : 0;
  const rejectedDocuments = filing
    ? (db.prepare("SELECT COUNT(*) AS count FROM documents WHERE application_id=? AND customer_id=? AND status='rejected' AND deleted_at IS NULL").get(filing.id, actor.id) as { count: number }).count
    : 0;
  const unreadNotifications = (db.prepare("SELECT COUNT(*) AS count FROM user_notifications WHERE user_id=? AND read_at IS NULL").get(actor.id) as { count: number }).count;
  const outstandingInvoices = (db.prepare("SELECT COUNT(*) AS count FROM invoices WHERE customer_id=? AND status='outstanding'").get(actor.id) as { count: number }).count;
  const applicationProgress = filing
    ? Math.round(([true, profileComplete, questionnaireComplete, ["Submitted", "In Preparation", "Awaiting Customer Documents", "Ready for Quality Review", "In Quality Review", "Needs Preparation Changes", "Ready for Customer Review", "Customer Acknowledged Review", "Completed"].includes(filing.status)]
      .filter(Boolean).length / 4) * 100)
    : 0;
  const actionItems = [
    !profileComplete ? { title: "Complete your personal profile", href: "/profile", detail: "Add the remaining basic contact details." } : null,
    filing && !questionnaireComplete ? { title: "Finish your tax questionnaire", href: "/questionnaire", detail: "Save the filing-status and income-source questions." } : null,
    requestedDocuments ? { title: `${requestedDocuments} additional document request${requestedDocuments === 1 ? "" : "s"}`, href: "/documents", detail: "Open your document checklist and respond." } : null,
    rejectedDocuments ? { title: `${rejectedDocuments} document${rejectedDocuments === 1 ? "" : "s"} need attention`, href: "/documents", detail: "Review the staff note and replace the requested file." } : null,
    messageCount ? { title: `${messageCount} new secure message${messageCount === 1 ? "" : "s"}`, href: "/messages", detail: "Read your tax professional's message." } : null,
    filing?.status === "Ready for Customer Review" ? { title: "Review your prepared return", href: "/filing-review", detail: "A staff-reviewed copy is ready. Acknowledgement is not filing authorization." } : null,
    outstandingInvoices ? { title: `${outstandingInvoices} outstanding invoice${outstandingInvoices === 1 ? "" : "s"}`, href: "/payments", detail: "Review invoice records; payments are not enabled." } : null,
    unreadNotifications ? { title: `${unreadNotifications} unread notification${unreadNotifications === 1 ? "" : "s"}`, href: "/notifications", detail: "Review your private in-app updates." } : null,
  ].filter((item): item is { title: string; href: string; detail: string } => Boolean(item));
  const recentEvents = filing
    ? db.prepare("SELECT event_type,to_status,created_at FROM application_events WHERE application_id=? ORDER BY created_at DESC LIMIT 5").all(filing.id) as Array<{ event_type: string; to_status: string | null; created_at: string }>
    : [];
  const preparer = filing?.assigned_preparer_id
    ? db.prepare("SELECT name,role FROM users WHERE id=?").get(filing.assigned_preparer_id) as { name: string; role: string } | undefined
    : undefined;
  const invoice = db.prepare("SELECT amount_cents,status FROM invoices WHERE customer_id=? ORDER BY created_at DESC LIMIT 1").get(actor.id) as { amount_cents: number; status: string } | undefined;

  return (
    <main className="min-h-screen bg-[#f4f7f9]">
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-64 border-r border-slate-200 bg-white px-4 py-5 lg:block">
        <Link href="/" className="flex items-center gap-3 px-2"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#102a43] text-white font-bold">P</span><span className="font-bold text-[#102a43]">Protaxfiler</span></Link>
        <nav className="mt-8 space-y-1" aria-label="Customer navigation">
          {customerNavigation.map((item) => <Link key={item.href} href={item.href} className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold ${item.href === "/dashboard" ? "bg-blue-50 text-[#1d4ed8]" : "text-slate-600 hover:bg-slate-50"}`}><span>{item.label}</span></Link>)}
        </nav>
        <div className="absolute bottom-5 left-4 right-4"><SignOutButton /></div>
      </aside>

      <section className="lg:ml-64">
        <header className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-5 md:px-8"><div className="flex items-center gap-3"><Link href="/" className="grid h-9 w-9 place-items-center rounded-lg bg-[#102a43] font-bold text-white lg:hidden">P</Link><div><p className="text-xs font-semibold text-slate-400">{filing ? `${filing.tax_year} TAX YEAR` : "LOCAL DEMO"}</p><p className="font-bold text-[#102a43]">Customer portal</p></div></div><div className="flex items-center gap-3"><Link href="/notifications" aria-label="Notifications" className="grid h-10 w-10 place-items-center rounded-full border border-slate-200 text-slate-600"><Bell size={18}/></Link><div className="grid h-10 w-10 place-items-center rounded-full bg-blue-100 text-sm font-bold text-[#1d4ed8]">{actor.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</div></div></header>
        <nav className="flex gap-2 overflow-x-auto border-b border-slate-200 bg-white px-5 py-3 lg:hidden" aria-label="Customer navigation">
          {customerNavigation.map((item) => <Link key={item.href} href={item.href} className="shrink-0 rounded-lg bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">{item.label}</Link>)}
          <span className="min-w-24"><SignOutButton /></span>
        </nav>
        <div className="mx-auto max-w-6xl px-5 py-8 md:px-8">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end"><div><p className="text-sm font-semibold text-[#2563eb]">{filing ? `Your ${filing.tax_year} tax filing` : "Your customer workspace"}</p><h1 className="mt-1 text-3xl font-bold text-[#102a43]">Welcome back, {actor.name}</h1></div><Link href={filing ? "/questionnaire" : "/new-filing"} className="inline-flex items-center gap-2 rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1d4ed8]">{filing ? "Continue filing" : "Start a filing"} <ChevronRight size={17}/></Link></div>

          <div className="mt-8 grid gap-5 xl:grid-cols-[1.55fr_.75fr]">
            <section className="rounded-xl border border-slate-200 bg-white p-6"><div className="flex items-start justify-between"><div><p className="text-sm font-semibold text-slate-500">{filing ? `${filing.tax_year} ${filing.filing_type ?? "Tax"} filing` : "No filing yet"}</p><h2 className="mt-1 text-xl font-bold text-[#102a43]">Tax filing progress</h2></div><span className="rounded-full bg-blue-50 px-3 py-1 text-xs font-bold text-blue-800">{filing?.status ?? "NOT STARTED"}</span></div><div className="mt-7"><div className="mb-2 flex justify-between text-sm"><span className="font-semibold text-slate-700">Completed workflow steps</span><span className="font-bold text-[#2563eb]">{applicationProgress}%</span></div><div className="h-2.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-[#2563eb]" style={{ width: `${applicationProgress}%` }}/></div></div><div className="mt-7 grid gap-3 sm:grid-cols-3"><div className="rounded-lg bg-[#f4f7f9] p-4"><p className="text-xs font-semibold text-slate-400">PROFILE</p><p className="mt-2 text-sm font-bold text-[#102a43]">{profileComplete ? "Basic details saved" : "Needs completion"}</p></div><div className="rounded-lg bg-[#f4f7f9] p-4"><p className="text-xs font-semibold text-slate-400">DOCUMENTS</p><p className="mt-2 text-lg font-bold text-[#102a43]">{documentCount} uploaded{requestedDocuments ? ` · ${requestedDocuments} requested` : ""}</p></div><div className="rounded-lg bg-[#f4f7f9] p-4"><p className="text-xs font-semibold text-slate-400">MESSAGES</p><p className="mt-2 text-lg font-bold text-[#102a43]">{messageCount} received</p></div></div></section>

            <section className="rounded-xl border border-slate-200 bg-white p-6"><p className="text-sm font-semibold text-slate-500">Next step</p><h2 className="mt-2 text-lg font-bold text-[#102a43]">{filing ? "Continue your questionnaire" : "Start a filing"}</h2><p className="mt-2 text-sm leading-6 text-slate-600">{filing ? "Continue adding information for your tax professional to review." : "Create a filing workspace to organize information for professional review."}</p><Link href={filing ? "/questionnaire" : "/new-filing"} className="mt-5 inline-flex w-full justify-center rounded-lg border border-slate-300 py-2.5 text-sm font-bold text-[#102a43]">{filing ? "Continue" : "Create filing"}</Link></section>
          </div>

          <section className="mt-5 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
            <div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-blue-700">Your next steps</p><h2 className="mt-1 text-xl font-bold text-[#102a43]">Personal action center</h2></div><Link href="/filings" className="text-sm font-semibold text-blue-800 underline">View all tax years ({filings.length})</Link></div>
            {!actionItems.length ? <p className="mt-4 rounded-lg bg-emerald-50 p-4 text-sm text-emerald-900">No customer actions are currently due. Check your notifications for updates.</p> : <ul className="mt-4 divide-y divide-slate-100">{actionItems.map((item) => <li key={item.title} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="font-semibold text-slate-800">{item.title}</p><p className="mt-1 text-sm text-slate-600">{item.detail}</p></div><Link href={item.href} className="rounded-lg border border-blue-200 px-3 py-2 text-sm font-semibold text-blue-800">Open</Link></li>)}</ul>}
          </section>

          {filings.length > 1 && <section className="mt-5 rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-bold text-[#102a43]">Previous tax-year records</h2><ul className="mt-3 divide-y divide-slate-100">{filings.slice(1).map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="font-semibold text-slate-800">{item.tax_year} · {item.filing_type}</p><p className="text-sm text-slate-600">{item.status}</p></div><Link href="/filings" className="text-sm font-semibold text-blue-800 underline">Open filing history</Link></li>)}</ul></section>}

          {recentEvents.length > 0 && <section className="mt-5 rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-bold text-[#102a43]">Recent filing activity · {filing?.tax_year}</h2><ul className="mt-3 divide-y divide-slate-100">{recentEvents.map((event, index) => <li key={`${event.event_type}-${index}`} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span className="text-slate-700">{event.to_status ?? event.event_type.replaceAll(".", " ")}</span><time className="text-xs text-slate-500">{new Date(`${event.created_at.replace(" ", "T")}Z`).toLocaleString()}</time></li>)}</ul></section>}

          <div className="mt-5 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            <Link href="/documents" className="rounded-xl border border-slate-200 bg-white p-5 hover:border-blue-200"><div className="flex items-center justify-between"><h2 className="font-bold text-[#102a43]">Documents</h2><Upload size={18} className="text-slate-400"/></div><p className="mt-4 text-sm leading-6 text-slate-600">Upload synthetic documents for local antivirus scanning and professional review.</p><span className="mt-3 inline-flex text-sm font-bold text-blue-700">Open document center</span></Link>
            <section className="rounded-xl border border-slate-200 bg-white p-5"><div className="flex items-center justify-between"><h2 className="font-bold text-[#102a43]">Assigned professional</h2><UserRound size={18} className="text-slate-400"/></div>{preparer ? <><div className="mt-5 flex items-center gap-3"><div className="grid h-12 w-12 place-items-center rounded-full bg-[#102a43] font-bold text-white">{preparer.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</div><div><p className="font-bold text-slate-800">{preparer.name}</p><p className="text-sm text-slate-500">Tax professional</p></div></div><Link href="/messages" className="mt-5 block w-full rounded-lg border border-slate-300 py-2.5 text-center text-sm font-bold text-[#102a43]">Send a secure message</Link></> : <p className="mt-5 text-sm text-slate-500">No tax professional has been assigned yet.</p>}</section>
            <section className="rounded-xl border border-slate-200 bg-white p-5"><div className="flex items-center justify-between"><h2 className="font-bold text-[#102a43]">Invoice status</h2><CircleDollarSign size={18} className="text-slate-400"/></div><div className="mt-5"><p className="text-xs font-semibold text-slate-400">{invoice?.status.toUpperCase() ?? "NO INVOICE"}</p><p className="mt-1 text-2xl font-bold text-[#102a43]">{invoice ? `$${(invoice.amount_cents / 100).toFixed(2)}` : "—"}</p></div><Link href="/payments" className="mt-5 block w-full rounded-lg bg-[#2563eb] py-2.5 text-center text-sm font-bold text-white hover:bg-[#1d4ed8]">View invoices</Link></section>
          </div>
          <footer className="mt-10 border-t border-slate-200 py-6 text-xs text-slate-500">
            <p>© <DynamicYear /> Protaxfiler. All rights reserved.</p>
            <p className="mt-1">CEO: Boddu Naga Malleswara Rao · Developer: Raviteja Vemulapelli</p>
          </footer>

          <section className="mt-5 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-bold text-[#102a43]">Your tax applications</h2><p className="mt-1 text-sm text-slate-600">Each year and return type has a separate saved workspace.</p></div><Link href="/new-filing" className="rounded-lg border border-blue-200 px-3 py-2 text-sm font-semibold text-blue-800">Start another filing</Link></div>
            {filings.length === 0 ? <p className="mt-4 text-sm text-slate-600">No applications yet.</p> : <ul className="mt-4 divide-y divide-slate-100">{filings.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="font-semibold text-slate-800">{item.tax_year} · {item.filing_type}</p><p className="text-sm text-slate-600">{item.status} · Updated {new Date(item.updated_at).toLocaleDateString()}</p></div><Link href={item.status === "Ready for Customer Review" ? "/filing-review" : item.status === "Awaiting Customer Documents" ? "/documents" : "/questionnaire"} className="text-sm font-semibold text-blue-800 underline">{item.status === "Ready for Customer Review" ? "Review return" : item.status === "Awaiting Customer Documents" ? "Provide requested documents" : "Open application"}</Link></li>)}</ul>}
          </section>
        </div>
      </section>
    </main>
  );
}
