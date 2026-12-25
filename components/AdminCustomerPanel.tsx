"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

type Customer = { id: string; name: string; email: string; is_active: number; filing_count: number; latest_tax_year: number | null; latest_status: string | null };

export default function AdminCustomerPanel() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/workflows?resource=customers", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load customer records.");
    setCustomers(result.customers ?? []);
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load customer records."));
  }, [load]);
  const filtered = customers.filter((item) => `${item.name} ${item.email}`.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <section className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="font-bold text-[#102a43]">Customer directory</h2><p className="mt-1 text-sm text-slate-600">Contact and filing-summary fields only; tax return contents are not shown.</p></div><label className="text-sm font-semibold text-slate-600">Search customers<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} className="mt-1 block h-10 rounded-lg border border-slate-300 px-3 font-normal" /></label></div>
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!error && !filtered.length && <p className="mt-5 text-sm text-slate-600">{customers.length ? "No customers match this search." : "No customer accounts are available."}</p>}
      {filtered.length > 0 && <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[600px] text-left text-sm"><thead><tr className="border-b text-xs uppercase tracking-wide text-slate-500"><th className="py-3 pr-4">Customer</th><th className="py-3 pr-4">Tax years</th><th className="py-3 pr-4">Latest workflow</th><th className="py-3">Account</th></tr></thead><tbody>{filtered.map((item) => <tr key={item.id} className="border-b border-slate-100"><td className="py-3 pr-4"><span className="block font-semibold text-slate-800">{item.name}</span><span className="text-xs text-slate-600">{item.email}</span></td><td className="py-3 pr-4">{item.filing_count}</td><td className="py-3 pr-4">{item.latest_tax_year ? `${item.latest_tax_year} · ${item.latest_status}` : "No application"}</td><td className="py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${item.is_active ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{item.is_active ? "Active" : "Suspended"}</span></td></tr>)}</tbody></table></div>}
      <Link href="/reports" className="mt-4 inline-block text-sm font-semibold text-blue-800 underline">Open aggregate reports</Link>
    </section>
  );
}
