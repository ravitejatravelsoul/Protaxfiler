"use client";

import { useEffect, useState } from "react";

type Invoice = { id: string; application_id: string | null; amount_cents: number; description: string; status: string; created_at: string };

export default function InvoiceCenter() {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/workflows?resource=invoices", { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load invoices.");
      setInvoices(result.invoices ?? []);
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load invoices."));
  }, []);
  const outstanding = invoices.filter((item) => item.status === "outstanding").reduce((sum, item) => sum + item.amount_cents, 0);
  return (
    <section className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="font-bold text-[#102a43]">Local invoice records</h2><p className="mt-1 text-sm text-slate-600">Outstanding ledger total · ${(outstanding / 100).toFixed(2)}</p></div><span className="text-xs font-semibold text-slate-500">No payments accepted</span></div>
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!error && !invoices.length && <p className="mt-4 text-sm text-slate-600">No invoice records are linked to this account.</p>}
      {invoices.length > 0 && <ul className="mt-4 divide-y divide-slate-100">{invoices.map((invoice) => <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="font-semibold text-slate-800">{invoice.description}</p><p className="text-xs text-slate-500">Invoice {invoice.id} · {new Date(invoice.created_at).toLocaleDateString()}</p></div><div className="text-right"><p className="font-bold text-[#102a43]">${(invoice.amount_cents / 100).toFixed(2)}</p><p className="text-xs font-semibold uppercase text-blue-800">{invoice.status}</p></div></li>)}</ul>}
    </section>
  );
}
