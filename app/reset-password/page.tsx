"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";

function ResetForm() {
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
    <main className="min-h-screen bg-[#f4f7f9] px-5 py-12">
      <section className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-9">
        <Link href="/" className="font-bold text-[#102a43]">Protaxfiler</Link>
        <h1 className="mt-7 text-3xl font-bold text-[#102a43]">Choose a new password</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">Use at least 12 characters. Reset links expire after 20 minutes and can only be used once.</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <label className="block text-sm font-semibold text-slate-700">New password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
          <label className="block text-sm font-semibold text-slate-700">Confirm password<input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          {message && <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{message}</p>}
          <button disabled={loading || token.length < 32} className="h-12 w-full rounded-lg bg-[#2563eb] font-semibold text-white disabled:opacity-60">{loading ? "Updating…" : "Update password"}</button>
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

export default function ResetPasswordPage() {
  return <Suspense fallback={<main className="grid min-h-screen place-items-center bg-[#f4f7f9] text-slate-600">Loading reset form…</main>}><ResetForm /></Suspense>;
}
