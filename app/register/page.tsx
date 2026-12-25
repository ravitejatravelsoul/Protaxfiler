"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

export default function RegisterPage() {
  const router = useRouter();
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const [verificationUrl, setVerificationUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const referralInput = useRef<HTMLInputElement>(null);

  // A referral link pre-fills the code; it stays editable and is validated by the server.
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("ref");
    if (code && referralInput.current) referralInput.current.value = code.slice(0, 32);
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLoading(true);
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== String(form.get("confirmPassword") ?? "")) {
      setLoading(false);
      setError("Passwords do not match.");
      return;
    }

    try {
      const response = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: form.get("firstName"),
          lastName: form.get("lastName"),
          email: form.get("email"),
          password,
          referralCode: form.get("referralCode"),
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error ?? "Registration could not be completed.");
      } else {
        setSubmitted(true);
        setVerificationUrl(result.verificationUrl ?? "");
      }
    } catch {
      setError("Could not reach the local server. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#f4f7f9] px-6 py-12">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="flex items-center gap-3 text-lg font-bold text-[#102a43]"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#102a43] text-white">P</span>Protaxfiler</Link>
        <div className="mt-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-10">
          <p className="text-sm font-bold uppercase tracking-[.16em] text-[#2563eb]">Local preview</p>
          <h1 className="mt-3 text-3xl font-bold text-[#102a43]">Create a demo account</h1>
          {submitted ? (
            <div className="mt-8 rounded-xl border border-emerald-200 bg-emerald-50 p-6">
              <h2 className="font-bold text-emerald-900">Verify your email</h2>
              <p className="mt-2 text-sm leading-6 text-emerald-800">Your local demo account was created. Verify the address before logging in.</p>
              {verificationUrl ? <a href={verificationUrl} className="mt-4 inline-block break-all font-semibold text-blue-800 underline">Open local verification link</a> : <p className="mt-3 text-sm text-emerald-900">An approved verification email integration must be configured to deliver the link.</p>}
              <button type="button" onClick={() => router.push("/login")} className="mt-5 block rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1d4ed8]">Continue to login</button>
            </div>
          ) : (
            <form onSubmit={submit} className="mt-8 grid gap-5 md:grid-cols-2">
              <label className="text-sm font-semibold text-slate-700">First name<input name="firstName" autoComplete="given-name" required maxLength={80} className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="text-sm font-semibold text-slate-700">Last name<input name="lastName" autoComplete="family-name" required maxLength={80} className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="text-sm font-semibold text-slate-700 md:col-span-2">Email address<input name="email" autoComplete="email" required type="email" className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="text-sm font-semibold text-slate-700">Create password<input name="password" autoComplete="new-password" required type="password" minLength={12} className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="text-sm font-semibold text-slate-700">Confirm password<input name="confirmPassword" autoComplete="new-password" required type="password" minLength={12} className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="text-sm font-semibold text-slate-700 md:col-span-2">Referral code (optional)<input ref={referralInput} name="referralCode" autoComplete="off" maxLength={32} className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="flex gap-3 text-sm leading-6 text-slate-600 md:col-span-2"><input required type="checkbox" className="mt-1"/> I acknowledge this is a local demo and have read the draft terms and privacy notice.</label>
              {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 md:col-span-2">{error}</p>}
              <p className="text-xs leading-5 text-slate-500 md:col-span-2">For local demo testing only. Do not enter real customer or tax data.</p>
              <button disabled={loading} className="h-12 rounded-lg bg-[#2563eb] font-semibold text-white hover:bg-[#1d4ed8] disabled:opacity-60 md:col-span-2">{loading ? "Creating account…" : "Create account"}</button>
            </form>
          )}
        </div>
        <footer className="mt-8 space-y-1 text-center text-xs text-slate-500">
          <p>CEO: Boddu Naga Malleswara Rao</p>
          <p>Developer: Raviteja Vemulapelli</p>
        </footer>
      </div>
    </main>
  );
}
