"use client";

import { useCallback, useEffect, useState } from "react";

type Conversation = { id: string; tax_year: number; filing_type: string; status: string; assigned: boolean; unread: number };
type Message = { id: string; sender_name: string; sender_role: string; body: string; visibility: "customer" | "internal"; created_at: string; unread: boolean };

/**
 * Application-specific conversations (PostgreSQL mode). Staff pass the selected filing;
 * customers choose between their own filings.
 */
export default function MessageCenter({ staff = false, filingId: fixedFilingId }: { staff?: boolean; filingId?: string }) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const filingId = fixedFilingId ?? selectedId;
  const current = conversations.find((item) => item.id === filingId);

  const load = useCallback(async (id: string) => {
    const response = await fetch(`/api/workflows?resource=messages${id ? `&applicationId=${encodeURIComponent(id)}` : ""}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load messages.");
    return result as { conversations: Conversation[]; messages?: Message[] };
  }, []);

  useEffect(() => {
    let active = true;
    load(filingId).then((result) => {
      if (!active) return;
      setConversations(result.conversations);
      setMessages(result.messages ?? []);
      if (!filingId) {
        const first = result.conversations.find((item) => item.unread > 0) ?? result.conversations.find((item) => item.assigned) ?? result.conversations[0];
        if (first) setSelectedId(first.id);
        return;
      }
      const latest = result.messages?.at(-1);
      if (latest && result.messages?.some((item) => item.unread)) {
        void fetch("/api/workflows", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "message.read", data: { filingId, messageId: latest.id } }),
        }).then((response) => {
          // The "New" markers stay for this visit; only the unread count is cleared.
          if (response.ok && active) setConversations((items) => items.map((item) => item.id === filingId ? { ...item, unread: 0 } : item));
        });
      }
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load messages.");
    });
    return () => { active = false; };
  }, [filingId, load]);

  async function refresh() {
    const result = await load(filingId);
    setConversations(result.conversations);
    setMessages(result.messages ?? []);
  }

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "message.create", data: { filingId, message: body, internal: staff && internal } }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not send the message.");
      setStatus(result.message);
      setBody("");
      setInternal(false);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not send the message.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Secure messages" className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-bold text-navy">Application conversation</h2>
        <button type="button" onClick={() => void refresh().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load messages."))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">Refresh messages</button>
      </div>
      {!staff && (
        <label className="mt-4 block text-sm font-semibold text-slate-700">Conversation
          <select value={filingId} onChange={(event) => { setSelectedId(event.target.value); setStatus(""); setError(""); }} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
            {!conversations.length && <option value="">No applications yet</option>}
            {conversations.map((item) => <option key={item.id} value={item.id}>{item.tax_year} {item.filing_type}{item.unread ? ` · ${item.unread} unread` : ""}</option>)}
          </select>
        </label>
      )}
      {messages.length === 0 ? <p className="mt-4 text-sm text-slate-600">No messages in this conversation yet.</p> : (
        <ul className="mt-4 space-y-3">{messages.map((item) => (
          <li key={item.id} className={`rounded-lg border p-3 ${item.visibility === "internal" ? "border-amber-200 bg-amber-50" : "border-slate-100"}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-800">{item.sender_name} · {new Date(item.created_at).toLocaleString()}</p>
              <span className="flex gap-2 text-xs font-bold">
                {item.visibility === "internal" && <span className="text-amber-900">Internal staff note</span>}
                {item.unread && <span className="rounded-full bg-brand-100 px-2 py-0.5 text-brand-800">New</span>}
              </span>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">{item.body}</p>
          </li>
        ))}</ul>
      )}
      {!staff && current && !current.assigned ? <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">Messaging opens once a tax professional is assigned to this application.</p> : (
        <form method="post" onSubmit={(event) => void send(event)} className="mt-4">
          <label className="block text-sm font-semibold text-slate-700">Message
            <textarea disabled={!filingId} value={body} onChange={(event) => setBody(event.target.value)} required maxLength={4000} rows={3} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-normal" placeholder="Use fictional demo data only" />
          </label>
          {staff && <label className="mt-2 flex items-center gap-2 text-sm font-semibold text-slate-700"><input type="checkbox" checked={internal} onChange={(event) => setInternal(event.target.checked)} />Internal note (hidden from the customer)</label>}
          <button disabled={busy || !filingId} className="mt-3 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{staff && internal ? "Save internal note" : "Send message"}</button>
        </form>
      )}
      <p className="mt-3 text-xs text-slate-500">Messages stay in this application. No email is sent.</p>
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {status && <p role="status" className="mt-3 rounded-lg bg-brand-50 p-3 text-sm text-brand-900">{status}</p>}
    </section>
  );
}
