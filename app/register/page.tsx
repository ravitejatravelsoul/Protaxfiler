"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

export default function RegisterPage() {
  const router = useRouter();
  const [submitted, setSubmitted] = useState(false);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
  }

  return (
    <main className="min-h-screen bg-[#f4f7f9] px-6 py-12">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="flex items-center gap-3 text-lg font-bold text-[#102a43]"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#102a43] text-white">P</span>Protaxfiler</Link>
        <div className="mt-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-10">
          <p className="text-sm font-bold uppercase tracking-[.16em] text-[#2563eb]">Create account</p>
          <h1 className="mt-3 text-3xl font-bold text-[#102a43]">Start a secure tax filing</h1>
          {submitted ? (
            <div className="mt-8 rounded-xl border border-emerald-200 bg-emerald-50 p-6"><h2 className="font-bold text-emerald-900">Account details received</h2><p className="mt-2 text-sm leading-6 text-emerald-800">For this local demo, use the existing demo account to explore the portal.</p><button onClick={() => router.push("/login")} className="mt-5 rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1d4ed8]">Continue to login</button></div>
          ) : (
            <form onSubmit={submit} className="mt-8 grid gap-5 md:grid-cols-2">
              <label className="text-sm font-semibold text-slate-700">First name<input required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="text-sm font-semibold text-slate-700">Last name<input required className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="text-sm font-semibold text-slate-700 md:col-span-2">Email address<input required type="email" className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="text-sm font-semibold text-slate-700">Create password<input required type="password" minLength={8} className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="text-sm font-semibold text-slate-700">Confirm password<input required type="password" minLength={8} className="mt-2 h-12 w-full rounded-lg border border-slate-300 px-4"/></label>
              <label className="flex gap-3 text-sm leading-6 text-slate-600 md:col-span-2"><input required type="checkbox" className="mt-1"/> I agree to the terms and privacy notice and consent to secure account communications.</label>
              <button className="h-12 rounded-lg bg-[#2563eb] font-semibold text-white hover:bg-[#1d4ed8] md:col-span-2">Create account</button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
