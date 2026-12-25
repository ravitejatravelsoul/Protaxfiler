"use client";

import { useCallback, useEffect, useState } from "react";
import type { UserRole } from "@/lib/auth";

type Staff = { id: string; name: string; email: string; role: UserRole; is_active: number; assigned_applications: number };

export default function AdminStaffPanel({ actorRole }: { actorRole: UserRole }) {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/workflows?resource=staff", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load staff accounts.");
    setStaff(result.staff ?? []);
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load staff."));
  }, [load]);

  async function update(id: string, role: UserRole, isActive: boolean) {
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/workflows", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "staff.update", data: { id, role, isActive } }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Staff account update failed.");
      setMessage(result.message ?? "Staff account updated.");
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Staff account update failed."); }
  }

  return (
    <section className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <div><h2 className="font-bold text-[#102a43]">Staff accounts and access</h2><p className="mt-1 text-sm text-slate-600">Manage active staff roles and access. Administrators cannot grant administrator or super-administrator privileges.</p></div>
      {!staff.length && <p className="mt-4 text-sm text-slate-600">No staff accounts exist.</p>}
      <ul className="mt-4 divide-y divide-slate-100">{staff.map((person) => {
        const canEdit = person.id !== "seed-current-user" && person.role !== "super_administrator" && (actorRole === "super_administrator" || !["administrator", "super_administrator"].includes(person.role));
        return <li key={person.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
          <div className="min-w-56"><p className="font-semibold text-slate-800">{person.name}</p><p className="text-sm text-slate-600">{person.email}</p><p className="mt-1 text-xs capitalize text-slate-500">{person.role.replaceAll("_", " ")} · {person.assigned_applications} assigned applications</p></div>
          <div className="flex flex-wrap items-center gap-3">
            {actorRole === "super_administrator" && canEdit && <select aria-label={`Role for ${person.email}`} value={person.role} onChange={(event) => void update(person.id, event.target.value as UserRole, Boolean(person.is_active))} className="h-10 rounded-lg border border-slate-300 bg-white px-2 text-sm"><option value="tax_preparer">Tax preparer</option><option value="tax_reviewer">Tax reviewer</option><option value="administrator">Administrator</option></select>}
            <span className={`rounded-full px-3 py-1 text-xs font-bold ${person.is_active ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{person.is_active ? "Active" : "Suspended"}</span>
            {canEdit && <button type="button" onClick={() => void update(person.id, person.role, !person.is_active)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700">{person.is_active ? "Suspend" : "Reactivate"}</button>}
          </div>
        </li>;
      })}</ul>
      <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Staff invitations are not enabled because there is no approved email delivery and account-verification service. Create local test staff only through an approved synthetic seed flow.</p>
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="mt-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{message}</p>}
    </section>
  );
}
