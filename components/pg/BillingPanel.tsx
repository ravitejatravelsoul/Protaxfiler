"use client";

import { useState } from "react";
import Pager, { SearchBox, type PageInfo } from "@/components/Pager";
import { Facts, Loading } from "@/components/portal/ui";
import { Empty, StatusBadge } from "@/components/portal/widgets";
import { formatTime } from "@/lib/format-time";
import { card, danger, Feedback, heading, input, label, money, primary, secondary, toCents, useWorkflow } from "@/components/pg/shared";

type Entry = { id: string; kind: string; amount_cents: number; description: string; created_at: string };
type Invoice = {
  id: string; customer_id: string; customer_name: string; description: string; status: string; created_at: string;
  amount_cents: number; paid_cents: number; credit_cents: number; balance_cents: number; cancel_reason: string | null; entries: Entry[];
};
type Data = { invoices: Invoice[]; creditBalances: Record<string, number>; customers: Array<{ id: string; name: string; email: string }>; pagination: PageInfo; outstandingCents: number };

function Figure({ title, detail, children }: { title: string; detail: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 bg-white p-4">
      <p className="text-sm font-semibold text-slate-600">{title}</p>
      <p className="display mt-1 break-words text-2xl font-semibold text-navy">{children}</p>
      <p className="mt-1 text-xs text-slate-600">{detail}</p>
    </div>
  );
}

