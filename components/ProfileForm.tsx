"use client";

import { useCallback, useEffect, useState } from "react";

const fields = [
  ["firstName", "First name", 80], ["lastName", "Last name", 80], ["email", "Email address", 254], ["phone", "Phone number", 40],
  ["occupation", "Occupation", 120], ["address", "Street address", 180], ["city", "City", 100], ["state", "State", 80], ["postalCode", "Postal code", 20],
] as const;
const required = ["firstName", "lastName", "email"];
type Values = Record<string, string>;

/**
 * Stored values and the person's edits are kept apart, so a late response can never
 * overwrite typing, and only fields that actually changed are sent.
 */
export default function ProfileForm({ onSaved }: { onSaved: () => void }) {
  const [stored, setStored] = useState<Values | null>(null);
  const [edits, setEdits] = useState<Values>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/workflows?resource=profile", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load your profile.");
    const [first = "", ...rest] = String(result.account?.name ?? "").trim().split(/\s+/);
    const saved = result.profile?.data_json ? JSON.parse(result.profile.data_json) as Values : {};
    setStored({ firstName: first, lastName: rest.join(" "), email: result.account?.email ?? "", ...saved });
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load your profile."));
  }, [load]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!stored) return;
    const sent = edits;
    const changes = Object.fromEntries(Object.entries(sent).filter(([key, value]) => value !== (stored[key] ?? "")));
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "profile.update", data: changes }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Your profile could not be saved.");
      await load();
      // Anything typed while the request was running stays as an edit.
      setEdits((current) => Object.fromEntries(Object.entries(current).filter(([key, value]) => value !== sent[key])));
      setMessage(result.message ?? "Profile saved.");
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Your profile could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <p className="text-sm text-slate-600">Only the fields you change are saved. Clear an optional field to remove it.</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {fields.map(([name, label, maximum]) => (
          <label key={name} className="block text-sm font-semibold text-slate-700">
            {label}
            <input
              name={name}
              type={name === "email" ? "email" : name === "phone" ? "tel" : "text"}
              maxLength={maximum}
              required={required.includes(name)}
              disabled={!stored}
              value={edits[name] ?? stored?.[name] ?? ""}
              onChange={(event) => { const value = event.target.value; setEdits((current) => ({ ...current, [name]: value })); }}
              className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal disabled:bg-slate-100"
            />
          </label>
        ))}
      </div>
      <button disabled={busy || !stored} className="mt-5 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60">
        {busy ? "Saving…" : "Save local profile"}
      </button>
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{message}</p>}
    </form>
  );
}
