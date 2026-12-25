"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, ExternalLink, FileText, LayoutDashboard, LogIn, ShieldCheck } from "lucide-react";
import DynamicYear from "@/components/DynamicYear";
import {
  adminNavigation,
  customerNavigation,
  publicNavigation,
  staffNavigation,
  type DemoPageContent,
} from "@/lib/demo-pages";

type PortalPreviewProps = {
  slug: string;
  page: DemoPageContent;
};

export default function PortalPreview({ slug, page }: PortalPreviewProps) {
  const [confirmation, setConfirmation] = useState("");
  const [actionStatus, setActionStatus] = useState("");
  const navigation = page.group === "customer"
    ? customerNavigation
    : page.group === "staff"
      ? staffNavigation
      : page.group === "admin"
        ? adminNavigation
        : publicNavigation;
  const returnHref = page.group === "public"
    ? "/"
    : page.group === "staff"
      ? slug === "workspace" ? "/queue" : "/workspace"
      : page.group === "admin"
        ? slug === "admin" ? "/customers" : "/admin"
        : "/dashboard";
  const returnLabel = page.group === "public"
    ? "Back to home"
    : page.group === "staff"
      ? slug === "workspace" ? "View assigned queue" : "Back to workspace"
      : page.group === "admin"
        ? slug === "admin" ? "Browse customers" : "Back to admin overview"
        : "Back to customer overview";

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setConfirmation("Preview only — nothing was uploaded, sent, or saved.");
  }

  return (
    <main className="min-h-screen bg-[#f4f7f9] text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 py-4">
          <Link href="/" className="flex shrink-0 items-center gap-3 font-bold text-[#102a43]">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#102a43] text-lg text-white">P</span>
            <span>Protaxfiler</span>
          </Link>
          <div className="flex items-center gap-2">
            <span className="hidden rounded-full bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-800 sm:inline-flex">DESIGN PREVIEW</span>
            <Link href="/login" className="inline-flex items-center gap-2 rounded-lg bg-[#2563eb] px-3 py-2 text-sm font-semibold text-white hover:bg-[#1d4ed8]">
              <LogIn size={16} /> Demo sign in
            </Link>
          </div>
        </div>
        <nav className="mx-auto hidden max-w-7xl flex-wrap gap-2 px-5 pb-4 lg:flex" aria-label={`${page.group} navigation`}>
          {navigation.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={item.href === `/${slug}` ? "page" : undefined}
              className={`rounded-lg px-3 py-2 text-sm font-semibold ${item.href === `/${slug}` ? "bg-blue-50 text-blue-800" : "text-slate-600 hover:bg-slate-100"}`}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <details className="border-t border-slate-100 px-5 py-3 lg:hidden">
          <summary className="cursor-pointer text-sm font-semibold text-[#102a43]">Open navigation</summary>
          <nav className="mx-auto mt-3 flex max-w-7xl flex-wrap gap-2" aria-label={`${page.group} navigation`}>
            {navigation.map((item) => (
              <Link key={item.href} href={item.href} className="rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">
                {item.label}
              </Link>
            ))}
          </nav>
        </details>
      </header>

      <div className="mx-auto grid max-w-7xl gap-8 px-5 py-8 lg:grid-cols-[minmax(0,1fr)_280px] lg:py-12">
        <section>
          <Link href={returnHref} className="inline-flex items-center gap-2 text-sm font-semibold text-slate-500 hover:text-blue-700">
            <ArrowLeft size={16} /> {returnLabel}
          </Link>
          <div className="mt-6">
            <p className="text-xs font-bold uppercase tracking-[.18em] text-blue-700">{page.eyebrow}</p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-[#102a43] md:text-4xl">{page.title}</h1>
            <p className="mt-4 max-w-3xl leading-7 text-slate-600">{page.description}</p>
          </div>

          {page.notice && (
            <div className="mt-6 flex gap-3 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-950">
              <ShieldCheck className="mt-0.5 shrink-0 text-blue-700" size={19} />
              <p>{page.notice}</p>
            </div>
          )}

          {page.fields && (
            <form onSubmit={handleSubmit} className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
              <h2 className="font-bold text-[#102a43]">{slug === "documents" ? "Add a sample document" : slug === "messages" ? "Write a message" : "Demo form"}</h2>
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                {page.fields.map((field) => (
                  <label key={field} className="block text-sm font-semibold text-slate-700">
                    {field}
                    {field.toLowerCase().includes("message") || field.toLowerCase().includes("notes") || field.toLowerCase().includes("help") || field.toLowerCase().includes("sources") ? (
                      <textarea rows={3} className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal" placeholder="Preview only" />
                    ) : field.toLowerCase().includes("file") ? (
                      <input type="file" accept=".pdf,.jpg,.jpeg,.png" className="mt-2 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal" />
                    ) : field.toLowerCase().includes("tax year") ? (
                      <select defaultValue="2025" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option>2025</option><option>2024</option><option>2023</option>
                      </select>
                    ) : field.toLowerCase().includes("filing type") ? (
                      <select defaultValue="" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option value="" disabled>Select a filing type</option><option>Original return</option><option>Amended return</option><option>Prior-year return</option>
                      </select>
                    ) : field.toLowerCase().includes("federal or state") ? (
                      <select defaultValue="" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option value="" disabled>Select return scope</option><option>Federal</option><option>State</option><option>Federal and state</option>
                      </select>
                    ) : field.toLowerCase().includes("filing status") ? (
                      <select defaultValue="" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option value="" disabled>Select status</option><option>Single</option><option>Married filing jointly</option><option>Married filing separately</option><option>Head of household</option><option>Qualifying surviving spouse</option>
                      </select>
                    ) : field.toLowerCase().includes("document category") ? (
                      <select defaultValue="" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option value="" disabled>Select category</option><option>W-2</option><option>1099</option><option>1098</option><option>Prior-year return</option><option>Other supporting document</option>
                      </select>
                    ) : (
                      <input type={field.toLowerCase().includes("email") ? "email" : field.toLowerCase().includes("phone") ? "tel" : "text"} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal" placeholder="Preview only" />
                    )}
                  </label>
                ))}
              </div>
              <button type="submit" className="mt-5 rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1d4ed8]">
                {page.submitLabel ?? "Preview action"}
              </button>
              {confirmation && <p role="status" className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{confirmation}</p>}
            </form>
          )}
          {!page.fields && page.submitLabel && (
            <button
              type="button"
              onClick={() => setActionStatus("Preview only — no action was processed or saved.")}
              className="mt-7 rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1d4ed8]"
            >
              {page.submitLabel}
            </button>
          )}

          {page.cards.length > 0 && (
            <div className="mt-7 grid gap-4 md:grid-cols-2">
              {page.cards.map((card) => (
                <article key={card.title} className="flex min-h-40 flex-col rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="font-bold text-[#102a43]">{card.title}</h2>
                    {card.status && <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${card.status.toLowerCase().includes("accept") || card.status.toLowerCase().includes("complete") || card.status.toLowerCase().includes("active") ? "bg-emerald-50 text-emerald-800" : "bg-blue-50 text-blue-800"}`}>{card.status}</span>}
                  </div>
                  <p className="mt-3 flex-1 text-sm leading-6 text-slate-600">{card.body}</p>
                  {card.href && card.action && (
                    <Link href={card.href} className="mt-4 inline-flex items-center gap-2 text-sm font-bold text-blue-700 hover:text-blue-900">
                      {card.action} <ExternalLink size={14} />
                    </Link>
                  )}
                  {!card.href && card.action && (
                    <button type="button" onClick={() => setActionStatus(`${card.action} — preview only, no changes were saved.`)} className="mt-4 self-start text-sm font-bold text-blue-700 hover:text-blue-900">
                      {card.action}
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
          {actionStatus && <p role="status" className="mt-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{actionStatus}</p>}

          {page.links && page.links.length > 0 && (
            <div className="mt-7 flex flex-wrap gap-3">
              {page.links.map((item) => (
                <Link key={item.href} href={item.href} className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-white px-4 py-2.5 text-sm font-bold text-blue-800 hover:bg-blue-50">
                  {item.label} <ExternalLink size={15} />
                </Link>
              ))}
            </div>
          )}
        </section>

        <aside className="h-fit rounded-xl border border-slate-200 bg-white p-5 lg:sticky lg:top-6">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-lg bg-blue-50 text-blue-800"><FileText size={19} /></span>
            <div><h2 className="font-bold text-[#102a43]">Review workspace</h2><p className="text-xs text-slate-500">Sample navigation</p></div>
          </div>
          <p className="mt-4 text-sm leading-6 text-slate-600">Explore the public site, customer screens, tax-professional workspace, and administrator views.</p>
          <div className="mt-5 space-y-2">
            <Link href="/dashboard" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"><LayoutDashboard size={16} /> Customer portal</Link>
            <Link href="/workspace" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"><FileText size={16} /> Staff workspace</Link>
            <Link href="/admin" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"><ShieldCheck size={16} /> Admin preview</Link>
            <Link href="/security" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"><ShieldCheck size={16} /> Demo security notes</Link>
          </div>
          <p className="mt-5 border-t border-slate-100 pt-4 text-xs leading-5 text-slate-500">Interface preview only. No real documents, payments, emails, or tax filings are processed.</p>
        </aside>
      </div>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap justify-between gap-3 px-5 py-6 text-xs text-slate-500">
          <span>© <DynamicYear /> Protaxfiler · Design preview</span>
          <div className="flex gap-4"><Link href="/privacy" className="hover:text-blue-700">Privacy draft</Link><Link href="/terms" className="hover:text-blue-700">Terms draft</Link><Link href="/security" className="hover:text-blue-700">Security</Link></div>
        </div>
      </footer>
    </main>
  );
}
