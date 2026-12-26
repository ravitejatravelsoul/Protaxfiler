"use client";

import Link from "next/link";
import { useState } from "react";
import { useHydrated } from "@/lib/use-hydrated";
import AuthShell from "@/components/auth/AuthShell";
import consultation from "@/public/images/protaxfiler/consultation.webp";

export default function ForgotPasswordPage() {
  const ready = useHydrated();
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
    <AuthShell image={consultation} alt="A tax professional talking through documents with a client" headline="Access stays with you." blurb="Recovery and invitation links work once and expire. Staff access stays locked until an authenticator is verified.">
        <h1 className="text-4xl font-semibold text-navy">Recover your password</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">No email is sent in this local demo. The recovery link is shown here, or held in the local email capture when PostgreSQL is in use. Use fictional accounts only.</p>
        <form method="post" onSubmit={submit} className="mt-6 space-y-4">
          <label className="block text-sm font-semibold text-slate-700">Email address<input name="email" type="email" autoComplete="email" maxLength={254} required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          {message && <p role="status" className="rounded-lg bg-brand-50 p-3 text-sm text-brand-900">{message}</p>}
          {recoveryUrl && <Link href={recoveryUrl} className="block break-all rounded-lg border border-brand-200 p-3 text-sm font-semibold text-brand-800 underline">Open local recovery link</Link>}
          <button disabled={!ready || loading} className="h-12 w-full rounded-lg bg-brand-600 font-semibold text-white disabled:opacity-60">{loading ? "Requesting…" : "Create local recovery link"}</button>
        </form>
        <Link href="/login" className="mt-5 inline-block text-sm font-semibold text-brand-700">Back to sign in</Link>
    </AuthShell>
  );
}
