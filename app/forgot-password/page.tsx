"use client";

import Link from "next/link";
import { useState } from "react";

export default function ForgotPasswordPage() {
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [recoveryUrl, setRecoveryUrl] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setMessage("");
    setError("");
    setRecoveryUrl("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "request", email: form.get("email") }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Recovery could not be requested.");
      setMessage(result.message);
      setRecoveryUrl(result.recoveryUrl ?? "");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not reach the local server.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#f4f7f9] px-5 py-12">
      <section className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-9">
        <Link href="/" className="font-bold text-[#102a43]">Protaxfiler</Link>
        <h1 className="mt-7 text-3xl font-bold text-[#102a43]">Recover your password</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">No email is sent in this local demo. The recovery link is shown here, or held in the local email capture when PostgreSQL is in use. Use fictional accounts only.</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <label className="block text-sm font-semibold text-slate-700">Email address<input name="email" type="email" autoComplete="email" maxLength={254} required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          {message && <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{message}</p>}
          {recoveryUrl && <Link href={recoveryUrl} className="block break-all rounded-lg border border-blue-200 p-3 text-sm font-semibold text-blue-800 underline">Open local recovery link</Link>}
          <button disabled={loading} className="h-12 w-full rounded-lg bg-[#2563eb] font-semibold text-white disabled:opacity-60">{loading ? "Requesting…" : "Create local recovery link"}</button>
        </form>
        <Link href="/login" className="mt-5 inline-block text-sm font-semibold text-blue-700">Back to sign in</Link>
        <footer className="mt-8 space-y-1 text-center text-xs text-slate-500">
          <p>CEO: Boddu Naga Malleswara Rao</p>
          <p>Developer: Raviteja Vemulapelli</p>
        </footer>
      </section>
    </main>
  );
}
