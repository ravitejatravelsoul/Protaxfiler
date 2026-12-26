"use client";

import { useEffect, useState } from "react";

type AuditEvent = { id: number; actor_name: string; action: string; target_id: string | null; created_at: string };

/** The SQLite demo's audit viewer. PostgreSQL mode uses the paged viewer. */
export default function AdminOperationsPanel() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/workflows?resource=audit", { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load administration data.");
      setEvents(result.events ?? []);
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load administration data."));
  }, []);

  if (error) return <p role="alert" className="mt-7 rounded-lg bg-red-50 p-4 text-sm text-red-800">{error}</p>;
  return (
    <section className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <div><h2 className="font-bold text-navy">Append-only security and business events</h2><p className="mt-1 text-sm text-slate-600">Metadata only; sensitive event details are not displayed here.</p></div>
      {!events.length ? <p className="mt-5 text-sm text-slate-600">No recorded events yet.</p> : <div className="mt-4 overflow-x-auto"><table className="stack-table w-full sm:min-w-[600px] text-left text-sm"><thead><tr className="border-b text-xs uppercase tracking-wide text-slate-500"><th className="py-3 pr-4">Time</th><th className="py-3 pr-4">Actor</th><th className="py-3 pr-4">Event</th><th className="py-3">Record ID</th></tr></thead><tbody>{events.map((event) => <tr key={event.id} className="border-b border-slate-100"><td data-label="Time" className="py-3 pr-4">{new Date(`${event.created_at.replace(" ", "T")}Z`).toLocaleString()}</td><td data-label="Actor" className="py-3 pr-4">{event.actor_name}</td><td data-label="Event" className="py-3 pr-4">{event.action}</td><td data-label="Record ID" className="py-3 font-mono text-xs">{event.target_id ?? "—"}</td></tr>)}</tbody></table></div>}
    </section>
  );

}
