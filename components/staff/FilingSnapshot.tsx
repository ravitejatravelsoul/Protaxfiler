"use client";

import { useEffect, useState } from "react";
import { fieldLabels, RevisionHistory, type InformationHistory } from "@/components/pg/FilingInformation";
import { Feedback } from "@/components/pg/shared";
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
    const response = await fetch("/api/filing-information/reveal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ applicationId, field, revision: information!.revision }),
    });
    const result = await response.json();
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
      <div className="mt-3"><Feedback error={error} message="" /></div>
      <RevisionHistory history={information.history} />
    </Card>
  );
}
