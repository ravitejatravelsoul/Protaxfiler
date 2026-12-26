"use client";

import Link from "next/link";
import { useState } from "react";
import Pager, { type PageInfo } from "@/components/Pager";
import { card, Feedback, heading, input, label, money, useWorkflow } from "@/components/pg/shared";

type Count = { status: string; count: number };
type Data = {
  metrics: {
    customers: number; newCustomers30d: number; activeApplications: number; completedApplications: number; requiringAttention: number;
    openLeads: number; openSupport: number; revenueCollectedCents: number; accountsReceivableCents: number; averageResolutionHours: number | null;
    staffWorkload: Array<{ id: string; name: string; role: string; assigned_applications: number }>;
    filingStatuses: Array<{ tax_year: number; status: string; count: number }>;
    leadStatuses: Count[]; referralStatuses: Count[];
    supportStatuses: Array<{ status: string; priority: string; count: number }>;
    referralCredit: { awarded: number; redeemed: number; available: number };
    balances: Array<{ customer_id: string; customer_name: string; balance_cents: number }>;
    notifications: Array<{ category: string; total: number; unread: number }>;
  };
  filings: Array<{ id: string; customer_name: string; tax_year: number; filing_type: string; status: string }>;
  pagination: PageInfo | null;
};

export default function AdminReports() {
  const [taxYear, setTaxYear] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const { data, error } = useWorkflow<Data>(`resource=reports&taxYear=${taxYear}&status=${encodeURIComponent(status)}&page=${page}`);
  if (!data) return <div className="mt-7"><Feedback error={error} message="" />{!error && <p className="text-sm text-slate-600">Loading reports…</p>}</div>;
  const metrics = data.metrics;
  const cards = [
    ["Customers", metrics.customers, `${metrics.newCustomers30d} new in 30 days`, "/customers"],
    ["Active applications", metrics.activeApplications, `${metrics.completedApplications} acknowledged`, "/admin"],
    ["Needs attention", metrics.requiringAttention, "Customer or staff action needed", "/admin"],
    ["Open leads", metrics.openLeads, "Not closed or converted", "/leads"],
    ["Open support", metrics.openSupport, metrics.averageResolutionHours === null ? "No resolved cases yet" : `Average resolution ${metrics.averageResolutionHours} h`, "/support"],
    ["Accounts receivable", money(metrics.accountsReceivableCents), "Outstanding invoice balances", "/billing"],
    ["Test payments recorded", money(metrics.revenueCollectedCents), "Manual records; no money moved", "/billing"],
  ] as const;
  const list = (title: string, href: string, rows: Array<[string, string | number]>, empty: string) => (
    <section className={card}>
      <div className="flex justify-between gap-3"><h2 className={heading}>{title}</h2><Link href={href} className="text-sm font-semibold text-blue-800 underline">Open</Link></div>
      {!rows.length ? <p className="mt-3 text-sm text-slate-600">{empty}</p> : <ul className="mt-3 divide-y divide-slate-100">{rows.map(([name, value]) => <li key={name} className="flex justify-between gap-3 py-2 text-sm"><span>{name}</span><strong>{value}</strong></li>)}</ul>}
    </section>
  );
  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message="" />
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{cards.map(([title, value, detail, href]) => <Link key={title} href={href} aria-label={title} className={`${card} hover:border-blue-300`}><p className="text-sm font-semibold text-slate-500">{title}</p><p className="mt-2 text-3xl font-bold text-[#102a43]">{value}</p><p className="mt-1 text-xs text-slate-600">{detail}</p></Link>)}</section>
      <section className={card}>
        <h2 className={heading}>Filing report</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className={label}>Tax year<select value={taxYear} onChange={(event) => { setTaxYear(event.target.value); setPage(1); }} className={input}><option value="">All years</option>{["2026", "2025", "2024", "2023", "2022"].map((item) => <option key={item}>{item}</option>)}</select></label>
          <label className={label}>Filing status<select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }} className={input}><option value="">All statuses</option>{[...new Set(metrics.filingStatuses.map((item) => item.status).concat(status ? [status] : []))].map((item) => <option key={item}>{item}</option>)}</select></label>
        </div>
        <ul className="mt-3 divide-y divide-slate-100">{metrics.filingStatuses.map((item) => <li key={`${item.tax_year}-${item.status}`} className="flex justify-between gap-3 py-2 text-sm"><button type="button" onClick={() => { setTaxYear(String(item.tax_year)); setStatus(item.status); setPage(1); }} className="font-semibold text-blue-800 underline">{item.tax_year} · {item.status}</button><strong>{item.count}</strong></li>)}</ul>
        {data.filings.length > 0 && <div className="mt-4"><h3 className="text-sm font-bold text-slate-700">Matching filings</h3><ul className="mt-2 space-y-1 text-sm">{data.filings.map((item) => <li key={item.id}><Link href={`/admin?applicationId=${item.id}`} className="text-blue-800 underline">{item.customer_name} · {item.tax_year} {item.filing_type} · {item.status}</Link></li>)}</ul><Pager info={data.pagination} onPage={setPage} label="Filing report" /></div>}
      </section>
      <div className="grid gap-5 md:grid-cols-2">
        {list("Staff workload", "/staff", metrics.staffWorkload.map((item) => [`${item.name} · ${item.role.replaceAll("_", " ")}`, item.assigned_applications]), "No preparers or reviewers yet.")}
        {list("CRM performance", "/leads", metrics.leadStatuses.map((item) => [item.status, item.count]), "No leads yet.")}
        {list("Support metrics", "/support", metrics.supportStatuses.map((item) => [`${item.status.replace("_", " ")} · ${item.priority}`, item.count]), "No support cases yet.")}
        {list("Referral report", "/referral-admin", [...metrics.referralStatuses.map((item): [string, number] => [item.status, item.count]), ["Credit awarded", money(metrics.referralCredit.awarded)], ["Credit redeemed", money(metrics.referralCredit.redeemed)], ["Credit available", money(metrics.referralCredit.available)]], "No referrals yet.")}
        {list("Invoice balances", "/billing", metrics.balances.map((item) => [item.customer_name + ` (${item.customer_id.slice(0, 8)})`, money(item.balance_cents)]), "No outstanding balances.")}
        {list("Notification delivery (in-app only)", "/notifications", metrics.notifications.map((item) => [item.category, `${item.total} · ${item.unread} unread`]), "No notifications yet.")}
      </div>
      <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">Figures come from local PostgreSQL records. Email and SMS delivery are disabled; no filing acceptance or payment is inferred.</p>
    </div>
  );
}
