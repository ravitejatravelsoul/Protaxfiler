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
  backups: {
    schedule: { intervalMinutes: number; graceMinutes: number; secondaryConfigured: boolean; configuredAt: string } | null;
    lastSuccessAt: string | null;
    monitorLastRunAt: string | null;
    jobs: Array<{ id: string; startedAt: string; status: string; attempts: number; bytes: number | null; seconds: number | null; secondary: string | null; failure: string | null }>;
  };
  alerts: Array<{ id: string; title: string; detail: string; opened_at: string; occurrences: number; resolved_at: string | null }>;
  email: {
    enabled: boolean;
    counts: Record<string, number>;
    recent: Array<{ id: string; recipient: string; title: string; status: string; attempts: number; lastError: string | null; createdAt: string }>;
    services: Array<{ service: string; beatAt: string; startedAt: string }>;
  };
};

/** A monitor that has not reported recently may be stopped, so its silence is not good news. */
const monitorStaleMinutes = 5;

const names: Record<string, string> = { backup_verification: "Last backup verification", restore_test: "Last restore test", document_reconciliation: "Last document reconciliation" };

function State({ ok, good, bad }: { ok: boolean; good: string; bad: string }) {
  return <span className={`inline-block rounded-md px-2 py-0.5 text-xs font-bold ${ok ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>{ok ? good : bad}</span>;
}

export default function OperationsHealth() {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(0);

  const load = useCallback(async () => {
    const response = await fetch("/api/operations", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not check the services.");
    setView(result);
    setNow(Date.now());
    setError("");
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load).catch((problem: Error) => setError(problem.message));
  }, [load]);

  if (!view) return <div className="mt-7">{error ? <Feedback error={error} message="" /> : <Loading>Checking services…</Loading>}</div>;
  const { health, checks, backups, alerts, email } = view;
  const minutesSince = (time: string | null) => time ? (now - Date.parse(time)) / 60_000 : Infinity;
  const schedule = backups.schedule;
  const overdue = schedule !== null && minutesSince(backups.lastSuccessAt ?? schedule.configuredAt) > schedule.intervalMinutes + schedule.graceMinutes;
  const active = alerts.filter((item) => !item.resolved_at);
  const resolved = alerts.filter((item) => item.resolved_at);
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
      <Card title="Alerts" description={email.enabled ? "Raised by the monitor and sent to administrators as notifications and captured email." : "Raised by the local monitor and sent to administrators as notifications. Nothing is emailed."}>
        {minutesSince(backups.monitorLastRunAt) > monitorStaleMinutes && (
          <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            {backups.monitorLastRunAt ? `The monitor last ran ${formatTime(backups.monitorLastRunAt)}.` : "The monitor has never run."} Alerts here may be out of date.
          </p>
        )}
        {!active.length ? <Empty>No open alert.</Empty> : (
          <ul aria-label="Open alerts" className="divide-y divide-navy/5">{active.map((alert) => (
            <li key={alert.id} className="py-2 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><span className="font-semibold text-navy">{alert.title}</span><State ok={false} good="" bad="Open" /></div>
              <p className="mt-1 break-words text-slate-600">Since {formatTime(alert.opened_at)} · seen {alert.occurrences} {alert.occurrences === 1 ? "time" : "times"}{alert.detail ? ` · ${alert.detail}` : ""}</p>
            </li>
          ))}</ul>
        )}
        {resolved.length > 0 && (
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-semibold text-brand-800">Resolved alerts ({resolved.length})</summary>
            <ul aria-label="Resolved alerts" className="mt-2 divide-y divide-navy/5">{resolved.map((alert) => (
              <li key={alert.id} className="py-2 text-sm text-slate-700"><span className="font-semibold text-navy">{alert.title}</span> · {formatTime(alert.opened_at)} to {formatTime(alert.resolved_at!)}</li>
            ))}</ul>
          </details>
        )}
      </Card>
      <Card title="Scheduled backups" description="Run by the local scheduler. A second local copy is not off-site storage.">
        {!schedule ? <Empty>No schedule has run on this installation.</Empty> : (
          <>
            <Facts items={[
              { label: "Interval", value: `Every ${schedule.intervalMinutes} minutes (not an approved service level)` },
              { label: "Last successful backup", value: backups.lastSuccessAt
                ? <><State ok={!overdue} good="On time" bad="Overdue" /> {formatTime(backups.lastSuccessAt)}</>
                : <State ok={false} good="" bad={overdue ? "Overdue: none yet" : "None yet"} /> },
              { label: "Second copy", value: <State ok={schedule.secondaryConfigured} good="Configured" bad="Not configured" /> },
            ]} />
            <ul aria-label="Backup history" className="mt-3 divide-y divide-navy/5">{backups.jobs.map((job) => (
              <li key={job.id} className="py-2 text-sm">
                <div className="flex flex-wrap justify-between gap-2"><span className="font-semibold text-navy">{formatTime(job.startedAt)}</span><State ok={job.status === "succeeded"} good="Succeeded" bad={job.status.charAt(0).toUpperCase() + job.status.slice(1)} /></div>
                <p className="mt-1 break-words text-slate-600">{job.attempts} {job.attempts === 1 ? "attempt" : "attempts"}{job.seconds !== null ? ` · ${job.seconds} s` : ""}{job.secondary === "verified" ? " · second copy verified" : ""}{job.failure ? ` · ${job.failure}` : ""}</p>
              </li>
            ))}</ul>
          </>
        )}
      </Card>
      <Card title="Email delivery" description="Messages are delivered to a capture service only. No external email is sent.">
        {!email.enabled ? <Empty>Email delivery is not turned on for this installation.</Empty> : (
          <>
            <Facts items={[
              ...["sent", "pending", "failed", "expired"].map((status) => ({ label: status.charAt(0).toUpperCase() + status.slice(1), value: String(email.counts[status] ?? 0) })),
              ...email.services.map((item) => ({
                label: `${item.service.charAt(0).toUpperCase() + item.service.slice(1)} heartbeat`,
                value: <><State ok={minutesSince(item.beatAt) <= 3} good="Running" bad="Silent" /> {formatTime(item.beatAt)}</>,
              })),
            ]} />
            <ul aria-label="Delivery history" className="mt-3 divide-y divide-navy/5">{email.recent.map((message) => (
              <li key={message.id} className="py-2 text-sm">
                <div className="flex flex-wrap justify-between gap-2"><span className="font-semibold text-navy">{message.title}</span><State ok={message.status === "sent"} good="Sent" bad={message.status.charAt(0).toUpperCase() + message.status.slice(1)} /></div>
                <p className="mt-1 break-words text-slate-600">{message.recipient} · {formatTime(message.createdAt)} · {message.attempts} {message.attempts === 1 ? "attempt" : "attempts"}{message.lastError ? ` · last error ${message.lastError}` : ""}</p>
              </li>
            ))}</ul>
          </>
        )}
      </Card>
      <Card title="Recorded checks" description="Written by the local maintenance commands. Counts only; no names, files or contents.">
        {!checks.length ? <Empty>No check has been recorded yet.</Empty> : (
          <ul className="divide-y divide-navy/5">{checks.map((check) => (
            <li key={check.kind} aria-label={names[check.kind] ?? check.kind} className="py-2 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><span className="font-semibold text-navy">{names[check.kind] ?? check.kind}</span><State ok={check.status === "passed"} good="Passed" bad="Failed" /></div>
              <p className="mt-1 break-words text-slate-600">{formatTime(check.checked_at)} · {Object.entries(check.summary).map(([name, value]) => `${name.replace(/MiB$/, "").replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)}${name.endsWith("MiB") ? " (MiB)" : ""} ${value}`).join(" · ") || "no figures"}</p>
            </li>
          ))}</ul>
        )}
      </Card>
    </div>
  );
}
