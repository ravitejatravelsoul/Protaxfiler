"use client";

import { useCallback, useEffect, useState } from "react";
import { area, Feedback, input, label, primary } from "@/components/pg/shared";
import { Card, Field, Loading } from "@/components/portal/ui";
import { formatTime } from "@/lib/format-time";

// The customer's own check of what staff will see for one tax year.

const fields = [
  ["firstName", "First name", 80, "given-name"],
  ["lastName", "Last name", 80, "family-name"],
  ["email", "Email", 254, "email"],
  ["phone", "Phone", 40, "tel"],
  ["occupation", "Occupation", 120, "organization-title"],
  ["address", "Street address", 180, "street-address"],
  ["city", "City", 100, "address-level2"],
  ["state", "State", 80, "address-level1"],
  ["postalCode", "Postal code", 20, "postal-code"],
] as const;

export const fieldLabels: Record<string, string> = Object.fromEntries(fields.map(([key, name]) => [key, name]));

export type InformationHistory = Array<{ revision: number; confirmedAt: string; changedFields: string[]; reason: string }>;
type Information = {
  revision: number;
  confirmedAt: string | null;
  history: InformationHistory;
  prefill: Record<string, string>;
  prefillSource: "confirmed" | "recorded" | "profile";
};

const sources = {
  confirmed: "These are the details you last confirmed for this filing.",
  recorded: "These were recorded when this filing was created. Check them; they are not shared until you confirm.",
  profile: "These come from your current profile. Check they are right for this tax year; they are not shared until you confirm.",
};
const inReview = ["Ready for Quality Review", "In Quality Review", "Ready for Customer Review"];
const locked = ["Customer Acknowledged Review", "Completed", "Cancelled", "On Hold"];

export function RevisionHistory({ history }: { history: InformationHistory }) {
  if (!history.length) return null;
  return (
    <details className="mt-4">
      <summary className="cursor-pointer text-sm font-semibold text-brand-800">Revision history ({history.length})</summary>
      <ul className="mt-2 divide-y divide-navy/5">
        {history.map((item) => (
          <li key={item.revision} className="py-2 text-sm text-slate-700">
            <span className="font-semibold text-navy">Revision {item.revision}</span> · {formatTime(item.confirmedAt)}
            <span className="block">Changed: {item.changedFields.map((key) => fieldLabels[key] ?? key).join(", ")}</span>
            {item.reason && <span className="block break-words">Reason: {item.reason}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

export default function FilingInformation({ filingId, taxYear, status, onStatusChange }: {
  filingId: string; taxYear: number; status: string; onStatusChange: () => void;
}) {
  const [information, setInformation] = useState<Information | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const response = await fetch(`/api/workflows?resource=filing-information&applicationId=${encodeURIComponent(filingId)}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load your filing information.");
    setInformation(result.information);
    setValues(result.information.prefill);
  }, [filingId]);

  useEffect(() => {
    void Promise.resolve().then(load).catch((problem: Error) => setError(problem.message));
  }, [load]);

  const title = `Your filing information for ${taxYear}`;
  if (!information) return <Card title={title}>{error ? <Feedback error={error} message="" /> : <Loading>Loading your filing information…</Loading>}</Card>;
  const closed = locked.includes(status);
  const needsReason = information.revision > 0 && inReview.includes(status);

  async function confirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    if (needsReason && !window.confirm("Your return is being reviewed. A change sends it back for correction. Continue?")) return;
    setBusy(true);
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "filing.confirm-information", data: { filingId, information: values, reason, expectedRevision: information!.revision } }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not confirm your information.");
      await load();
      setChecked(false);
      setReason("");
      setMessage(result.message);
      if (needsReason) onStatusChange();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not confirm your information.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card id="filing-information" label="Filing information" title={title}
      description="Your assigned tax professional sees only what you confirm here, for this filing. Later profile changes do not alter it."
      actions={<span className={`rounded-md px-2 py-0.5 text-xs font-bold ${information.revision ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>
        {information.revision ? `Confirmed · revision ${information.revision}` : "Needs your confirmation"}</span>}>
      <p className="text-sm text-slate-700">{sources[information.prefillSource]}{information.confirmedAt && ` Last confirmed ${formatTime(information.confirmedAt)}.`}</p>
      <form method="post" onSubmit={(event) => void confirm(event)}>
        <fieldset disabled={closed || busy} className="min-w-0">
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {fields.map(([key, name, maximum, autoComplete]) => (
              <Field key={key} label={name} className={key === "address" ? "sm:col-span-2" : ""}>
                <input value={values[key] ?? ""} maxLength={maximum} autoComplete={autoComplete} required={key === "firstName" || key === "lastName"}
                  readOnly={key === "email"} onChange={(event) => { setValues({ ...values, [key]: event.target.value }); setMessage(""); }}
                  className={`${input} ${key === "email" ? "bg-slate-100" : ""}`} />
              </Field>
            ))}
          </div>
          {needsReason && <Field label="What changed, and why" className="mt-3"><textarea required value={reason} maxLength={1000} rows={2} onChange={(event) => setReason(event.target.value)} className={area} /></Field>}
          {!closed && <>
            <label className={`${label} mt-3 flex items-start gap-2 font-normal`}>
              <input type="checkbox" required checked={checked} onChange={(event) => setChecked(event.target.checked)} className="mt-1" />
              I reviewed these details and they are correct for tax year {taxYear}.
            </label>
            <button className={`${primary} mt-3`}>Confirm filing information</button>
          </>}
        </fieldset>
      </form>
      {closed && <p className="mt-3 rounded-lg bg-slate-100 p-3 text-sm text-slate-700">This filing is {status.toLowerCase()}, so its information is kept as it was. Send a secure message if something is wrong.</p>}
      <div className="mt-3 space-y-3"><Feedback error={error} message={message} /></div>
      <RevisionHistory history={information.history} />
    </Card>
  );
}
