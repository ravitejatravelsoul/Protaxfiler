"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import Pager, { type PageInfo } from "@/components/Pager";
import { formatTime } from "@/lib/format-time";

type Notification = {
  id: string;
  category: string;
  title: string;
  message: string;
  href: string;
  read_at: string | null;
  created_at: string;
};

const categories = ["application", "documents", "messages", "support", "billing", "referrals"];

export default function NotificationCenter() {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [preferences, setPreferences] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  // PostgreSQL accounts also choose appointment alerts.
  const [extra, setExtra] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState("");
  const [info, setInfo] = useState<PageInfo | null>(null);

  const refresh = useCallback(async () => {
    const parameters = new URLSearchParams({ resource: "notifications", page: String(page), category: filter });
    const response = await fetch(`/api/workflows?${parameters}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load notifications.");
    setNotifications(result.notifications ?? []);
    setInfo(result.pagination ?? null);
    setExtra(result.appointments ? ["appointments"] : []);
    setPreferences(Object.fromEntries((result.preferences ?? []).map((item: { category: string; enabled: number }) => [item.category, Boolean(item.enabled)])));
  }, [page, filter]);

  useEffect(() => {
    void Promise.resolve().then(refresh).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load notifications."));
  }, [refresh]);

  async function mutate(action: string, data: Record<string, unknown>) {
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, data }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Notification update failed.");
      setMessage(result.message ?? "Notification settings saved.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Notification update failed.");
    }
  }

  return (
    <div className="mt-7 space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="font-bold text-[#102a43]">Notification inbox</h2><p className="mt-1 text-sm text-slate-600">Private, in-app updates only. No email is sent.</p></div>
          <button type="button" onClick={() => void mutate("notification.read-all", {})} className="rounded-lg border border-blue-200 px-3 py-2 text-sm font-semibold text-blue-800">Mark all read</button>
        </div>
        {info && <label className="mt-3 block text-sm font-semibold text-slate-700">Category<select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }} className="ml-2 h-10 rounded-lg border border-slate-300 bg-white px-2 font-normal"><option value="">All categories</option>{[...categories, ...extra].map((item) => <option key={item}>{item}</option>)}</select></label>}
        {!notifications.length && <p className="mt-5 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">You are all caught up. New application, document, message, support, billing, or referral updates will appear here.</p>}
        <ul className="mt-4 divide-y divide-slate-100">
          {notifications.map((item) => (
            <li key={item.id} className={`py-4 ${item.read_at ? "opacity-70" : ""}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold uppercase tracking-wide text-blue-700">{item.category} · {item.read_at ? "Read" : "Unread"}</p>
                  <h3 className="mt-1 font-semibold text-[#102a43]">{item.title}</h3>
                  <p className="mt-1 text-sm leading-6 text-slate-600">{item.message}</p>
                  <p className="mt-1 text-xs text-slate-500">{formatTime(item.created_at)}</p>
                </div>
                <div className="flex shrink-0 gap-3">
                  <Link href={item.href} onClick={() => { if (!item.read_at) void mutate("notification.read", { id: item.id }); }} className="text-sm font-semibold text-blue-800 underline">Open</Link>
                  {!item.read_at && <button type="button" onClick={() => void mutate("notification.read", { id: item.id })} className="text-sm font-semibold text-slate-600 underline">Mark read</button>}
                </div>
              </div>
            </li>
          ))}
        </ul>
        <Pager info={info} onPage={setPage} label="Notification" />
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
        <h2 className="font-bold text-[#102a43]">In-app notification preferences</h2>
        <p className="mt-1 text-sm text-slate-600">Preferences affect future inbox alerts. Security and account notices may still be required.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[...categories, ...extra].map((category) => (
            <label key={category} className="flex items-center gap-3 rounded-lg border border-slate-100 p-3 text-sm capitalize text-slate-700">
              <input type="checkbox" checked={preferences[category] ?? true} onChange={(event) => {
                const enabled = event.target.checked;
                setPreferences((current) => ({ ...current, [category]: enabled }));
                void mutate("notification.preferences", { category, enabled });
              }} />
              {category} updates
            </label>
          ))}
        </div>
      </section>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{message}</p>}
    </div>
  );
}
