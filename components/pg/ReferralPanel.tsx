"use client";

import Link from "next/link";
import { useState } from "react";
import Pager, { type PageInfo } from "@/components/Pager";
import { Loading, SectionNav } from "@/components/portal/ui";
import ReferralShare from "@/components/portal/ReferralShare";
import { Empty, StatusBadge, panel } from "@/components/portal/widgets";
import { formatTime } from "@/lib/format-time";
import { Feedback, heading, money, useWorkflow } from "@/components/pg/shared";

type Data = {
  referralCode: string | null;
  referrals: Array<{ id: string; referred_name: string; status: string; created_at: string }>;
  ledger: Array<{ id: string; kind: string; amount_cents: number; note: string; created_at: string }>;
  balanceCents: number;
  totals: { earned: number; redeemed: number; reversed: number };
  conditions: { campaign_name: string; terms: string; qualifying_event: string } | null;
  pagination: PageInfo;
  ledgerPagination: PageInfo;
};

// Where a sign-up stands on the way to credit: how far along (of 3) and what that means.
const stages: Record<string, { step: number; text: string }> = {
  pending: { step: 1, text: "Signed up. Waiting for the qualifying step." },
  qualified: { step: 2, text: "Qualified. Waiting for company review." },
  approved: { step: 3, text: "Approved. Credit was added to your ledger." },
  rejected: { step: 0, text: "Not approved. No credit was added." },
  reversed: { step: 0, text: "Reversed. The credit was taken back." },
};

const events: Record<string, string> = {
  account_verified: "the referred person verifies their account",
  return_acknowledged: "the referred person acknowledges a reviewed return",
  invoice_paid: "an invoice for the referred person is recorded as paid",
};

export default function ReferralPanel() {
  const [page, setPage] = useState(1);
  const [ledgerPage, setLedgerPage] = useState(1);
  const { data, error } = useWorkflow<Data>(`resource=referrals&page=${page}&ledgerPage=${ledgerPage}`);
  if (!data) return <div className="mt-7"><Feedback error={error} message="" />{!error && <Loading>Loading referrals…</Loading>}</div>;
  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message="" />
      <SectionNav label="Referral sections" items={[{ href: "#conditions", label: "Conditions" }, { href: "#signups", label: "Sign-ups" }, { href: "#ledger", label: "Credit ledger" }]} />
      {data.referralCode && <ReferralShare code={data.referralCode} />}
      <section aria-label="Credit summary" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-navy/10 bg-navy/10 lg:grid-cols-4">
        {([["Earned", data.totals.earned], ["Available", data.balanceCents], ["Redeemed", data.totals.redeemed], ["Reversed", data.totals.reversed]] as const).map(([name, cents]) => (
          <div key={name} className="bg-white p-4"><p className="text-sm font-semibold text-slate-600">{name}</p><p className="display mt-1 text-2xl font-semibold" data-testid={name === "Available" ? "credit-balance" : `credit-${name.toLowerCase()}`}>{money(cents)}</p></div>
        ))}
      </section>
      <section aria-label="Your next step" className={panel}>
        <h2 className={heading}>Your next step</h2>
        <p className="mt-2 text-sm text-slate-700">
          {data.balanceCents > 0 ? <>You have {money(data.balanceCents)} of credit ready. <Link href="/payments" className="font-semibold text-brand-800 underline">Apply it to an invoice</Link>.</>
            : !data.conditions ? "No campaign is open, so there is nothing to do right now."
              : data.pagination.total ? "Your sign-ups are listed below with where each one stands." : "Share your link to invite someone."}
        </p>
        <p className="mt-2 text-xs text-slate-600">Referral credit is not cash, a payment method, or a tax credit.</p>
      </section>
      <section id="conditions" aria-label="Eligibility and conditions" className={`${panel} scroll-mt-24`}>
        <h2 className={heading}>Eligibility and conditions</h2>
        {data.conditions ? <>
          <p className="mt-2 text-sm font-bold">{data.conditions.campaign_name}</p>
          <p className="mt-1 whitespace-pre-line break-words text-sm text-slate-700">{data.conditions.terms}</p>
          <p className="mt-2 text-sm text-slate-700">A sign-up can qualify once {events[data.conditions.qualifying_event] ?? "the campaign condition is met"}.</p>
        </> : <p className="mt-2 text-sm text-slate-700">No referral campaign is open at the moment, so new sign-ups are not being attributed.</p>}
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li>You cannot refer yourself, and each person can be attributed only once.</li>
          <li>Credit is added only after the company reviews and approves a qualified referral.</li>
          <li>Approved credit can be reversed, for example if the qualifying record is cancelled.</li>
        </ul>
      </section>
      <section id="signups" className={`${panel} scroll-mt-24`}>
        <h2 className={heading}>Referral status history</h2>
        {!data.referrals.length ? <div className="mt-3"><Empty>No referred sign-ups yet.</Empty></div> : <ul className="mt-3 divide-y divide-navy/5">{data.referrals.map((item) => {
          const stage = stages[item.status];
          return (
            <li key={item.id} className="py-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><span className="font-semibold text-navy">{item.referred_name} · {formatTime(item.created_at)}</span><StatusBadge status={item.status} /></div>
              {stage && <p className="mt-1 text-slate-600">{stage.step ? `Step ${stage.step} of 3 · ` : ""}{stage.text}</p>}
              {stage && stage.step > 0 && <div aria-hidden="true" className="mt-2 grid max-w-xs grid-cols-3 gap-1">{[1, 2, 3].map((step) => <span key={step} className={`h-1.5 rounded ${step <= stage.step ? "bg-brand-600" : "bg-slate-200"}`} />)}</div>}
            </li>
          );
        })}</ul>}
        <Pager info={data.pagination} onPage={setPage} label="Sign-up" />
      </section>
      <section id="ledger" className={`${panel} scroll-mt-24`}>
        <h2 className={heading}>Credit ledger</h2>
        {!data.ledger.length ? <div className="mt-3"><Empty>No credit entries yet.</Empty></div> : <ul className="mt-3 divide-y divide-navy/5">{data.ledger.map((item) => <li key={item.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{item.kind.replaceAll("_", " ")} · {item.note} · {formatTime(item.created_at)}</span><span className="font-mono">{money(item.amount_cents)}</span></li>)}</ul>}
        <Pager info={data.ledgerPagination} onPage={setLedgerPage} label="Ledger" />
      </section>
    </div>
  );
}
