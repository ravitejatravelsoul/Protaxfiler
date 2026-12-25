import Link from "next/link";
import { ArrowRight, CheckCircle2, LockKeyhole } from "lucide-react";
import DynamicYear from "@/components/DynamicYear";

export default function Home() {
  return (
    <div className="min-h-screen bg-white text-slate-950">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <Link href="/" className="flex items-center gap-3" aria-label="Protaxfiler home">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#102a43] text-white">
              <span className="text-xl font-bold">P</span>
            </span>
            <span className="text-xl font-bold tracking-tight">Protaxfiler</span>
          </Link>
          <nav className="hidden items-center gap-7 text-sm font-semibold text-slate-600 md:flex" aria-label="Main navigation">
            <Link href="/about" className="hover:text-[#102a43]">About</Link>
            <Link href="#services" className="hover:text-[#102a43]">Services</Link>
            <Link href="#process" className="hover:text-[#102a43]">How it works</Link>
            <Link href="#faq" className="hover:text-[#102a43]">FAQ</Link>
            <Link href="/checklist" className="hover:text-[#102a43]">Checklist</Link>
            <Link href="/contact" className="hover:text-[#102a43]">Contact</Link>
          </nav>
          <div className="flex items-center gap-2">
            <Link href="/login" className="hidden rounded-lg px-4 py-2 text-sm font-semibold text-[#2563eb] sm:block">Log in</Link>
            <Link href="/register" className="rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#1d4ed8]">Try the demo</Link>
          </div>
        </div>
        <details className="border-t border-slate-100 px-6 py-3 md:hidden">
          <summary className="cursor-pointer text-sm font-semibold text-[#102a43]">Explore Protaxfiler</summary>
          <nav className="mt-3 flex flex-wrap gap-2" aria-label="Mobile navigation">
            <Link href="/about" className="rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">About</Link>
            <Link href="#services" className="rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">Services</Link>
            <Link href="#process" className="rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">How it works</Link>
            <Link href="/checklist" className="rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">Checklist</Link>
            <Link href="/faq" className="rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">FAQ</Link>
            <Link href="/contact" className="rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">Contact</Link>
            <Link href="/login" className="rounded-lg bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800">Log in</Link>
          </nav>
        </details>
      </header>

      <main>
        <section className="relative overflow-hidden border-b border-slate-100 bg-[#f4f7f9]">
          <div className="mx-auto grid max-w-7xl items-center gap-12 px-6 py-16 md:grid-cols-[1.08fr_.92fr] md:py-24">
            <div>
              <p className="mb-5 text-sm font-bold uppercase tracking-[.18em] text-[#2563eb]">Thoughtful tax-service workflows</p>
              <h1 className="max-w-3xl text-4xl font-bold leading-[1.08] tracking-tight text-[#102a43] md:text-6xl">
                Tax preparation, <span className="text-[#2563eb]">with a clearer next step.</span>
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-8 text-slate-600">
                Explore a connected customer-to-professional workflow using fictional information. This local prototype supports synthetic documents but is not approved for real tax information, payment, tax preparation, or filing.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link href="/register" className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2563eb] px-5 py-3.5 font-semibold text-white shadow-sm hover:bg-[#1d4ed8]">
                  Start a demo filing <ArrowRight size={18} />
                </Link>
                <Link href="/contact" className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-5 py-3.5 font-semibold text-[#102a43] hover:bg-slate-50">
                  Request a consultation
                </Link>
              </div>
              <p className="mt-4 text-xs leading-5 text-slate-500">Consultation requests are captured locally in this demo; they do not schedule an appointment or send a message.</p>
            </div>

            <div className="relative overflow-hidden rounded-2xl bg-[#102a43] p-7 text-white shadow-[0_28px_70px_-30px_rgba(15,42,67,.55)] md:p-9">
              <div className="absolute -right-20 -top-24 h-72 w-72 rounded-full border border-white/10" aria-hidden="true" />
              <div className="absolute -right-8 -top-12 h-48 w-48 rounded-full border border-white/10" aria-hidden="true" />
              <div className="relative">
                <p className="text-xs font-bold uppercase tracking-[.2em] text-blue-200">A considered process</p>
                <h2 className="mt-3 max-w-sm text-2xl font-bold leading-tight md:text-3xl">From first details to professional review.</h2>
                <ol className="mt-8 space-y-5">
                  {[["01","Set up a tax-year workspace"],["02","Answer guided questions"],["03","Organize requested documents"],["04","Review with your tax professional"]].map(([number, title]) => <li key={number} className="flex items-center gap-4 border-t border-white/15 pt-4"><span className="font-mono text-sm text-blue-200">{number}</span><span className="font-semibold">{title}</span></li>)}
                </ol>
                <div className="mt-8 flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 p-3 text-xs leading-5 text-slate-200"><LockKeyhole size={16} className="shrink-0 text-blue-200" /> Local demo only · synthetic data · private local file scanning</div>
              </div>
            </div>
          </div>
        </section>

        <section id="services" className="mx-auto max-w-7xl px-6 py-20">
          <p className="text-sm font-bold uppercase tracking-[.18em] text-[#2563eb]">Built around your situation</p>
          <h2 className="mt-3 max-w-2xl text-3xl font-bold tracking-tight text-[#102a43] md:text-4xl">Explore workflows for different filing needs.</h2>
          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {[['Individuals and families','Organize a household, tax-year questions, and requested supporting documents.'],['Independent work','Explore conditional questions and document lists for self-employment income.'],['Returning customers','Keep each tax year in its own workspace and return to prior-year records.']].map(([title,body]) => (
              <div key={title} className="rounded-xl border border-slate-200 p-6"><div className="mb-5 grid h-11 w-11 place-items-center rounded-lg bg-blue-50 text-[#2563eb]"><CheckCircle2 size={22}/></div><h3 className="text-lg font-bold text-[#102a43]">{title}</h3><p className="mt-2 leading-7 text-slate-600">{body}</p></div>
            ))}
          </div>
        </section>

        <section id="process" className="bg-[#102a43] text-white">
          <div className="mx-auto max-w-7xl px-6 py-20">
            <h2 className="text-3xl font-bold">A clear path to filing</h2>
            <div className="mt-10 grid gap-8 md:grid-cols-4">
              {[['1','Create a local account','Register with fictional details and verify using a local development link.'],['2','Build your tax-year file','Save profile, household and conditional questionnaire details.'],['3','Share requested documents','Upload synthetic files to private local quarantine for scanning.'],['4','Review with staff','Follow requests, tasks, quality review and return-copy review.']].map(([n,title,body]) => (
                <div key={n} className="border-t border-white/20 pt-5"><span className="text-sm font-bold text-blue-300">STEP {n}</span><h3 className="mt-3 font-bold">{title}</h3><p className="mt-2 text-sm leading-6 text-slate-300">{body}</p></div>
              ))}
            </div>
          </div>
        </section>

        <section id="faq" className="mx-auto max-w-7xl px-6 py-20">
          <div className="grid gap-10 md:grid-cols-[.7fr_1.3fr]"><div><p className="text-sm font-bold uppercase tracking-[.18em] text-[#2563eb]">FAQ</p><h2 className="mt-3 text-3xl font-bold text-[#102a43]">Questions, answered.</h2></div>
          <div className="divide-y divide-slate-200 border-y border-slate-200">
            {[
              ['Can I upload a document?', 'This local development environment accepts only synthetic PDF, JPEG, or PNG files up to 10 MiB, and publishes them only after the configured scanner explicitly reports clean. Uploads are disabled in production.'],
              ['Can I save my filing and return later?', 'Yes. Local demo profiles, annual applications, questionnaires, household details, status history, and workflow records persist in SQLite.'],
              ['Does this prepare or file my return?', 'No. Tax calculation, legal e-file authorization, payment processing, and transmission to a tax authority are not connected.'],
              ['Can I enter real tax information?', 'No. Use synthetic data only. The local prototype is not approved for real taxpayer information or production use.'],
            ].map(([question, answer]) => <details key={question} className="group py-5"><summary className="flex cursor-pointer list-none items-center justify-between font-bold text-slate-800">{question}<span className="text-xl text-[#2563eb]">+</span></summary><p className="mt-3 max-w-2xl leading-7 text-slate-600">{answer}</p></details>)}
          </div></div>
        </section>

        <section id="contact" className="border-t border-slate-200 bg-[#f4f7f9]">
          <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 px-6 py-12 md:flex-row md:items-center"><div><h2 className="text-2xl font-bold text-[#102a43]">See the workflow for yourself.</h2><p className="mt-2 text-slate-600">Explore with synthetic local data. Consultation requests are recorded locally and not scheduled.</p></div><div className="flex flex-wrap gap-3"><Link href="/register" className="rounded-lg bg-[#2563eb] px-5 py-3 font-semibold text-white hover:bg-[#1d4ed8]">Start a demo filing</Link><Link href="/contact" className="rounded-lg border border-slate-300 bg-white px-5 py-3 font-semibold text-[#102a43] hover:bg-slate-50">Request a consultation</Link></div></div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white"><div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-sm text-slate-500"><div><p>© <DynamicYear /> Protaxfiler. All rights reserved.</p><p className="mt-1">CEO: Boddu Naga Malleswara Rao</p><p>Developer: Raviteja Vemulapelli</p></div><nav className="flex flex-wrap gap-4" aria-label="Footer navigation"><Link href="/privacy" className="hover:text-[#2563eb]">Privacy</Link><Link href="/terms" className="hover:text-[#2563eb]">Terms</Link><Link href="/security" className="hover:text-[#2563eb]">Security</Link><Link href="/faq" className="hover:text-[#2563eb]">FAQ</Link></nav></div></footer>
    </div>
  );
}
