"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Metrics = {
  customers: number;
  newCustomers30d: number;
  activeApplications: number;
  completedApplications: number;
  requiringAttention: number;
  openLeads: number;
  openSupport: number;
  revenueCollectedCents: number;
  accountsReceivableCents: number;
  staffWorkload: Array<{ id: string; name: string; role: string; assigned_applications: number }>;
  filingStatuses: Array<{ tax_year: number; status: string; count: number }>;
};
type AuditEvent = { id: number; actor_name: string; action: string; target_id: string | null; created_at: string };

export default function AdminOperationsPanel({ view, billingHref = "/reports" }: { view: "dashboard" | "reports" | "audit"; billingHref?: string }) {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const requests = view === "audit"
      ? [fetch("/api/workflows?resource=audit", { cache: "no-store" })]
      : [fetch("/api/workflows?resource=reports", { cache: "no-store" })];
    Promise.all(requests).then(async ([response]) => {
      if (response.status === 501) {
        setUnavailable(true);
        return;
      }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load administration data.");
      if (view === "audit") setEvents(result.events ?? []);
      else setMetrics(result.metrics ?? null);
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load administration data."));
  }, [view]);

  if (unavailable) return <p className="mt-7 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">Operational reports and the audit viewer are not yet available in PostgreSQL mode.</p>;
  if (error) return <p role="alert" className="mt-7 rounded-lg bg-red-50 p-4 text-sm text-red-800">{error}</p>;
  if (view === "audit") return (
    <section className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <div><h2 className="font-bold text-navy">Append-only security and business events</h2><p className="mt-1 text-sm text-slate-600">Metadata only; sensitive event details are not displayed here.</p></div>
      {!events.length ? <p className="mt-5 text-sm text-slate-600">No recorded events yet.</p> : <div className="mt-4 overflow-x-auto"><table className="stack-table w-full sm:min-w-[600px] text-left text-sm"><thead><tr className="border-b text-xs uppercase tracking-wide text-slate-500"><th className="py-3 pr-4">Time</th><th className="py-3 pr-4">Actor</th><th className="py-3 pr-4">Event</th><th className="py-3">Record ID</th></tr></thead><tbody>{events.map((event) => <tr key={event.id} className="border-b border-slate-100"><td data-label="Time" className="py-3 pr-4">{new Date(`${event.created_at.replace(" ", "T")}Z`).toLocaleString()}</td><td data-label="Actor" className="py-3 pr-4">{event.actor_name}</td><td data-label="Event" className="py-3 pr-4">{event.action}</td><td data-label="Record ID" className="py-3 font-mono text-xs">{event.target_id ?? "—"}</td></tr>)}</tbody></table></div>}
    </section>
  );

  if (!metrics) return <p className="mt-7 rounded-xl bg-white p-5 text-sm text-slate-600">Loading live local metrics…</p>;

  const cards = [
    ["Customers", metrics.customers, `${metrics.newCustomers30d} new in 30 days`, "/customers"],
    ["Active applications", metrics.activeApplications, `${metrics.completedApplications} completed`, "/queue"],
    ["Needs attention", metrics.requiringAttention, "Customer or staff action needed", "/queue"],
    ["Open leads", metrics.openLeads, "Not closed or converted", "/leads"],
    ["Open support", metrics.openSupport, "Unresolved local cases", "/support"],
    ["Accounts receivable", `$${(metrics.accountsReceivableCents / 100).toFixed(2)}`, "Recorded outstanding invoices", billingHref],
    ["Revenue recorded", `$${(metrics.revenueCollectedCents / 100).toFixed(2)}`, "Recorded test payments", billingHref],
  ] as const;
  const maximum = Math.max(1, ...metrics.filingStatuses.map((item) => item.count));

  return (
    <div className="mt-7 space-y-5">
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([title, value, detail, href]) => <Link key={title} href={href} className="rounded-xl border border-slate-200 bg-white p-5 transition hover:border-brand-300 hover:shadow-sm">
          <p className="text-sm font-semibold text-slate-500">{title}</p><p className="mt-2 text-3xl font-bold tracking-tight text-navy">{value}</p><p className="mt-1 text-xs text-slate-600">{detail}</p>
        </Link>)}
      </section>
      <section className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-bold text-navy">Applications by tax year and status</h2>
          {!metrics.filingStatuses.length ? <p className="mt-4 text-sm text-slate-600">No application records.</p> : <ul className="mt-4 space-y-4">{metrics.filingStatuses.map((item) => <li key={`${item.tax_year}-${item.status}`}><div className="flex justify-between gap-3 text-sm"><span>{item.tax_year} · {item.status}</span><strong>{item.count}</strong></div><div className="mt-1 h-2 rounded bg-slate-100"><div className="h-2 rounded bg-brand-600" style={{ width: `${Math.max(8, (item.count / maximum) * 100)}%` }} /></div></li>)}</ul>}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-bold text-navy">Assigned staff workload</h2>
          {!metrics.staffWorkload.length ? <p className="mt-4 text-sm text-slate-600">No active staff accounts.</p> : <ul className="mt-4 divide-y divide-slate-100">{metrics.staffWorkload.map((staff) => <li key={staff.id} className="flex items-center justify-between gap-3 py-3"><div><p className="font-semibold text-slate-800">{staff.name}</p><p className="text-xs capitalize text-slate-500">{staff.role.replaceAll("_", " ")}</p></div><span className="rounded-full bg-brand-50 px-3 py-1 text-sm font-bold text-brand-800">{staff.assigned_applications}</span></li>)}</ul>}
        </div>
      </section>
      <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950">Local operational metrics only. Revenue reflects invoice records marked paid; no payment was processed. Customer satisfaction, staffing availability, and verified filing acceptance are not collected or inferred.</p>
    </div>
  );
}
