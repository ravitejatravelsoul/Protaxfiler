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
              <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-blue-200 bg-white px-3 py-1.5 text-sm font-semibold text-blue-800">
                <LockKeyhole size={15} /> Local interactive preview
              </div>
              <h1 className="max-w-3xl text-4xl font-bold leading-[1.08] tracking-tight text-[#102a43] md:text-6xl">
                A clearer tax workflow. <span className="text-[#2563eb]">One step at a time.</span>
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-8 text-slate-600">
                Explore customer, staff, and admin journeys with synthetic data. This local preview does not accept real tax information, upload files, process payments, or file returns.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link href="/register" className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2563eb] px-5 py-3.5 font-semibold text-white shadow-sm hover:bg-[#1d4ed8]">
                  Create a demo account <ArrowRight size={18} />
                </Link>
                <Link href="/login" className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-5 py-3.5 font-semibold text-[#102a43] hover:bg-slate-50">
                  Demo sign in
                </Link>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-[0_24px_60px_-28px_rgba(15,42,67,.35)]">
              <div className="rounded-xl bg-[#102a43] p-6 text-white">
                <div className="flex items-center justify-between">
                  <div><p className="text-sm text-slate-300">SYNTHETIC CUSTOMER EXAMPLE · 2025</p><p className="mt-1 font-semibold">Maria Thompson</p></div>
                  <span className="rounded-full bg-blue-400/15 px-3 py-1 text-xs font-bold text-blue-200">IN PREPARATION</span>
                </div>
                <div className="mt-8">
                  <div className="mb-2 flex justify-between text-sm"><span>Filing progress</span><span>68%</span></div>
                  <div className="h-2 overflow-hidden rounded-full bg-white/15"><div className="h-full w-[68%] rounded-full bg-blue-300" /></div>
                </div>
              </div>
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                {[['Documents','3 of 5 received'],['Next action','Review W-2'],['Professional','Jordan Lee'],['Status','On track']].map(([a,b]) => (
                  <div key={a} className="rounded-xl border border-slate-200 p-4"><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{a}</p><p className="mt-2 text-sm font-bold text-slate-800">{b}</p></div>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section id="services" className="mx-auto max-w-7xl px-6 py-20">
          <p className="text-sm font-bold uppercase tracking-[.18em] text-[#2563eb]">Workflow preview</p>
          <h2 className="mt-3 max-w-2xl text-3xl font-bold tracking-tight text-[#102a43] md:text-4xl">Explore sample tax-preparation journeys.</h2>
          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {[['Individual & family','A sample customer filing workspace for individuals and families.'],['Self-employed','Preview a workflow for collecting contractor and business information.'],['Prior & amended','Explore separate sample workspaces for prior-year and amended returns.']].map(([title,body]) => (
              <div key={title} className="rounded-xl border border-slate-200 p-6"><div className="mb-5 grid h-11 w-11 place-items-center rounded-lg bg-blue-50 text-[#2563eb]"><CheckCircle2 size={22}/></div><h3 className="text-lg font-bold text-[#102a43]">{title}</h3><p className="mt-2 leading-7 text-slate-600">{body}</p></div>
            ))}
          </div>
        </section>

        <section id="process" className="bg-[#102a43] text-white">
          <div className="mx-auto max-w-7xl px-6 py-20">
            <h2 className="text-3xl font-bold">A clear path to filing</h2>
            <div className="mt-10 grid gap-8 md:grid-cols-4">
              {[['1','Create a demo account','Register a synthetic local-only customer account.'],['2','Save filing details','Add fictional profile and questionnaire information.'],['3','Review messages','Preview local customer and staff review screens.'],['4','Explore next steps','Uploads, payments, signatures, and filing are disabled.']].map(([n,title,body]) => (
                <div key={n} className="border-t border-white/20 pt-5"><span className="text-sm font-bold text-blue-300">STEP {n}</span><h3 className="mt-3 font-bold">{title}</h3><p className="mt-2 text-sm leading-6 text-slate-300">{body}</p></div>
              ))}
            </div>
          </div>
        </section>

        <section id="faq" className="mx-auto max-w-7xl px-6 py-20">
          <div className="grid gap-10 md:grid-cols-[.7fr_1.3fr]"><div><p className="text-sm font-bold uppercase tracking-[.18em] text-[#2563eb]">FAQ</p><h2 className="mt-3 text-3xl font-bold text-[#102a43]">Questions, answered.</h2></div>
          <div className="divide-y divide-slate-200 border-y border-slate-200">
            {[
              ['How do I upload tax documents?', 'Uploads are disabled in this preview because private quarantine storage and malware scanning are not configured.'],
              ['Can I save my filing and return later?', 'Selected fictional customer profile, filing, questionnaire, and message data is stored in the local development database.'],
              ['Is this ready for real tax information?', 'No. Use synthetic data only. This preview is not approved for production or real taxpayer information.'],
            ].map(([question, answer]) => <details key={question} className="group py-5"><summary className="flex cursor-pointer list-none items-center justify-between font-bold text-slate-800">{question}<span className="text-xl text-[#2563eb]">+</span></summary><p className="mt-3 max-w-2xl leading-7 text-slate-600">{answer}</p></details>)}
          </div></div>
        </section>

        <section id="contact" className="border-t border-slate-200 bg-[#f4f7f9]">
          <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 px-6 py-12 md:flex-row md:items-center"><div><h2 className="text-2xl font-bold text-[#102a43]">Ready to explore?</h2><p className="mt-2 text-slate-600">Create a synthetic local demo account. Do not enter real personal or tax data.</p></div><Link href="/register" className="rounded-lg bg-[#2563eb] px-5 py-3 font-semibold text-white hover:bg-[#1d4ed8]">Try the demo</Link></div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white"><div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-sm text-slate-500"><div><p>© <DynamicYear /> Protaxfiler. All rights reserved.</p><p className="mt-1">CEO: Boddu Naga Malleswara Rao · Developer: Raviteja Vemulapelli</p></div><nav className="flex flex-wrap gap-4" aria-label="Footer navigation"><Link href="/privacy" className="hover:text-[#2563eb]">Privacy</Link><Link href="/terms" className="hover:text-[#2563eb]">Terms</Link><Link href="/security" className="hover:text-[#2563eb]">Security</Link><Link href="/faq" className="hover:text-[#2563eb]">FAQ</Link></nav></div></footer>
    </div>
  );
}
