"use client";

import ReferralShare from "@/components/portal/ReferralShare";
import { Card, Facts, Loading } from "@/components/portal/ui";
import { Empty, StatusBadge } from "@/components/portal/widgets";
import { Feedback, money, secondary, useWorkflow } from "@/components/pg/shared";
import { formatTime } from "@/lib/format-time";

type Data = {
  referralCode: string | null;
  referrals: Array<{ id: string; status: string; created_at: string; referred_name: string | null }>;
  ledger: Array<{ id: string; entry_type: string; amount: number; note: string; created_at: string; redeemed: number }>;
  balance: number;
};

const shortName = (name: string | null) => {
  const [first = "Referred sign-up", ...rest] = (name ?? "").trim().split(/\s+/).filter(Boolean);
  return rest.length ? `${first} ${rest[rest.length - 1][0]}.` : first;
};
const signed = (entry: Data["ledger"][number]) => money(Math.round(Number(entry.amount) * 100) * (entry.entry_type === "redemption" || entry.entry_type === "reversal" ? -1 : 1));

/** The SQLite demo's referral screen. PostgreSQL mode has its own, with campaign conditions. */
export default function LocalReferrals() {
  const { data, error, message, busy, post } = useWorkflow<Data>("resource=referrals");
  if (!data) return <div className="mt-7">{error ? <Feedback error={error} message="" /> : <Loading>Loading referrals…</Loading>}</div>;
  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message={message} />
      {data.referralCode && <ReferralShare code={data.referralCode} />}
      <Card title="Credit summary" description="Referral credit is a local ledger value. It is not cash, a payment method, or a tax credit.">
        <Facts items={[{ label: "Available credit", value: money(Math.round(Number(data.balance) * 100)) }, { label: "Referred sign-ups", value: String(data.referrals.length) }]} />
      </Card>
      <Card title="Referral status history">
        {!data.referrals.length ? <Empty>No referred sign-ups yet.</Empty> : <ul className="divide-y divide-navy/5">{data.referrals.map((item) => <li key={item.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{shortName(item.referred_name)} · {formatTime(item.created_at)}</span><StatusBadge status={item.status} /></li>)}</ul>}
      </Card>
      <Card title="Credit ledger">
        {!data.ledger.length ? <Empty>No credit entries yet.</Empty> : <ul className="divide-y divide-navy/5">{data.ledger.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="min-w-0">{item.entry_type} · {item.note} · {formatTime(item.created_at)}</span>
            <span className="flex items-center gap-3"><span className="font-mono">{signed(item)}</span>
              {item.entry_type === "credit" && !item.redeemed && <button type="button" disabled={busy} onClick={() => { if (window.confirm("Redeem this credit in the local ledger?")) void post("referral.redeem", { creditId: item.id }); }} className={secondary}>Redeem local credit</button>}</span>
          </li>
        ))}</ul>}
      </Card>
    </div>
  );
}
