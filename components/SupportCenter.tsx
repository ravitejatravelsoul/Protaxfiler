"use client";

import { useCallback, useEffect, useState } from "react";
import { useHydrated } from "@/lib/use-hydrated";
import Pager, { SearchBox, type PageInfo } from "@/components/Pager";
import { Field } from "@/components/portal/ui";
import { Empty, StatusBadge } from "@/components/portal/widgets";
import { area, Feedback, input, primary, secondary } from "@/components/pg/shared";
import type { UserRole } from "@/lib/auth";
import { formatTime } from "@/lib/format-time";

type SupportCase = {
  id: string;
  customer_id?: string;
  customer_name?: string;
  subject: string;
  body: string;
  status: string;
  category: string;
  priority: string;
  assigned_staff_id?: string | null;
  due_at?: string | null;
  created_at: string;
};
type Reply = { id: string; request_id: string; author_id: string; author_name: string; visibility: string; body: string; created_at: string };

// Plain words for where a case stands, from each side.
const nextStep: Record<string, { customer: string; staff: string }> = {
  open: { customer: "Waiting for our team to respond.", staff: "Needs a response." },
  in_progress: { customer: "Our team is working on this.", staff: "Being worked on." },
  resolved: { customer: "Marked resolved. Reply to reopen it.", staff: "Resolved; a customer reply reopens it." },
  closed: { customer: "This case is closed.", staff: "Closed." },
};

