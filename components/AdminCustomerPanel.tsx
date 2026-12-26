"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Pager, { type PageInfo } from "@/components/Pager";

type Customer = { id: string; name: string; email: string; is_active: number; filing_count: number; latest_tax_year: number | null; latest_status: string | null };

type Detail = {
  customer: { id: string; name: string; email: string };
  filings: Array<{ id: string; tax_year: number; filing_type: string; status: string }>;
  invoices: Array<{ id: string; description: string; status: string; balance_cents: number }>;
  supportCases: Array<{ id: string; subject: string; status: string; priority: string }>;
};

export default function AdminCustomerPanel({ details = false }: { details?: boolean }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [info, setInfo] = useState<PageInfo | null>(null);

  // PostgreSQL searches and pages on the server; SQLite returns the list and it is filtered here.
  const load = useCallback(async () => {
    const parameters = new URLSearchParams({ resource: "customers", page: String(page), q: query.trim() });
    const response = await fetch(`/api/workflows?${parameters}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load customer records.");
    setCustomers(result.customers ?? []);
    setInfo(result.pagination ?? null);
  }, [page, query]);

  useEffect(() => {
    const timer = setTimeout(() => void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load customer records.")), 200);
    return () => clearTimeout(timer);
  }, [load]);
  async function open(customerId: string) {
    const response = await fetch(`/api/workflows?resource=customer&id=${customerId}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) return setError(result.error ?? "Could not load the customer.");
    setDetail(result);
  }
  const filtered = customers.filter((item) => `${item.name} ${item.email}`.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <section className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="font-bold text-navy">Customer directory</h2><p className="mt-1 text-sm text-slate-600">Contact and filing-summary fields only; tax return contents are not shown.</p></div><label className="text-sm font-semibold text-slate-600">Search customers<input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} className="mt-1 block h-10 rounded-lg border border-slate-300 px-3 font-normal" /></label></div>
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!error && !filtered.length && <p className="mt-5 text-sm text-slate-600">{customers.length || query.trim() ? "No customers match this search." : "No customer accounts are available."}</p>}
      {filtered.length > 0 && <div className="mt-4 overflow-x-auto"><table className="stack-table w-full sm:min-w-[600px] text-left text-sm"><thead><tr className="border-b text-xs uppercase tracking-wide text-slate-500"><th className="py-3 pr-4">Customer</th><th className="py-3 pr-4">Tax years</th><th className="py-3 pr-4">Latest workflow</th><th className="py-3">Account</th></tr></thead><tbody>{filtered.map((item) => <tr key={item.id} className="border-b border-slate-100"><td data-label="Customer" className="py-3 pr-4">{details ? <button type="button" onClick={() => void open(item.id)} className="block font-semibold text-brand-800 underline">{item.name}</button> : <span className="block font-semibold text-slate-800">{item.name}</span>}<span className="text-xs text-slate-600">{item.email}</span></td><td data-label="Tax years" className="py-3 pr-4">{item.filing_count}</td><td data-label="Latest workflow" className="py-3 pr-4">{item.latest_tax_year ? `${item.latest_tax_year} · ${item.latest_status}` : "No application"}</td><td data-label="Account" className="py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${item.is_active ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{item.is_active ? "Active" : "Suspended"}</span></td></tr>)}</tbody></table></div>}
      <Pager info={info} onPage={setPage} label="Customer" />
      {detail && <div className="mt-4 rounded-lg border border-slate-200 p-4 text-sm" aria-label="Customer detail" role="region">
        <h3 className="font-bold text-navy">{detail.customer.name} · {detail.customer.email}</h3>
        <h4 className="mt-3 font-semibold">Filings</h4>
        <ul>{detail.filings.map((item) => <li key={item.id}><Link href={`/admin?applicationId=${item.id}`} className="text-brand-800 underline">{item.tax_year} {item.filing_type} · {item.status}</Link></li>)}{!detail.filings.length && <li>None</li>}</ul>
        <h4 className="mt-3 font-semibold">Invoices</h4>
        <ul>{detail.invoices.map((item) => <li key={item.id}><Link href="/billing" className="text-brand-800 underline">{item.description} · {item.status.replace("_", " ")} · ${(item.balance_cents / 100).toFixed(2)}</Link></li>)}{!detail.invoices.length && <li>None</li>}</ul>
        <h4 className="mt-3 font-semibold">Support cases</h4>
        <ul>{detail.supportCases.map((item) => <li key={item.id}><Link href="/support" className="text-brand-800 underline">{item.subject} · {item.status.replace("_", " ")} · {item.priority}</Link></li>)}{!detail.supportCases.length && <li>None</li>}</ul>
      </div>}
      <Link href="/reports" className="mt-4 inline-block text-sm font-semibold text-brand-800 underline">Open aggregate reports</Link>
    </section>
  );
}
