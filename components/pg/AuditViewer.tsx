"use client";

import { useState } from "react";
import Pager, { type PageInfo } from "@/components/Pager";
import { formatTime } from "@/lib/format-time";
import { card, Feedback, heading, input, label, secondary, useWorkflow } from "@/components/pg/shared";

type Data = { events: Array<{ id: string; actor_name: string; action: string; target_id: string | null; created_at: string }>; pagination: PageInfo };

export default function AuditViewer() {
  const [query, setQuery] = useState("resource=audit");
  const [page, setPage] = useState(1);
  const { data, error } = useWorkflow<Data>(`${query}&page=${page}`);
  function search(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries()) as Record<string, string>;
    setQuery(new URLSearchParams({ resource: "audit", ...values }).toString());
    setPage(1);
  }
  return (
    <section className={`${card} mt-7`}>
      <h2 className={heading}>Audit history</h2>
      <p className="mt-1 text-sm text-slate-600">Event metadata only; reasons, notes and record contents are never shown. Newest first.</p>
      <form onSubmit={search} className="mt-3 grid gap-3 sm:grid-cols-5 sm:items-end">
        <label className={label}>Event starts with<input name="action" maxLength={80} placeholder="invoice." className={input} /></label>
        <label className={label}>Actor name<input name="actor" maxLength={80} className={input} /></label>
        <label className={label}>From<input name="from" type="date" className={input} /></label>
        <label className={label}>To<input name="to" type="date" className={input} /></label>
        <button className={secondary}>Apply filters</button>
      </form>
      <Feedback error={error} message="" />
      {data && !data.events.length ? <p className="mt-4 text-sm text-slate-600">No events match.</p> : (
        <div className="mt-4 overflow-x-auto"><table className="stack-table w-full sm:min-w-[600px] text-left text-sm"><thead><tr className="border-b text-xs uppercase text-slate-500"><th className="py-2 pr-3">Time</th><th className="py-2 pr-3">Actor</th><th className="py-2 pr-3">Event</th><th className="py-2">Record ID</th></tr></thead>
          <tbody>{data?.events.map((event) => <tr key={event.id} className="border-b border-slate-100"><td data-label="Time" className="py-2 pr-3">{formatTime(event.created_at)}</td><td data-label="Actor" className="py-2 pr-3">{event.actor_name}</td><td data-label="Event" className="py-2 pr-3">{event.action}</td><td data-label="Record ID" className="py-2 font-mono text-xs">{event.target_id ?? "—"}</td></tr>)}</tbody></table></div>
      )}
      <Pager info={data?.pagination} onPage={setPage} label="Audit" />
    </section>
  );
}