export default function SupportCenter({ role }: { role: UserRole }) {
  const customer = role === "customer";
  const admin = role === "administrator" || role === "super_administrator";
  const [cases, setCases] = useState<SupportCase[]>([]);
  const [replies, setReplies] = useState<Reply[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState("general");
  const [body, setBody] = useState("");
  const [reply, setReply] = useState("");
  const [staffEmail, setStaffEmail] = useState("");
  const [priority, setPriority] = useState("normal");
  const [status, setStatus] = useState("open");
  const [internal, setInternal] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  // Only PostgreSQL pages this list; SQLite responses carry no pagination.
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [info, setInfo] = useState<PageInfo | null>(null);
  const [loaded, setLoaded] = useState(false);
  const ready = useHydrated();
  const selected = cases.find((item) => item.id === selectedId);

  const refresh = useCallback(async () => {
    const parameters = new URLSearchParams({ resource: "support", page: String(page), q: search });
    const response = await fetch(`/api/workflows?${parameters}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load support cases.");
    const rows = (result.supportRequests ?? []) as SupportCase[];
    setCases(rows);
    setLoaded(true);
    setInfo(result.pagination ?? null);
    setReplies((result.replies ?? []) as Reply[]);
    setSelectedId((current) => rows.some((item) => item.id === current) ? current : rows[0]?.id ?? "");
  }, [page, search]);

  useEffect(() => {
    void Promise.resolve().then(refresh).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load support cases."));
  }, [refresh]);

  async function submit(action: string, data: Record<string, unknown>) {
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, data }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Support update failed.");
      setMessage(result.message ?? "Support update saved.");
      await refresh();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Support update failed.");
      return false;
    }
  }

  const [routingFor, setRoutingFor] = useState("");
  if (selected && routingFor !== selected.id) {
    setRoutingFor(selected.id);
    setStatus(selected.status);
    setPriority(selected.priority);
  }

  async function createCase(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await submit("support.create", { subject, category, message: body });
    if (ok) { setSubject(""); setBody(""); setPage(1); }
  }

  async function sendReply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const ok = await submit("support.reply", { id: selected.id, message: reply, internal });
    if (ok) { setReply(""); setInternal(false); }
  }

  return (
    <div className="mt-7 space-y-5">
      {customer && (
        <form method="post" onSubmit={(event) => void createCase(event)} className="rounded-xl border border-navy/10 bg-white p-5">
          {/* Disabled until the page is interactive, so nothing typed early is lost. */}
          <fieldset disabled={!ready} className="min-w-0">
          <h2 className="font-extrabold text-navy">Create a support case</h2>
          <p className="mt-1 text-sm text-slate-600">Replies appear here and in your notifications. No email or external ticket is sent.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Subject"><input required maxLength={160} value={subject} onChange={(event) => setSubject(event.target.value)} className={input} /></Field>
            <Field label="Category"><select value={category} onChange={(event) => setCategory(event.target.value)} className={input}><option value="general">General</option><option value="account">Account</option><option value="documents">Documents</option><option value="filing">Filing</option><option value="billing">Billing</option></select></Field>
            <Field label="How can we help?" className="sm:col-span-2"><textarea required maxLength={4000} rows={4} value={body} onChange={(event) => setBody(event.target.value)} className={area} /></Field>
          </div>
          <button className={`${primary} mt-4`}>Save support case</button>
          </fieldset>
        </form>
      )}
      <section className="grid gap-5 lg:grid-cols-[minmax(250px,.7fr)_minmax(0,1.3fr)]">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="font-bold text-navy">{customer ? "Your support cases" : "Support queue"}</h2>
          {info && <div className="mt-3"><SearchBox label="Search cases" onSearch={(value) => { setSearch(value); setPage(1); }} /></div>}
          {!cases.length && <div className="mt-4"><Empty>{loaded ? "No support cases are available." : "Loading support cases…"}</Empty></div>}
          <ul className="mt-3 space-y-2">{cases.map((item) => (
            <li key={item.id}><button type="button" aria-current={selectedId === item.id ? "true" : undefined} onClick={() => { setSelectedId(item.id); setReply(""); setMessage(""); setError(""); }} className={`w-full rounded-lg border p-3 text-left ${selectedId === item.id ? "border-brand-300 bg-brand-50" : "border-slate-100 hover:bg-slate-50"}`}>
              <span className="block font-semibold text-slate-800">{item.subject}</span>
              <span className="mt-1 block text-xs text-slate-600">{item.customer_name ? `${item.customer_name} · ` : ""}{item.category} · {item.priority} priority</span>
              <span className="mt-1 block"><StatusBadge status={item.status} /></span>
            </button></li>
          ))}</ul>
          <Pager info={info} onPage={setPage} label="Support case" />
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          {selected ? <>
            <div className="flex flex-wrap justify-between gap-3"><div><h2 className="font-bold text-navy">{selected.subject}</h2><p className="mt-1 text-xs text-slate-500">{selected.customer_name ?? "You"} · {selected.category} · opened {formatTime(selected.created_at)}</p></div><StatusBadge status={selected.status} /></div>
            <p className="mt-2 text-sm font-semibold text-slate-700">{nextStep[selected.status]?.[customer ? "customer" : "staff"]}</p>
            <p className="mt-4 whitespace-pre-wrap rounded-lg bg-slate-50 p-4 text-sm leading-6 text-slate-700">{selected.body}</p>
            {!customer && <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <label className="text-xs font-semibold text-slate-600">Status<select value={status} onChange={(event) => setStatus(event.target.value)} className="mt-1 h-10 w-full rounded border border-slate-300 bg-white px-2"><option value="open">Open</option><option value="in_progress">In progress</option><option value="resolved">Resolved</option><option value="closed">Closed</option></select></label>
              <label className="text-xs font-semibold text-slate-600">Priority<select value={priority} onChange={(event) => setPriority(event.target.value)} className="mt-1 h-10 w-full rounded border border-slate-300 bg-white px-2"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></label>
              {admin && <label className="text-xs font-semibold text-slate-600">Assign staff<input type="email" placeholder="staff@example.test" value={staffEmail} onChange={(event) => setStaffEmail(event.target.value)} className="mt-1 h-10 w-full rounded border border-slate-300 px-2" /></label>}
              <button type="button" onClick={() => void submit("support.update", { id: selected.id, status, priority, staffEmail })} className={`${secondary} sm:col-span-3`}>Save case routing</button>
            </div>}
            <h3 className="mt-5 font-semibold text-navy">Conversation</h3>
            <ul className="mt-2 space-y-3">{replies.filter((item) => item.request_id === selected.id).map((item) => <li key={item.id} className={`rounded-lg p-3 text-sm ${item.visibility === "internal" ? "border border-amber-200 bg-amber-50" : "bg-slate-50"}`}><p className="font-semibold">{item.author_name}{item.visibility === "internal" ? " · Internal note" : ""}</p><p className="mt-1 whitespace-pre-wrap">{item.body}</p></li>)}</ul>
            <form onSubmit={(event) => void sendReply(event)} className="mt-4">
              {!customer && <label className="mb-2 flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={internal} onChange={(event) => setInternal(event.target.checked)} />Internal note (staff only)</label>}
              <Field label="Reply"><textarea required maxLength={4000} rows={3} value={reply} onChange={(event) => setReply(event.target.value)} className={area} /></Field>
              <button className={`${primary} mt-3`}>Save reply</button>
            </form>
          </> : <p className="text-sm text-slate-600">Select a case to review its history and respond.</p>}
        </div>
      </section>
      <Feedback error={error} message={message} />
    </div>
  );
}
