"use client";

import { useCallback, useEffect, useState } from "react";
import { Feedback, secondary } from "@/components/pg/shared";
import { Card, Facts, Loading } from "@/components/portal/ui";
import { Empty } from "@/components/portal/widgets";
import { formatTime } from "@/lib/format-time";

type Check = { kind: string; status: string; subject: string; summary: Record<string, number | string>; checked_at: string };
type View = {
  health: {
    database: { connected: boolean };
    migrations: { applied: number | null; expected: number; current: boolean };
    storage: { available: boolean; kind: string };
    scanner: { reachable: boolean; engine: string | null; signatureDate: string | null; signatureAgeHours: number | null; signaturesFresh: boolean };
    backup: { verifiedWithinDay: boolean };
    documents: { reconciliationClean: boolean };
  };
  checks: Check[];
};

const names: Record<string, string> = { backup_verification: "Last backup verification", restore_test: "Last restore test", document_reconciliation: "Last document reconciliation" };

function State({ ok, good, bad }: { ok: boolean; good: string; bad: string }) {
  return <span className={`inline-block rounded-md px-2 py-0.5 text-xs font-bold ${ok ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>{ok ? good : bad}</span>;
}

export default function OperationsHealth() {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/operations", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not check the services.");
    setView(result);
    setError("");
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load).catch((problem: Error) => setError(problem.message));
  }, [load]);

  if (!view) return <div className="mt-7">{error ? <Feedback error={error} message="" /> : <Loading>Checking services…</Loading>}</div>;
  const { health, checks } = view;
  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message="" />
      <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Production readiness is blocked. These checks describe this local installation only.</p>
      <Card title="Services" actions={<button type="button" className={secondary} onClick={() => void load().catch((problem: Error) => { setView(null); setError(problem.message); })}>Check again</button>}>
        <Facts items={[
          { label: "PostgreSQL", value: <State ok={health.database.connected} good="Connected" bad="Unavailable" /> },
          { label: "Migrations", value: <><State ok={health.migrations.current} good="Current" bad="Out of date" /> {health.migrations.applied ?? "?"} of {health.migrations.expected}</> },
          { label: "Private document storage", value: <><State ok={health.storage.available} good="Available" bad="Unavailable" /> {health.storage.kind === "s3" ? "Object storage" : "Local files"}</> },
          { label: "Malware scanner", value: <State ok={health.scanner.reachable} good="Reachable" bad="Unreachable" /> },
          { label: "Scanner signatures", value: <><State ok={health.scanner.signaturesFresh} good="Fresh" bad="Stale or unknown" /> {health.scanner.signatureDate ? formatTime(health.scanner.signatureDate) : "No date"}</> },
          { label: "Backup", value: <State ok={health.backup.verifiedWithinDay} good="Verified in the last day" bad="Not verified in the last day" /> },
          { label: "Documents", value: <State ok={health.documents.reconciliationClean} good="Reconciled" bad="Needs reconciliation" /> },
        ]} />
      </Card>
      <Card title="Recorded checks" description="Written by the local maintenance commands. Counts only; no names, files or contents.">
        {!checks.length ? <Empty>No check has been recorded yet.</Empty> : (
          <ul className="divide-y divide-navy/5">{checks.map((check) => (
            <li key={check.kind} aria-label={names[check.kind] ?? check.kind} className="py-2 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><span className="font-semibold text-navy">{names[check.kind] ?? check.kind}</span><State ok={check.status === "passed"} good="Passed" bad="Failed" /></div>
              <p className="mt-1 break-words text-slate-600">{formatTime(check.checked_at)} · {Object.entries(check.summary).map(([name, value]) => `${name} ${value}`).join(" · ") || "no figures"}</p>
            </li>
          ))}</ul>
        )}
      </Card>
    </div>
  );
}
