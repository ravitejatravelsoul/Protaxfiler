"use client";

import { useState } from "react";
import Pager, { SearchBox, type PageInfo } from "@/components/Pager";
import { card, danger, Feedback, heading, input, area, label, money, primary, secondary, useWorkflow } from "@/components/pg/shared";

type Campaign = { id: string; name: string; terms: string; reward_type: string; reward_value: number; qualifying_event: string; max_rewards: number | null; enabled: boolean; starts_on: string | null; ends_on: string | null };
type Referral = { id: string; status: string; referrer_name: string; referred_name: string; campaign_name: string; qualifying_event: string };
type Data = { campaigns: Campaign[]; referrals: Referral[]; rewardsAllowed: boolean; pagination: PageInfo };

const events: Record<string, string> = {
  account_verified: "Referred account verified its email",
  return_acknowledged: "Referred customer acknowledged a reviewed return",
  invoice_paid: "Referred customer's invoice fully paid (test record)",
  application_completed: "Imported legacy milestone (history only; cannot be enabled)",
};

export default function ReferralAdminPanel() {
  const [reason, setReason] = useState("");
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const { data, error, message, busy, post } = useWorkflow<Data>(`resource=referral-admin&page=${page}&status=${filter}&q=${encodeURIComponent(search)}`);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    if (await post("referral.campaign.create", { ...values, enabled: values.enabled === "true" })) form.reset();
  }

  if (!data) return <div className="mt-7"><Feedback error={error} message="" />{!error && <p className="text-sm text-slate-600">Loading campaigns…</p>}</div>;
  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message={message} />
      {!data.rewardsAllowed && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Referral rewards are disabled in this environment.</p>}
      <form onSubmit={(event) => void create(event)} className={card}>
        <h2 className={heading}>Create a campaign</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className={label}>Campaign name<input name="name" required maxLength={100} className={input} /></label>
          <label className={label}>Reward type<select name="rewardType" className={input}><option value="fixed">Fixed amount (USD)</option><option value="percentage">Percentage of test payments</option></select></label>
          <label className={label}>Reward value<input name="rewardValue" required inputMode="decimal" className={input} /></label>
          <label className={label}>Qualifying milestone<select name="qualifyingEvent" className={input}>{Object.entries(events).filter(([value]) => value !== "application_completed").map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
          <label className={label}>Maximum rewards (optional)<input name="maxRewards" type="number" min={1} className={input} /></label>
          <label className={label}>Campaign starts<input name="startsOn" type="date" className={input} /></label>
          <label className={label}>Campaign ends<input name="endsOn" type="date" className={input} /></label>
          <label className="flex items-center gap-2 text-sm font-semibold text-slate-700"><input type="checkbox" name="enabled" value="true" />Enable this local campaign</label>
          <label className={`${label} sm:col-span-2`}>Terms<textarea name="terms" required maxLength={2000} rows={2} className={area} /></label>
        </div>
        <button disabled={busy} className={`${primary} mt-3`}>Create campaign</button>
      </form>
      <section className={card}>
        <h2 className={heading}>Campaigns</h2>
        {!data.campaigns.length && <p className="mt-3 text-sm text-slate-600">No campaigns yet.</p>}
        <ul className="mt-3 divide-y divide-slate-100">{data.campaigns.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
          <span><strong>{item.name}</strong> · {item.reward_type === "fixed" ? money(item.reward_value) : `${item.reward_value / 100}%`} · {events[item.qualifying_event]} · {item.max_rewards ? `limit ${item.max_rewards}` : "no limit"} · {item.starts_on ?? "no start"}–{item.ends_on ?? "no end"} · {item.enabled ? "Enabled" : "Disabled"}</span>
          <button type="button" disabled={busy || item.qualifying_event === "application_completed"} onClick={() => void post("referral.campaign.update", { id: item.id, enabled: !item.enabled })} className={secondary}>{item.enabled ? "Disable" : "Enable"}</button>
        </li>)}</ul>
      </section>
      <section className={card}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className={heading}>Referrals awaiting and completed review</h2>
          <label className={label}>Status filter<select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }} className={input}><option value="">All</option>{["pending", "qualified", "approved", "rejected", "reversed"].map((item) => <option key={item}>{item}</option>)}</select></label>
        </div>
        <div className="mt-3"><SearchBox label="Search referrals" onSearch={(value) => { setSearch(value); setPage(1); }} /></div>
        <label className={`${label} mt-3`}>Reversal reason<input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} className={input} /></label>
        <ul className="mt-3 space-y-3">{data.referrals.map((item) => <li key={item.id} className="rounded-lg border border-slate-100 p-3 text-sm" aria-label={`Referral of ${item.referred_name}`}>
          <p><strong>{item.referrer_name}</strong> referred <strong>{item.referred_name}</strong> · {item.campaign_name} · <span className="font-semibold text-brand-800">{item.status}</span></p>
          <p className="mt-1 text-xs text-slate-500">Milestone: {events[item.qualifying_event]}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {item.status === "pending" && <button type="button" disabled={busy} onClick={() => void post("referral.update", { id: item.id, status: "qualified" })} className={secondary}>Qualify</button>}
            {(item.status === "pending" || item.status === "qualified") && <button type="button" disabled={busy} onClick={() => void post("referral.update", { id: item.id, status: "rejected" })} className={danger}>Reject</button>}
            {item.status === "qualified" && <button type="button" disabled={busy} onClick={() => void post("referral.approve", { id: item.id })} className={secondary}>Approve local credit</button>}
            {item.status === "approved" && <button type="button" disabled={busy} onClick={() => { if (window.confirm("Reverse this reward? The credit is removed from the referrer.")) void post("referral.reverse", { id: item.id, reason }); }} className={danger}>Reverse reward</button>}
          </div>
        </li>)}</ul>
        <Pager info={data.pagination} onPage={setPage} label="Referral review" />
      </section>
    </div>
  );
}