export default function BillingPanel({ admin }: { admin: boolean }) {
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [customerQuery, setCustomerQuery] = useState("");
  const [page, setPage] = useState(1);
  const { data, error, message, busy, post, setError } = useWorkflow<Data>(
    `resource=invoices&page=${page}&status=${filter}&q=${encodeURIComponent(search)}&customerQuery=${encodeURIComponent(customerQuery)}`);

  /** Each submission carries its own identifier, so a retried request is recorded once. */
  async function submit(event: React.FormEvent<HTMLFormElement>, action: string, extra: Record<string, string> = {}) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries()) as Record<string, string>;
    const payload: Record<string, unknown> = { ...values, ...extra, requestId: crypto.randomUUID() };
    if ("amount" in values) {
      const amountCents = toCents(values.amount);
      if (amountCents === null) return setError("Enter an amount such as 125.00.");
      payload.amountCents = amountCents;
    }
    if (await post(action, payload)) form.reset();
  }

  if (!data) return <div className="mt-7"><Feedback error={error} message="" />{!error && <Loading>Loading invoices…</Loading>}</div>;
  const invoices = data.invoices;
  const ownCredit = Object.values(data.creditBalances)[0] ?? 0;

  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message={message} />
      <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Online payment is disabled: no payment provider is connected. Payments shown here are manual test records; no money moves.</p>
      <section aria-label="Invoice summary" className={`grid gap-px overflow-hidden rounded-xl border border-navy/10 bg-navy/10 ${admin ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
        <Figure title="Outstanding total" detail={filter || search ? "Across invoices matching your view" : "Across all invoices"}><span data-testid="outstanding-total">{money(data.outstandingCents)}</span></Figure>
        <Figure title="Invoices" detail={filter || search ? "Matching your view" : "On record"}>{data.pagination.total}</Figure>
        {!admin && <Figure title="Available referral credit" detail="Usable against an open invoice">{money(ownCredit)}</Figure>}
      </section>
      {!admin && (
        <p className="rounded-xl border border-navy/10 bg-white p-4 text-sm text-slate-700">
          <strong className="text-navy">Next step: </strong>
          {data.outstandingCents > 0
            ? ownCredit > 0 ? "apply your referral credit to an open invoice below." : "there is nothing to pay online. Your tax professional records payments; use Help and support if a balance looks wrong."
            : filter || search ? "no balance is outstanding in this view." : "nothing is outstanding."}
        </p>
      )}
      {admin && <SearchBox label="Find a customer to invoice" onSearch={setCustomerQuery} />}
      {admin && (
        <form onSubmit={(event) => void submit(event, "invoice.create")} className={card}>
          <h2 className={heading}>Create an invoice</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label className={label}>Customer<select name="customerId" required defaultValue="" className={input}>
              <option value="" disabled>Select a customer</option>
              {data.customers.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.email}</option>)}
            </select></label>
            <label className={label}>Service description<input name="description" required maxLength={240} className={input} /></label>
            <label className={label}>Service charge (USD)<input name="amount" inputMode="decimal" required className={input} /></label>
          </div>
          <button disabled={busy} className={`${primary} mt-3`}>Create invoice</button>
        </form>
      )}
      <section className={card}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className={heading}>{admin ? "Invoices and balances" : "Invoice history"}</h2>
            <p className="mt-1 text-sm text-slate-600">{admin ? "Record payments, adjustments and cancellations." : "Charges, payments and credit for each invoice."}</p>
          </div>
          <label className={label}>Show<select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }} className={input}>
            <option value="">All invoices</option><option value="outstanding">Outstanding</option><option value="partially_paid">Partially paid</option><option value="paid">Paid</option><option value="void">Cancelled</option>
          </select></label>
        </div>
        <div className="mt-3"><SearchBox label="Search invoices" onSearch={(value) => { setSearch(value); setPage(1); }} /></div>
        {!invoices.length && <div className="mt-4"><Empty>No invoices to show.</Empty></div>}
        <ul className="mt-4 space-y-4">{invoices.map((invoice) => {
          const credit = data.creditBalances[invoice.customer_id] ?? 0;
          const open = invoice.status !== "void";
          const settled = invoice.paid_cents + invoice.credit_cents;
          const percent = invoice.amount_cents > 0 ? Math.max(0, Math.min(100, Math.round((settled / invoice.amount_cents) * 100))) : 0;
          return (
            <li key={invoice.id} className="rounded-lg border border-slate-200 p-4" aria-label={`Invoice ${invoice.description}`}>
              <div className="flex flex-wrap justify-between gap-3">
                <div><h3 className="font-semibold text-slate-800">{invoice.description}</h3><p className="text-xs text-slate-500">{admin ? `${invoice.customer_name} · ` : ""}{formatTime(invoice.created_at)}</p></div>
                <div className="text-right"><p className="font-bold text-navy">Balance {money(invoice.balance_cents)}</p><StatusBadge status={invoice.status === "void" ? "cancelled" : invoice.status} /></div>
              </div>
              {open && (
                <div className="mt-3">
                  <p className="text-xs font-semibold text-slate-600">{percent}% settled</p>
                  <div role="progressbar" aria-label={`Settled portion of ${invoice.description}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-1 h-2 overflow-hidden rounded bg-slate-200"><div className="h-full bg-brand-600" style={{ width: `${percent}%` }} /></div>
                </div>
              )}
              <div className="mt-3"><Facts items={[{ label: "Charges", value: money(invoice.amount_cents) }, { label: "Test payments", value: money(invoice.paid_cents) }, { label: "Credit", value: money(invoice.credit_cents) }]} /></div>
              {invoice.cancel_reason && <p className="mt-3 rounded-lg bg-slate-100 p-3 text-sm text-slate-700">Cancelled: {invoice.cancel_reason}</p>}
              <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold text-brand-800">Ledger entries ({invoice.entries.length})</summary>
                <table className="stack-table mt-2 w-full text-left text-sm">
                  <thead><tr className="text-xs uppercase tracking-wide text-slate-600"><th className="py-1.5 pr-3">Date</th><th className="py-1.5 pr-3">Type</th><th className="py-1.5 pr-3">Description</th><th className="py-1.5 text-right">Amount</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">{invoice.entries.map((entry) => <tr key={entry.id}><td data-label="Date" className="py-1.5 pr-3">{formatTime(entry.created_at)}</td><td data-label="Type" className="py-1.5 pr-3">{entry.kind.replaceAll("_", " ")}</td><td data-label="Description" className="break-words py-1.5 pr-3">{entry.description}</td><td data-label="Amount" className="py-1.5 text-right font-mono">{money(entry.amount_cents)}</td></tr>)}</tbody>
                </table>
              </details>
              {open && invoice.balance_cents > 0 && credit > 0 && (
                <form onSubmit={(event) => void submit(event, "invoice.redeem-credit", { invoiceId: invoice.id })} className="mt-3 flex flex-wrap items-end gap-2">
                  <label className={label}>Credit to apply (USD)<input name="amount" inputMode="decimal" required defaultValue={(Math.min(credit, invoice.balance_cents) / 100).toFixed(2)} className={input} /></label>
                  <button disabled={busy} className={secondary}>Apply referral credit</button>
                </form>
              )}
              {admin && open && (
                <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
                  <h4 className="text-sm font-bold text-navy">Manage this invoice</h4>
                  <form onSubmit={(event) => void submit(event, "invoice.adjust", { invoiceId: invoice.id })} className="grid gap-2 sm:grid-cols-4 sm:items-end">
                    <label className={label}>Entry type<select name="kind" className={input}><option value="charge">Service charge</option><option value="discount">Discount</option><option value="adjustment">Adjustment (+/−)</option></select></label>
                    <label className={label}>Entry amount<input name="amount" inputMode="decimal" required className={input} /></label>
                    <label className={label}>Entry description<input name="description" required maxLength={240} className={input} /></label>
                    <button disabled={busy} className={secondary}>Add entry</button>
                  </form>
                  <form onSubmit={(event) => void submit(event, "invoice.payment", { invoiceId: invoice.id })} className="flex flex-wrap items-end gap-2">
                    <label className={label}>Test payment (USD)<input name="amount" inputMode="decimal" required className={input} /></label>
                    <button disabled={busy} className={secondary}>Record test payment</button>
                  </form>
                  <form onSubmit={(event) => { if (window.confirm("Cancel this invoice? Applied credit and test payments are reversed.")) void submit(event, "invoice.cancel", { invoiceId: invoice.id }); else event.preventDefault(); }} className="flex flex-wrap items-end gap-2">
                    <label className={label}>Cancellation reason<input name="reason" required maxLength={500} className={input} /></label>
                    <button disabled={busy} className={danger}>Cancel invoice</button>
                  </form>
                </div>
              )}
            </li>
          );
        })}</ul>
        <Pager info={data.pagination} onPage={setPage} label="Invoice" />
      </section>
    </div>
  );
}
