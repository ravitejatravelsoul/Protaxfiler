"use client";

import { useCallback, useEffect, useState } from "react";
import Pager, { SearchBox, type PageInfo } from "@/components/Pager";
import type { UserRole } from "@/lib/auth";

type Staff = { id: string; name: string; email: string; role: UserRole; is_active: number | boolean; assigned_applications: number; mfa_enabled?: boolean };

export default function AdminStaffPanel({ actorRole }: { actorRole: UserRole }) {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [info, setInfo] = useState<PageInfo | null>(null);
  const [management, setManagement] = useState({ actorId: "seed-current-user", managementEnabled: false, invitationsEnabled: false });

  const load = useCallback(async () => {
    const parameters = new URLSearchParams({ resource: "staff", page: String(page), q: search });
    const response = await fetch(`/api/workflows?${parameters}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load staff accounts.");
    setStaff(result.staff ?? []);
    setInfo(result.pagination ?? null);
    setManagement({
      actorId: result.actorId ?? "seed-current-user",
      managementEnabled: result.managementEnabled === true,
      invitationsEnabled: result.invitationsEnabled === true,
    });
  }, [page, search]);

  useEffect(() => {
    void Promise.resolve().then(load).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load staff."));
  }, [load]);

  async function send(action: string, data: Record<string, string | boolean>) {
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/workflows", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, data }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Staff account update failed.");
      setMessage(result.message ?? "Staff account updated.");
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Staff account update failed."); }
  }

  const update = (id: string, role: UserRole, isActive: boolean) => send("staff.update", { id, role, isActive });

  function invite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void send("staff.invite", { email: String(form.get("email") ?? ""), role: String(form.get("role") ?? "") });
    event.currentTarget.reset();
  }

  return (
    <section className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <div><h2 className="font-bold text-navy">Staff accounts and access</h2><p className="mt-1 text-sm text-slate-600">Manage active staff roles and access. Administrators cannot grant administrator or super-administrator privileges.</p></div>
      {info && <div className="mt-4"><SearchBox label="Search staff" onSearch={(value) => { setSearch(value); setPage(1); }} /></div>}
      {!staff.length && <p className="mt-4 text-sm text-slate-600">{search ? "No staff accounts match this search." : "No staff accounts exist."}</p>}
      <ul className="mt-4 divide-y divide-slate-100">{staff.map((person) => {
        const canEdit = person.id !== management.actorId && (management.managementEnabled || person.role !== "super_administrator") && (actorRole === "super_administrator" || !["administrator", "super_administrator"].includes(person.role));
        return <li key={person.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
          <div className="min-w-56"><p className="font-semibold text-slate-800">{person.name}</p><p className="text-sm text-slate-600">{person.email}</p><p className="mt-1 text-xs capitalize text-slate-500">{person.role.replaceAll("_", " ")} · {person.assigned_applications} assigned applications{management.managementEnabled ? ` · MFA ${person.mfa_enabled ? "enabled" : "not set up"}` : ""}</p></div>
          <div className="flex flex-wrap items-center gap-3">
            {actorRole === "super_administrator" && canEdit && <select aria-label={`Role for ${person.email}`} value={person.role} onChange={(event) => void update(person.id, event.target.value as UserRole, Boolean(person.is_active))} className="h-10 rounded-lg border border-slate-300 bg-white px-2 text-sm"><option value="tax_preparer">Tax preparer</option><option value="tax_reviewer">Tax reviewer</option><option value="administrator">Administrator</option><option value="super_administrator">Super-administrator</option></select>}
            <span className={`rounded-full px-3 py-1 text-xs font-bold ${person.is_active ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{person.is_active ? "Active" : "Suspended"}</span>
            {canEdit && <button type="button" onClick={() => { if (!person.is_active || window.confirm(`Suspend ${person.name}? They are signed out and cannot sign in until reactivated.`)) void update(person.id, person.role, !person.is_active); }} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700">{person.is_active ? "Suspend" : "Reactivate"}</button>}
            {canEdit && management.managementEnabled && <button type="button" onClick={() => { if (window.confirm(`Sign ${person.name} out of every session?`)) void send("staff.revoke-sessions", { id: person.id }); }} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700">Sign out</button>}
            {canEdit && management.invitationsEnabled && person.mfa_enabled && <button type="button" onClick={() => { if (window.confirm(`Reset MFA for ${person.name}? Their authenticator and password stop working until they set new ones.`)) void send("staff.reset-mfa", { id: person.id }); }} className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-800">Reset MFA</button>}
          </div>
        </li>;
      })}</ul>
      <Pager info={info} onPage={setPage} label="Staff" />
      {management.invitationsEnabled ? <form onSubmit={invite} className="mt-4 flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
        <label className="text-sm font-semibold text-slate-700">Invite email<input name="email" type="email" maxLength={254} required className="mt-2 block h-10 rounded-lg border border-slate-300 px-3"/></label>
        <label className="text-sm font-semibold text-slate-700">Invite role<select name="role" className="mt-2 block h-10 rounded-lg border border-slate-300 bg-white px-2"><option value="tax_preparer">Tax preparer</option><option value="tax_reviewer">Tax reviewer</option>{actorRole === "super_administrator" && <><option value="administrator">Administrator</option><option value="super_administrator">Super-administrator</option></>}</select></label>
        <button className="h-10 rounded-lg bg-brand-600 px-4 text-sm font-semibold text-white">Send local invitation</button>
      </form> : <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Staff invitations are not enabled because there is no approved email delivery and account-verification service. Create local test staff only through an approved synthetic seed flow.</p>}
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="mt-4 rounded-lg bg-brand-50 p-3 text-sm text-brand-900">{message}</p>}
    </section>
  );
}
