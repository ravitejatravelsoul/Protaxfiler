"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { LockKeyhole } from "lucide-react";
import { useHydrated } from "@/lib/use-hydrated";
import AuthShell from "@/components/auth/AuthShell";
import consultation from "@/public/images/protaxfiler/consultation.webp";

// The demo accounts exist only in the SQLite demo, so only there are they offered.
function LoginForm({ verified, demo }: { verified: boolean; demo: boolean }) {
  const ready = useHydrated();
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
    <AuthShell image={consultation} alt="A tax professional talking through documents with a client" headline="Your tax filing, organized in one place." blurb="Review documents, message your tax professional and follow each filing step.">
          <h1 className="text-4xl font-semibold text-navy">Welcome back</h1><p className="mt-2 text-slate-600">Sign in to your secure customer portal.</p>
          {verified && <p role="status" className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">Email verified. You can now sign in.</p>}
          <form method="post" onSubmit={submit} className="mt-8 space-y-5">
            <label className="block text-sm font-semibold text-slate-700">Email address<input name="email" type="email" required defaultValue={demo ? "demo@protaxfiler.test" : undefined} className="mt-2 h-12 w-full rounded-lg border border-slate-300 bg-white px-4 outline-none"/></label>
            <label className="block text-sm font-semibold text-slate-700">Password<div className="relative mt-2"><LockKeyhole className="absolute left-4 top-3.5 text-slate-400" size={18}/><input name="password" type="password" required defaultValue={demo ? "demo" : undefined} className="h-12 w-full rounded-lg border border-slate-300 bg-white pl-11 pr-4 outline-none"/></div></label>
            {mfaRequired && <><label className="block text-sm font-semibold text-slate-700">Authenticator code<input name="totpCode" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} autoComplete="one-time-code" className="mt-2 h-12 w-full rounded-lg border border-slate-300 bg-white px-4 outline-none"/></label><label className="block text-sm font-semibold text-slate-700">Or one-time recovery code<input name="recoveryCode" autoComplete="off" className="mt-2 h-12 w-full rounded-lg border border-slate-300 bg-white px-4 uppercase outline-none"/></label></>}
            {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
            <button disabled={!ready || loading} className="h-12 w-full rounded-lg bg-brand-600 font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{loading ? "Signing in…" : "Sign in securely"}</button>
          </form>
          <p className="mt-4 text-center text-sm"><Link href="/forgot-password" className="font-semibold text-brand-600">Forgot password?</Link></p>
          <p className="mt-6 text-center text-sm text-slate-600">New to Protaxfiler? <Link href="/register" className="font-bold text-brand-600">Create an account</Link></p>
          {demo && <p className="mt-8 rounded-lg border border-slate-200 bg-white p-4 text-xs leading-5 text-slate-500"><b className="text-slate-700">Local demo accounts:</b><br/>Customer: demo@protaxfiler.test<br/>Preparer: preparer@protaxfiler.test<br/>Reviewer: reviewer@protaxfiler.test<br/>Administrator: admin@protaxfiler.test<br/>Password for each: demo</p>}
    </AuthShell>
  );
}

function LoginContent({ demo }: { demo: boolean }) {
  const searchParams = useSearchParams();
  return <LoginForm verified={searchParams.get("verified") === "1"} demo={demo} />;
}

export default function SignIn({ demo }: { demo: boolean }) {
  return (
    <Suspense fallback={<main className="grid min-h-screen place-items-center bg-ivory text-slate-600">Loading sign-in…</main>}>
      <LoginContent demo={demo} />
    </Suspense>
  );
}
