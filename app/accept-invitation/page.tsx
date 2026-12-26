"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { useHydrated } from "@/lib/use-hydrated";
import AuthShell from "@/components/auth/AuthShell";
import consultation from "@/public/images/protaxfiler/consultation.webp";

function AcceptForm() {
  const ready = useHydrated();
  const router = useRouter();
  const token = useSearchParams().get("token") ?? "";
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== String(form.get("confirmPassword") ?? "")) {
      setError("Passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      const response = await fetch("/api/staff-invitation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, name: form.get("name"), password }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Invitation could not be accepted.");
      router.push("/mfa-setup");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not reach the local server.");
      setLoading(false);
    }
  }

  return (
    <AuthShell image={consultation} alt="A tax professional talking through documents with a client" headline="Access stays with you." blurb="Recovery and invitation links work once and expire. Staff access stays locked until an authenticator is verified.">
        <h1 className="text-4xl font-semibold text-navy">Accept your staff invitation</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">Create your account, then set up an authenticator. Staff access stays locked until authenticator setup is verified.</p>
        <form method="post" onSubmit={submit} className="mt-6 space-y-4">
          <label className="block text-sm font-semibold text-slate-700">Your name<input name="name" autoComplete="name" maxLength={160} required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
          <label className="block text-sm font-semibold text-slate-700">New password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
          <label className="block text-sm font-semibold text-slate-700">Confirm password<input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          <button disabled={!ready || loading || token.length < 32} className="h-12 w-full rounded-lg bg-brand-600 font-semibold text-white disabled:opacity-60">{loading ? "Creating account…" : "Create staff account"}</button>
        </form>
    </AuthShell>
  );
}

export default function AcceptInvitationPage() {
  return <Suspense fallback={<main className="grid min-h-screen place-items-center bg-ivory text-slate-600">Loading invitation…</main>}><AcceptForm /></Suspense>;
}
