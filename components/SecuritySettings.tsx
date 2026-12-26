"use client";

import { useEffect, useState } from "react";

type SecurityState = {
  mfaEnabled: boolean;
  canDisable?: boolean;
  canRegenerate?: boolean;
  role?: string;
};

export default function SecuritySettings() {
  const [state, setState] = useState<SecurityState | null>(null);
  const [secret, setSecret] = useState("");
  const [message, setMessage] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function refresh() {
    const response = await fetch("/api/security", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load security settings.");
    setState(result);
  }

  useEffect(() => {
    let active = true;
    fetch("/api/security", { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load security settings.");
      if (active) setState(result);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load security settings.");
    });
    return () => { active = false; };
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>, action: "begin-mfa" | "confirm-mfa" | "disable-mfa" | "regenerate-codes") {
    event.preventDefault();
    setLoading(true);
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    const data: Record<string, string> = { action };
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") data[key] = value;
    }
    try {
      const response = await fetch("/api/security", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Security update failed.");
      setMessage(result.message ?? "");
      if (action === "begin-mfa") setSecret(result.secret);
      if (action === "confirm-mfa" || action === "regenerate-codes") setRecoveryCodes(result.recoveryCodes ?? []);
      if (action === "regenerate-codes") (event.target as HTMLFormElement).reset();
      if (action === "confirm-mfa" || action === "disable-mfa") {
        setSecret("");
        if (action === "disable-mfa") setRecoveryCodes([]);
        await refresh();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Security update failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
      <h2 className="font-bold text-navy">Authenticator security</h2>
      {state === null ? <p className="mt-3 text-sm text-slate-600">Loading security settings…</p> : state.mfaEnabled ? (
        <>
        {state.canDisable === false ? <p className="mt-4 text-sm text-emerald-800">Authenticator MFA is enabled and required for staff accounts.</p> : <form onSubmit={(event) => void submit(event, "disable-mfa")} className="mt-4 grid gap-4 sm:grid-cols-2">
          <p className="text-sm text-emerald-800 sm:col-span-2">Authenticator MFA is enabled. Disabling it signs out all active sessions.</p>
          <label className="text-sm font-semibold text-slate-700">Current password<input name="password" type="password" required autoComplete="current-password" className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label>
          <label className="text-sm font-semibold text-slate-700">Authenticator code<input name="code" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="one-time-code" className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label>
          <button disabled={loading} className="rounded-lg border border-red-200 px-4 py-2.5 text-sm font-semibold text-red-800 sm:col-span-2">{loading ? "Updating…" : "Disable MFA"}</button>
        </form>}
        {state.canRegenerate && <form onSubmit={(event) => void submit(event, "regenerate-codes")} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-sm font-semibold text-slate-700">New authenticator code<input name="code" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="one-time-code" className="mt-2 block h-11 rounded-lg border border-slate-300 px-3"/></label>
          <button disabled={loading} className="h-11 rounded-lg border border-brand-200 px-4 text-sm font-semibold text-brand-800">Regenerate recovery codes</button>
        </form>}
        {state.role && state.role !== "customer" && <a href={state.role === "tax_preparer" || state.role === "tax_reviewer" ? "/workspace" : "/admin"} className="mt-4 inline-block text-sm font-semibold text-brand-800 underline">Continue to your workspace</a>}
        </>
      ) : (
        <div className="mt-4">
          <p className="text-sm leading-6 text-slate-600">Set up TOTP with an authenticator app. One-time recovery codes are shown once after confirmation; store them securely outside this device.</p>
          {!secret ? (
            <form onSubmit={(event) => void submit(event, "begin-mfa")} className="mt-4">
              <button disabled={loading} className="rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white">{loading ? "Starting…" : "Set up authenticator MFA"}</button>
            </form>
          ) : (
            <form onSubmit={(event) => void submit(event, "confirm-mfa")} className="mt-4 grid gap-4 sm:grid-cols-2">
              <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950 sm:col-span-2">Enter this setup key manually in your authenticator app. Treat it as a password and do not share it: <code className="mt-2 block break-all font-bold">{secret}</code></p>
              <label className="text-sm font-semibold text-slate-700">Current authenticator code<input name="code" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="one-time-code" className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label>
              <button disabled={loading} className="self-end rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white">{loading ? "Confirming…" : "Confirm MFA setup"}</button>
            </form>
          )}
        </div>
      )}
      {recoveryCodes.length > 0 && <section aria-label="Recovery codes" className="mt-5 rounded-lg border border-amber-300 bg-amber-50 p-4" aria-live="polite"><h3 className="font-bold text-amber-950">Save your one-time recovery codes</h3><p className="mt-1 text-sm text-amber-900">Each code can be used once if your authenticator is unavailable. They are not recoverable from this screen.</p><ul className="mt-3 grid grid-cols-2 gap-2 font-mono text-sm">{recoveryCodes.map((code) => <li key={code} className="rounded bg-white px-3 py-2">{code}</li>)}</ul></section>}
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="mt-4 rounded-lg bg-brand-50 p-3 text-sm text-brand-900">{message}</p>}
    </section>
  );
}
