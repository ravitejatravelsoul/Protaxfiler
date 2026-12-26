"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, Facts, Loading } from "@/components/portal/ui";
import { Empty, StatusBadge } from "@/components/portal/widgets";
import { Feedback, money } from "@/components/pg/shared";
import { formatTime } from "@/lib/format-time";

type Invoice = { id: string; application_id: string | null; amount_cents: number; description: string; status: string; created_at: string };

export default function InvoiceCenter() {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    fetch("/api/workflows?resource=invoices", { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load invoices.");
      setInvoices(result.invoices ?? []);
      setLoaded(true);
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load invoices."));
  }, []);
  const outstanding = invoices.filter((item) => item.status === "outstanding").reduce((sum, item) => sum + item.amount_cents, 0);
  if (!loaded) return <div className="mt-7">{error ? <Feedback error={error} message="" /> : <Loading>Loading invoices…</Loading>}</div>;
  return (
    <div className="mt-7 space-y-5">
      <Card title="Local invoice records" description="Online payment is disabled: no payment provider is connected and no money moves.">
        <Facts items={[{ label: "Outstanding total", value: money(outstanding) }, { label: "Invoices", value: String(invoices.length) }]} />
      </Card>
      <Card title="Invoice history">
        {!invoices.length ? <Empty>No invoice records are linked to this account.</Empty> : <ul className="space-y-3">{invoices.map((invoice) => (
          <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-navy/10 p-3">
            <div className="min-w-0"><p className="font-semibold text-navy">{invoice.description}</p><p className="text-xs text-slate-600">Invoice {invoice.id.slice(0, 8)} · {formatTime(invoice.created_at)}</p></div>
            <div className="text-right"><p className="font-bold text-navy">{money(invoice.amount_cents)}</p><StatusBadge status={invoice.status} /></div>
          </li>
        ))}</ul>}
        <p className="mt-4 text-sm text-slate-700">Questions about a charge? <Link href="/help" className="font-bold text-brand-800 underline">Open a support case</Link>.</p>
      </Card>
    </div>
  );
}
