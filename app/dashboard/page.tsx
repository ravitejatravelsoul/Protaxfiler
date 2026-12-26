import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ArrowRight, Check, Circle } from "lucide-react";
import PortalShell from "@/components/portal/PortalShell";
import { Empty, Figures, Section, StatusBadge, panel } from "@/components/portal/widgets";
import { getActor } from "@/lib/auth";
import { loadCustomerDashboard, type DashboardData } from "@/lib/customer-dashboard";
import { formatTime } from "@/lib/format-time";
import { isPostgresRuntime } from "@/lib/postgres";
import { homeFor } from "@/lib/portal-navigation";

export const instant = false;

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const submitted = ["Submitted", "In Preparation", "Awaiting Customer Documents", "Ready for Quality Review", "In Quality Review", "Needs Preparation Changes", "Ready for Customer Review", "Customer Acknowledged Review", "Completed"];
const prepared = ["Ready for Customer Review", "Customer Acknowledged Review", "Completed"];

function requirementsFor(data: DashboardData) {
  const status = data.filings[0]?.status ?? "";
  return [
    { label: "Profile details saved", done: data.profileComplete, href: "/profile", action: "Complete your profile" },
    { label: "Tax-year application created", done: data.filings.length > 0, href: "/new-filing", action: "Start a filing" },
    { label: "Questionnaire answered", done: data.questionnaireComplete, href: "/questionnaire", action: "Finish your questionnaire" },
    { label: "Supporting documents provided", done: data.documents.uploaded > 0 && data.requests.length === 0 && data.documents.rejected === 0, href: "/documents", action: "Add your documents" },
    { label: "With your tax professional", done: submitted.includes(status), href: "/questionnaire", action: "Check your application" },
    { label: "Return reviewed by you", done: ["Customer Acknowledged Review", "Completed"].includes(status), href: "/filing-review", action: prepared.includes(status) ? "Review your prepared return" : "See return review" },
  ];
}

