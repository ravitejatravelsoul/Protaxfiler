"use client";

import { useCallback, useEffect, useState } from "react";
import { Facts, Field, Progress, SectionNav } from "@/components/portal/ui";
import { panel } from "@/components/portal/widgets";
import { Feedback, input, primary } from "@/components/pg/shared";
import { describe, humanize } from "@/lib/sensitive";

const fields = [
  ["firstName", "First name", 80], ["lastName", "Last name", 80], ["email", "Email address", 254], ["phone", "Phone number", 40],
  ["occupation", "Occupation", 120], ["address", "Street address", 180], ["city", "City", 100], ["state", "State", 80], ["postalCode", "Postal code", 20],
] as const;
const required = ["firstName", "lastName", "email"];
const groups = [
  { id: "contact", title: "Your details", keys: ["firstName", "lastName", "email", "phone"] },
  { id: "work", title: "Work", keys: ["occupation"] },
  { id: "address-details", title: "Address", keys: ["address", "city", "state", "postalCode"] },
];
const completionPatterns: Record<string, { pattern: string; title: string }> = {
  phone: { pattern: "[0-9+() .\\-]{7,40}", title: "Use digits, spaces and + ( ) - only." },
};
type Values = Record<string, string>;

/**
 * Stored values and the person's edits are kept apart, so a late response can never
 * overwrite typing, and only fields that actually changed are sent.
 */
export default function ProfileForm() {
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
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Your profile could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  const value = (name: string) => edits[name] ?? stored?.[name] ?? "";
  const filled = fields.filter(([name]) => value(name).trim()).length;
  const unsaved = Boolean(stored) && Object.entries(edits).some(([key, entry]) => entry !== (stored?.[key] ?? ""));

  // Older or imported records can hold details this form has no field for. They are kept and shown.
  const extra = Object.entries(stored ?? {}).filter(([key]) => !fields.some(([name]) => name === key));

  return (
    <form onSubmit={(event) => void save(event)} className="mt-7 space-y-5">
      <div className={panel}>
        <p className="text-sm text-slate-700">Only the fields you change are saved. Clear an optional field to remove it.</p>
        <div className="mt-3"><Progress label="Profile completion" done={stored ? filled : 0} total={fields.length} /></div>
        <div className="mt-3"><SectionNav label="Profile sections" items={groups.map((group) => ({ href: `#${group.id}`, label: group.title }))} /></div>
      </div>
      {groups.map((group) => (
        <section key={group.id} id={group.id} aria-label={group.title} className={`${panel} scroll-mt-24`}>
          <h2 className="font-extrabold text-navy">{group.title}</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {fields.filter(([name]) => group.keys.includes(name)).map(([name, label, maximum]) => (
              <Field key={name} label={label} hint={name === "email" ? "Changing your sign-in email needs a separate verification step." : required.includes(name) ? "Required" : undefined}>
                <input
                  name={name}
                  type={name === "email" ? "email" : name === "phone" ? "tel" : "text"}
                  autoComplete={{ firstName: "given-name", lastName: "family-name", email: "email", phone: "tel", occupation: "organization-title", address: "street-address", city: "address-level2", state: "address-level1", postalCode: "postal-code" }[name]}
                  maxLength={maximum}
                  required={required.includes(name)}
                  disabled={!stored}
                  value={value(name)}
                  onChange={(event) => { const next = event.target.value; setMessage(""); setEdits((current) => ({ ...current, [name]: next })); }}
                  {...completionPatterns[name]}
                  className={`${input} disabled:bg-slate-100`}
                />
              </Field>
            ))}
          </div>
        </section>
      ))}
      {extra.length > 0 && (
        <section aria-label="Other saved details" className={panel}>
          <h2 className="mb-4 font-extrabold text-navy">Other saved details</h2>
          <Facts items={extra.map(([key, entry]) => ({ label: humanize(key), value: describe(entry) }))} />
        </section>
      )}
      <div className={panel}>
        <p aria-live="polite" className="mb-3 text-sm font-semibold text-slate-700">{!stored ? "Loading your profile…" : busy ? "Saving…" : unsaved ? "You have unsaved changes." : "No unsaved changes."}</p>
        <button disabled={busy || !stored} className={primary}>{busy ? "Saving…" : "Save local profile"}</button>
        <div className="mt-3 space-y-3"><Feedback error={error} message={message} /></div>
      </div>
    </form>
  );
}
