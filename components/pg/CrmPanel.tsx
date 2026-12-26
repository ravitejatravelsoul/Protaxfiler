"use client";

import { useState } from "react";
import Pager, { SearchBox, type PageInfo } from "@/components/Pager";
import { formatTime } from "@/lib/format-time";
import { area, card, danger, Feedback, heading, input, label, secondary, useWorkflow } from "@/components/pg/shared";

type Lead = { id: string; name: string; email: string; phone: string; service: string; note: string; status: string; created_at: string; assigned_staff_name: string | null; assigned_staff_email: string | null };
type Appointment = { id: string; lead_id: string; status: string; timezone: string; local_time: string; minutes: number };
type Event = { id: string; lead_id: string; event_type: string; note: string; created_at: string; actor_name: string | null };
type Data = { leads: Lead[]; appointments: Appointment[]; events: Event[]; pagination: PageInfo };

const statuses = ["New", "Contacted", "Qualified", "Closed"];

export default function CrmPanel() {
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const { data, error, message, busy, post } = useWorkflow<Data>(`resource=leads&page=${page}&status=${encodeURIComponent(filter)}&q=${encodeURIComponent(search)}`);

  function values(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    return Object.fromEntries(new FormData(event.currentTarget).entries()) as Record<string, string>;
  }

  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message={message} />
      <section className={`${card} space-y-3`}>
        <label className={label}>Lead status filter<select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }} className={input}>
          <option value="">All leads</option>{[...statuses, "Converted"].map((item) => <option key={item}>{item}</option>)}
        </select></label>
        <SearchBox label="Search leads" onSearch={(value) => { setSearch(value); setPage(1); }} />
      </section>
      {data && !data.leads.length && <p className={`${card} text-sm text-slate-600`}>No leads match.</p>}
      {data?.leads.map((lead) => {
        const current = data.appointments.find((item) => item.lead_id === lead.id && item.status === "scheduled");
        const closed = lead.status === "Closed" || lead.status === "Converted";
        return (
          <section key={lead.id} className={card} aria-label={`Lead ${lead.email}`}>
            <div className="flex flex-wrap justify-between gap-2"><h2 className={heading}>{lead.name} · {lead.email}</h2><span className="text-xs font-bold text-brand-800">{lead.status}</span></div>
            <p className="mt-1 text-xs text-slate-500">{lead.service}{lead.phone ? ` · ${lead.phone}` : ""} · {formatTime(lead.created_at)} · Assigned: {lead.assigned_staff_name ?? "Unassigned"}</p>
            <p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{lead.note}</p>
            <p className="mt-2 text-sm font-semibold text-slate-700" data-testid="appointment">Appointment: {current ? `${current.local_time} ${current.timezone} (${current.minutes} min)` : "Not scheduled"}</p>
            {lead.status !== "Converted" && (
              <form onSubmit={(event) => void post("lead.update", { id: lead.id, ...values(event) })} className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className={label}>Status<select name="status" defaultValue={lead.status} key={lead.status} className={input}>{statuses.map((item) => <option key={item}>{item}</option>)}</select></label>
                <label className={label}>Assign staff email<input name="staffEmail" type="email" placeholder={lead.assigned_staff_email ?? ""} className={input} /></label>
                <label className={`${label} sm:col-span-2`}>Internal note<textarea name="internalNote" maxLength={2000} rows={2} className={area} /></label>
                <button disabled={busy} className={`${secondary} sm:col-span-2`}>Save lead</button>
              </form>
            )}
            {!closed && lead.assigned_staff_name && (
              <form onSubmit={(event) => void post("appointment.schedule", { leadId: lead.id, ...values(event) })} className="mt-3 grid gap-3 sm:grid-cols-4 sm:items-end">
                <label className={label}>Date and time<input name="appointmentAt" type="datetime-local" required className={input} /></label>
                <label className={label}>Time zone<input name="timezone" required defaultValue={current?.timezone ?? "America/New_York"} className={input} /></label>
                <label className={label}>Minutes<input name="minutes" type="number" min={15} max={180} defaultValue={30} className={input} /></label>
                <button disabled={busy} className={secondary}>{current ? "Reschedule" : "Schedule appointment"}</button>
              </form>
            )}
            <div className="mt-3 flex flex-wrap items-end gap-3">
              {current && (
                <form onSubmit={(event) => { if (window.confirm("Cancel this appointment?")) void post("appointment.cancel", { appointmentId: current.id, ...values(event) }); else event.preventDefault(); }} className="flex flex-wrap items-end gap-2">
                  <label className={label}>Cancellation reason<input name="reason" required maxLength={500} className={input} /></label>
                  <button disabled={busy} className={danger}>Cancel appointment</button>
                </form>
              )}
              {!closed && <button type="button" disabled={busy} onClick={() => void post("lead.convert", { id: lead.id })} className={secondary}>Convert to customer</button>}
            </div>
            <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold text-brand-800">History and internal notes</summary>
              <ul className="mt-2 space-y-1 text-sm text-slate-700">{data.events.filter((item) => item.lead_id === lead.id).map((item) => <li key={item.id}>{formatTime(item.created_at)} · {item.event_type.replaceAll(".", " ")}{item.actor_name ? ` · ${item.actor_name}` : ""}{item.note ? ` · ${item.note}` : ""}</li>)}</ul>
            </details>
          </section>
        );
      })}
      <Pager info={data?.pagination} onPage={setPage} label="Lead" />
    </div>
  );
}