export default async function DashboardPage() {
  await connection();
  const actor = await getActor();
  if (!actor) redirect("/login?next=%2Fdashboard");
  if (actor.role !== "customer") redirect(homeFor(actor.role));
  const data = await loadCustomerDashboard(actor);
  const filing = data.filings[0];
  const requirements = requirementsFor(data);
  const done = requirements.filter((item) => item.done).length;
  const progress = Math.round((done / requirements.length) * 100);

  // The most urgent thing first; otherwise the first requirement the customer can act on.
  const unmet = requirements.slice(0, 4).find((item) => !item.done);
  const next = filing?.status === "Ready for Customer Review" ? { title: "Review your prepared return", href: "/filing-review", detail: "A reviewed copy is ready. Acknowledging it is not filing authorization." }
    : data.documents.rejected ? { title: "Replace a returned document", href: "/documents", detail: "Read the reviewer's note and upload a clearer or corrected copy." }
    : data.requests.length ? { title: "Send the requested documents", href: "/documents", detail: `${data.requests[0].category}: ${data.requests[0].instructions}` }
    : data.unreadMessages ? { title: "Read your new message", href: "/messages", detail: "Your tax professional has written to you." }
    : unmet ? { title: unmet.action, href: unmet.href, detail: `Still needed: ${unmet.label.toLowerCase()}.` }
    : { title: "Nothing needs your action", href: "/filings", detail: "We will notify you when your tax professional needs something." };

  return (
    <PortalShell role={actor.role} name={actor.name} postgres={isPostgresRuntime} current="/dashboard" crumb="Overview">
      <p className="eyebrow">{filing ? `${filing.tax_year} tax year` : "Your customer portal"}</p>
      <h1 className="mt-2 text-3xl font-semibold text-navy md:text-4xl">Welcome back, {actor.name}</h1>
      <p className="mt-2 text-sm text-slate-600">Local demo: use synthetic information only.</p>

      <section aria-label="Next recommended action" className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-xl bg-navy p-5 text-white md:p-6">
        <div className="min-w-0"><p className="text-xs font-extrabold uppercase tracking-[0.14em] text-mint">Next recommended action</p><h2 className="mt-1 text-xl font-semibold">{next.title}</h2><p className="mt-1 max-w-xl break-words text-sm text-white/85">{next.detail}</p></div>
        <Link href={next.href} className="inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2.5 text-sm font-extrabold text-navy hover:bg-mint">Go <ArrowRight size={15} aria-hidden="true" /></Link>
      </section>

      <div className="mt-5 grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <Section title="Filing progress" href="/filings" linkText="All applications">
          {!filing ? <Empty>No application yet. <Link href="/new-filing" className="font-bold text-brand-800 underline">Start your first filing</Link>.</Empty> : <>
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">{filing.tax_year} {filing.filing_type} <StatusBadge status={filing.status} /></p>
            <div className="mt-3 flex justify-between text-sm"><span>{done} of {requirements.length} requirements complete</span><strong>{progress}%</strong></div>
            <div role="progressbar" aria-label="Filing progress" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} className="mt-1 h-2.5 rounded-sm bg-slate-100"><div className="h-2.5 rounded-sm bg-brand-600" style={{ width: `${progress}%` }} /></div>
          </>}
          <ul className="mt-4 divide-y divide-navy/5">
            {requirements.map((item) => <li key={item.label} className="flex items-center gap-3 py-2 text-sm">
              {item.done ? <Check size={16} className="shrink-0 text-emerald-700" aria-hidden="true" /> : <Circle size={16} className="shrink-0 text-slate-400" aria-hidden="true" />}
              <span className="min-w-0 flex-1">{item.label}<span className="sr-only">{item.done ? " (complete)" : " (not complete)"}</span></span>
              {!item.done && <Link href={item.href} className="text-xs font-bold text-brand-800 underline">{item.action}</Link>}
            </li>)}
          </ul>
        </Section>

        <div className="grid content-start gap-5">
          <Section title="Outstanding requests">
            {!data.requests.length && !data.documents.rejected ? <Empty>No outstanding document requests.</Empty> : <ul className="space-y-2 text-sm">
              {data.documents.rejected > 0 && <li><Link href="/documents" className="font-bold text-brand-800 underline">{data.documents.rejected} returned document{data.documents.rejected === 1 ? "" : "s"} to replace</Link></li>}
              {data.requests.map((item, index) => <li key={index} className="break-words border-l-[3px] border-amber-500 pl-3"><strong>{item.category}</strong> · {item.instructions}</li>)}
            </ul>}
          </Section>
          <Section title="Your tax professional">
            {filing?.professional ? <p className="text-sm"><strong className="block text-base">{filing.professional}</strong>Assigned to your {filing.tax_year} application.</p>
              : <Empty>{filing?.assigned ? "A tax professional is assigned to your application." : "No tax professional has been assigned yet."}</Empty>}
            <Link href="/messages" className="mt-3 inline-block text-sm font-bold text-brand-700 underline">{data.unreadMessages ? `Secure messages · ${data.unreadMessages} unread` : "Secure messages"}</Link>
          </Section>
        </div>
      </div>

      <div className="mt-5">
        <Figures items={[
          { title: "Documents uploaded", value: data.documents.uploaded, detail: data.requests.length ? `${data.requests.length} requested` : "For the active year", href: "/documents" },
          { title: "Invoice balance", value: money(data.invoices.outstandingCents), detail: data.invoices.count ? `${data.invoices.count} invoice${data.invoices.count === 1 ? "" : "s"}; payments are not enabled` : "No invoices", href: "/payments" },
          { title: "Referral credit", value: money(data.referrals.availableCents), detail: `${data.referrals.signups} referred sign-up${data.referrals.signups === 1 ? "" : "s"}; not cash`, href: "/referrals" },
          { title: "Unread notifications", value: data.unreadNotifications, detail: "Private in-app updates", href: "/notifications" },
        ]} />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Section title="Recent messages">
          {!data.messages.length ? <Empty>No messages yet.</Empty> : <ul className="divide-y divide-navy/5">{data.messages.map((item) => <li key={item.id} className="py-2 text-sm">
            <p className="flex flex-wrap justify-between gap-2"><strong>{item.from}{item.unread ? " · New" : ""}</strong><span className="text-xs text-slate-600">{formatTime(item.at)}</span></p>
            <p className="line-clamp-2 break-words text-slate-700">{item.body}</p></li>)}</ul>}
        </Section>
        <Section title="Recent notifications" href="/notifications" linkText="Open inbox">
          {!data.notifications.length ? <Empty>No notifications yet.</Empty> : <ul className="divide-y divide-navy/5">{data.notifications.map((item) => <li key={item.id} className="py-2 text-sm">
            <p className="font-bold">{item.title}{item.unread ? " · New" : ""}</p><p className="break-words text-slate-700">{item.message}</p></li>)}</ul>}
        </Section>
      </div>

      <section aria-label="Tax-year history" className={`mt-5 ${panel}`}>
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-extrabold">Your tax-year applications</h2><Link href="/new-filing" className="text-sm font-bold text-brand-700 underline">Start another filing</Link></div>
        {!data.filings.length ? <p className="mt-3 text-sm text-slate-600">No applications saved yet.</p> : <ul className="mt-3 divide-y divide-navy/5">{data.filings.map((item, index) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <p className="text-sm font-semibold">{item.tax_year} · {item.filing_type} {index > 0 && <span className="font-normal text-slate-600">(previous)</span>}</p><StatusBadge status={item.status} /></li>)}</ul>}
      </section>
    </PortalShell>
  );
}
