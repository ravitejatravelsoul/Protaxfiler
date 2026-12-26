"use client";

import Link from "next/link";
import { useState } from "react";
import Pager, { type PageInfo } from "@/components/Pager";
import { formatTime } from "@/lib/format-time";
import { card, Feedback, heading, money, useWorkflow } from "@/components/pg/shared";

type Data = {
  referralCode: string | null;
  referrals: Array<{ id: string; referred_name: string; status: string; created_at: string }>;
  ledger: Array<{ id: string; kind: string; amount_cents: number; note: string; created_at: string }>;
  balanceCents: number;
  pagination: PageInfo;
  ledgerPagination: PageInfo;
};

export default function ReferralPanel() {
  const [page, setPage] = useState(1);
  const [ledgerPage, setLedgerPage] = useState(1);
  const { data, error } = useWorkflow<Data>(`resource=referrals&page=${page}&ledgerPage=${ledgerPage}`);
  if (!data) return <div className="mt-7"><Feedback error={error} message="" />{!error && <p className="text-sm text-slate-600">Loading referrals…</p>}</div>;
  // Records load after hydration, so the browser origin is available here.
  const link = `${window.location.origin}/register?ref=${data.referralCode ?? ""}`;
  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message="" />
      {data.referralCode && <section className={card}>
        <h2 className={heading}>Your referral code</h2>
        <p className="mt-2 font-mono text-2xl font-bold text-[#102a43]" data-testid="referral-code">{data.referralCode}</p>
        <p className="mt-2 break-all text-sm text-slate-600">Referral link: <a href={link} className="font-semibold text-blue-800 underline">{link}</a></p>
        <p className="mt-1 text-xs text-slate-500">Share only with people you know. You cannot refer yourself.</p>
      </section>}
      <section className={card}>
        <h2 className={heading}>Attributed sign-ups</h2>
        {!data.referrals.length ? <p className="mt-3 text-sm text-slate-600">No referred sign-ups yet.</p> : <ul className="mt-3 divide-y divide-slate-100">{data.referrals.map((item) => <li key={item.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{item.referred_name} · {formatTime(item.created_at)}</span><span className="font-semibold text-blue-800">{item.status}</span></li>)}</ul>}
        <Pager info={data.pagination} onPage={setPage} label="Sign-up" />
      </section>
      <section className={card}>
        <h2 className={heading}>Credit ledger</h2>
        <p className="mt-1 text-sm text-slate-600">Available credit <strong data-testid="credit-balance">{money(data.balanceCents)}</strong>. It is not cash, a payment method, or a tax credit. <Link href="/payments" className="font-semibold text-blue-800 underline">Apply it to an invoice</Link>.</p>
        <ul className="mt-3 divide-y divide-slate-100">{data.ledger.map((item) => <li key={item.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{item.kind.replaceAll("_", " ")} · {item.note} · {formatTime(item.created_at)}</span><span className="font-mono">{money(item.amount_cents)}</span></li>)}</ul>
        <Pager info={data.ledgerPagination} onPage={setLedgerPage} label="Ledger" />
      </section>
    </div>
  );
}
