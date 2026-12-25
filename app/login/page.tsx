"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { LockKeyhole, ShieldCheck } from "lucide-react";
import DynamicYear from "@/components/DynamicYear";

function LoginForm({ verified }: { verified: boolean }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [mfaRequired, setMfaRequired] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.get("email"), password: form.get("password"), totpCode: form.get("totpCode"), recoveryCode: form.get("recoveryCode") }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (data.mfaRequired) setMfaRequired(true);
        setError(data.error ?? "Sign-in failed.");
        return;
      }
      if (data.mfaEnrollmentRequired) {
        router.push("/mfa-setup");
        return;
      }
      const next = new URLSearchParams(window.location.search).get("next");
      const safeNext = next?.startsWith("/") && !next.startsWith("//") ? next : null;
      const home = data.role === "administrator" || data.role === "super_administrator"
        ? "/admin"
        : data.role === "tax_preparer" || data.role === "tax_reviewer"
          ? "/workspace"
          : "/dashboard";
      router.push(safeNext ?? home);
    } catch {
      setError("Could not reach the local server. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="grid min-h-screen bg-[#f4f7f9] lg:grid-cols-2">
      <section className="hidden flex-col justify-between bg-[#102a43] p-12 text-white lg:flex">
        <Link href="/" className="flex items-center gap-3 text-xl font-bold"><span className="grid h-10 w-10 place-items-center rounded-xl bg-white text-[#102a43]">P</span>Protaxfiler</Link>
        <div className="max-w-md"><ShieldCheck className="mb-6 text-blue-300" size={44}/><h1 className="text-4xl font-bold leading-tight">Your tax filing, organized and secure.</h1><p className="mt-5 leading-7 text-slate-300">Sign in to review documents, communicate with your tax professional and track each filing step.</p></div>
        <div className="space-y-1 text-sm text-slate-400">
          <p>© <DynamicYear /> Protaxfiler</p>
          <p>CEO: Boddu Naga Malleswara Rao</p>
          <p>Developer: Raviteja Vemulapelli</p>
        </div>
      </section>
      <section className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-md">
          <Link href="/" className="mb-10 flex items-center gap-3 text-lg font-bold text-[#102a43] lg:hidden"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#102a43] text-white">P</span>Protaxfiler</Link>
          <h2 className="text-3xl font-bold text-[#102a43]">Welcome back</h2><p className="mt-2 text-slate-600">Sign in to your secure customer portal.</p>
          {verified && <p role="status" className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">Email verified. You can now sign in.</p>}
          <form onSubmit={submit} className="mt-8 space-y-5">
            <label className="block text-sm font-semibold text-slate-700">Email address<input name="email" type="email" required defaultValue="demo@protaxfiler.test" className="mt-2 h-12 w-full rounded-lg border border-slate-300 bg-white px-4 outline-none"/></label>
            <label className="block text-sm font-semibold text-slate-700">Password<div className="relative mt-2"><LockKeyhole className="absolute left-4 top-3.5 text-slate-400" size={18}/><input name="password" type="password" required defaultValue="demo" className="h-12 w-full rounded-lg border border-slate-300 bg-white pl-11 pr-4 outline-none"/></div></label>
            {mfaRequired && <><label className="block text-sm font-semibold text-slate-700">Authenticator code<input name="totpCode" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} autoComplete="one-time-code" className="mt-2 h-12 w-full rounded-lg border border-slate-300 bg-white px-4 outline-none"/></label><label className="block text-sm font-semibold text-slate-700">Or one-time recovery code<input name="recoveryCode" autoComplete="off" className="mt-2 h-12 w-full rounded-lg border border-slate-300 bg-white px-4 uppercase outline-none"/></label></>}
            {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
            <button disabled={loading} className="h-12 w-full rounded-lg bg-[#2563eb] font-semibold text-white hover:bg-[#1d4ed8] disabled:opacity-60">{loading ? "Signing in…" : "Sign in securely"}</button>
          </form>
          <p className="mt-4 text-center text-sm"><Link href="/forgot-password" className="font-semibold text-[#2563eb]">Forgot password?</Link></p>
          <p className="mt-6 text-center text-sm text-slate-600">New to Protaxfiler? <Link href="/register" className="font-bold text-[#2563eb]">Create an account</Link></p>
          <p className="mt-8 rounded-lg border border-slate-200 bg-white p-4 text-xs leading-5 text-slate-500"><b className="text-slate-700">Local demo accounts:</b><br/>Customer: demo@protaxfiler.test<br/>Preparer: preparer@protaxfiler.test<br/>Reviewer: reviewer@protaxfiler.test<br/>Administrator: admin@protaxfiler.test<br/>Password for each: demo</p>
          <footer className="mt-8 space-y-1 text-center text-xs text-slate-500 lg:hidden">
            <p>CEO: Boddu Naga Malleswara Rao</p>
            <p>Developer: Raviteja Vemulapelli</p>
          </footer>
        </div>
      </section>
    </main>
  );
}

function LoginContent() {
  const searchParams = useSearchParams();
  return <LoginForm verified={searchParams.get("verified") === "1"} />;
}

export default function LoginPage() {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center bg-[#f4f7f9] text-slate-600">Loading sign-in…</main>}>
      <LoginContent />
    </Suspense>
  );
}
