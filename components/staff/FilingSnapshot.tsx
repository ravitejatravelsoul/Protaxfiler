"use client";

import { useEffect, useState } from "react";
import { fieldLabels, RevisionHistory, type InformationHistory } from "@/components/pg/FilingInformation";
import { Feedback, input, secondary } from "@/components/pg/shared";
import { Card, Facts, Loading } from "@/components/portal/ui";
import { Empty } from "@/components/portal/widgets";
import { formatTime } from "@/lib/format-time";

// What the customer confirmed for this filing. The server sends hidden values masked;
// showing one is a separate, recorded request. Nothing is kept in browser storage.

type Information = {
  relation: "preparer" | "reviewer" | "admin";
  revision: number;
  confirmedAt: string | null;
  data: Record<string, string> | null;
  history: InformationHistory;
};
const hidden = ["phone", "address"] as const;

export default function FilingSnapshot({ applicationId, taxYear }: { applicationId: string; taxYear: number }) {
  const [information, setInformation] = useState<Information | null>(null);
  const [shown, setShown] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  // The field waiting for an authenticator code, if the server asked for one.
  const [pending, setPending] = useState("");
  const [code, setCode] = useState("");

  useEffect(() => {
    let active = true;
    fetch(`/api/workflows?resource=filing-information&applicationId=${encodeURIComponent(applicationId)}`, { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Could not load filing information.");
        if (active) setInformation(result.information);
      })
      .catch((problem: Error) => active && setError(problem.message));
    return () => { active = false; };
  }, [applicationId]);

  async function toggle(field: string) {
    setError("");
    if (field in shown) {
      setShown(Object.fromEntries(Object.entries(shown).filter(([key]) => key !== field)));
      return;
    }
    await reveal(field);
  }

  async function verify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const response = await fetch("/api/filing-information/step-up", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const result = await response.json();
    setCode("");
    if (!response.ok) return setError(result.error ?? "That code could not be verified.");
    const field = pending;
    setPending("");
    await reveal(field);
  }

  async function reveal(field: string) {
    const response = await fetch("/api/filing-information/reveal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ applicationId, field, revision: information!.revision }),
    });
    const result = await response.json();
    if (response.status === 428) return setPending(field);
    if (!response.ok) return setError(result.error ?? "That value could not be shown.");
    setShown((current) => ({ ...current, [field]: result.value }));
  }

  const title = `Filing information · tax year ${taxYear}`;
  if (!information) return <Card title={title}>{error ? <Feedback error={error} message="" /> : <Loading>Loading filing information…</Loading>}</Card>;
  const canReveal = information.relation !== "admin";

  return (
    <Card label="Filing information" title={title} description={information.revision
      ? `Revision ${information.revision}, confirmed by the customer ${formatTime(information.confirmedAt!)}. Hidden values are sent only when you ask, and each request is recorded.`
      : "Nothing has been confirmed for this filing."}>
      {!information.data ? <Empty>The customer has not confirmed their information for this filing. Ask them by secure message to confirm it on their questionnaire page.</Empty> : (
        <Facts items={Object.keys(fieldLabels).filter((key) => information.data![key]).map((key) => ({
          label: fieldLabels[key],
          value: canReveal && (hidden as readonly string[]).includes(key) ? (
            <span className="flex flex-wrap items-center gap-2">
              <span>{shown[key] ?? information.data![key]}</span>
              <button type="button" aria-pressed={key in shown} onClick={() => void toggle(key)} className="text-xs font-bold text-brand-800 underline">
                {key in shown ? "Hide" : "Show"} <span className="sr-only">{fieldLabels[key].toLowerCase()}</span>
              </button>
            </span>
          ) : information.data![key],
        }))} />
      )}
      {pending && (
        <form method="post" onSubmit={(event) => void verify(event)} className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <label className="block text-sm font-semibold text-navy">
            Enter your current authenticator code to show hidden values
            <input value={code} onChange={(event) => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code"
              pattern="\d{6}" maxLength={6} required autoFocus className={`${input} mt-1 max-w-40`} />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className={secondary}>Verify and show</button>
            <button type="button" className={secondary} onClick={() => { setPending(""); setCode(""); setError(""); }}>Cancel</button>
          </div>
        </form>
      )}
      <div className="mt-3"><Feedback error={error} message="" /></div>
      <RevisionHistory history={information.history} />
    </Card>
  );
}
