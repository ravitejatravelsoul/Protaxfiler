"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import AuthShell from "@/components/auth/AuthShell";
import consultation from "@/public/images/protaxfiler/consultation.webp";

function ResetForm() {
  const ready = useHydrated();
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setMessage("");
    setError("");
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== String(form.get("confirmPassword") ?? "")) {
      setLoading(false);
      setError("Passwords do not match.");
      return;
    }
    try {
      const response = await fetch("/api/password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "complete", token, password }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Password reset failed.");
      setMessage(result.message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not reach the local server.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell image={consultation} alt="A tax professional talking through documents with a client" headline="Access stays with you." blurb="Recovery and invitation links work once and expire. Staff access stays locked until an authenticator is verified.">
        <h1 className="text-4xl font-semibold text-navy">Choose a new password</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">Use at least 12 characters. Reset links expire after 20 minutes and can only be used once.</p>
        <form method="post" onSubmit={submit} className="mt-6 space-y-4">
          <label className="block text-sm font-semibold text-slate-700">New password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
          <label className="block text-sm font-semibold text-slate-700">Confirm password<input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          {message && <p role="status" className="rounded-lg bg-brand-50 p-3 text-sm text-brand-900">{message}</p>}
          <button disabled={!ready || loading || token.length < 32} className="h-12 w-full rounded-lg bg-brand-600 font-semibold text-white disabled:opacity-60">{loading ? "Updating…" : "Update password"}</button>
        </form>
        <Link href="/login" className="mt-5 inline-block text-sm font-semibold text-brand-700">Back to sign in</Link>
    </AuthShell>
  );
}

export default function ResetPasswordPage() {
  return <Suspense fallback={<main className="grid min-h-screen place-items-center bg-ivory text-slate-600">Loading reset form…</main>}><ResetForm /></Suspense>;
}
