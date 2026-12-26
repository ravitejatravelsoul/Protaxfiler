"use client";

import { formatTime } from "@/lib/format-time";
import { card, danger, Feedback, heading, input, label, primary, secondary, useWorkflow } from "@/components/pg/shared";

type Request = { id: string; customer_name: string; method: string; evidence_reference: string; status: string; requested_at: string; requested_by: string; requested_by_name: string; decided_by_name: string | null };
type Data = { policy: { version: string; methods: string[]; approved_by: string } | null; requests: Request[]; actorId: string; canApprove: boolean };

export default function MfaRecoveryPanel() {
  const { data, error, message, busy, post } = useWorkflow<Data>("resource=mfa-recovery");

  async function open(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (await post("mfa-recovery.request", Object.fromEntries(new FormData(form).entries()))) form.reset();
  }

  if (!data) return <div className="mt-7"><Feedback error={error} message="" />{!error && <p className="text-sm text-slate-600">Loading…</p>}</div>;
  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message={message} />
      {data.policy === null ? (
        <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">Recovery is unavailable. The business owner has not approved identity-verification requirements, so no request can be opened. A password reset does not remove MFA.</p>
      ) : (
        <form onSubmit={(event) => void open(event)} className={card}>
          <h2 className={heading}>Open a recovery request</h2>
          <p className="mt-1 text-sm text-slate-600">Policy {data.policy.version}, approved by {data.policy.approved_by}. Verify the person first and record only a reference, never identity document contents.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label className={label}>Customer email<input name="email" type="email" required className={input} /></label>
            <label className={label}>Verification method<select name="method" required className={input}>{data.policy.methods.map((item) => <option key={item}>{item}</option>)}</select></label>
            <label className={label}>Evidence reference<input name="evidence" required minLength={4} maxLength={120} className={input} /></label>
          </div>
          <button disabled={busy} className={`${primary} mt-3`}>Record request</button>
        </form>
      )}
      <section className={card}>
        <h2 className={heading}>Recovery requests</h2>
        {!data.requests.length && <p className="mt-3 text-sm text-slate-600">No recovery requests.</p>}
        <ul className="mt-3 space-y-3">{data.requests.map((item) => <li key={item.id} className="rounded-lg border border-slate-100 p-3 text-sm">
          <p><strong>{item.customer_name}</strong> · {item.method} · {item.evidence_reference} · <span className="font-semibold text-brand-800">{item.status}</span></p>
          <p className="mt-1 text-xs text-slate-500">Requested by {item.requested_by_name} · {formatTime(item.requested_at)}{item.decided_by_name ? ` · Decided by ${item.decided_by_name}` : ""}</p>
          {item.status === "pending" && <div className="mt-2 flex flex-wrap gap-2">
            {data.canApprove && item.requested_by !== data.actorId
              ? <button type="button" disabled={busy} onClick={() => { if (window.confirm("Approve recovery? The old authenticator, password and sessions are removed.")) void post("mfa-recovery.decide", { id: item.id, approve: true }); }} className={secondary}>Approve and remove old credentials</button>
              : <span className="text-xs text-slate-500">A different super-administrator must approve.</span>}
            <button type="button" disabled={busy} onClick={() => void post("mfa-recovery.decide", { id: item.id, approve: false })} className={danger}>Reject</button>
          </div>}
        </li>)}</ul>
      </section>
    </div>
  );
}
