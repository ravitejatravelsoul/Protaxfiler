"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, Bell, ExternalLink, FileText, LayoutDashboard, LogIn, ShieldCheck } from "lucide-react";
import DynamicYear from "@/components/DynamicYear";
import SignOutButton from "@/components/SignOutButton";
import SecuritySettings from "@/components/SecuritySettings";
import DocumentCenter from "@/components/DocumentCenter";
import TaxQuestionnaire from "@/components/TaxQuestionnaire";
import StaffWorkflowPanel from "@/components/StaffWorkflowPanel";
import FilingReview from "@/components/FilingReview";
import InvoiceCenter from "@/components/InvoiceCenter";
import NotificationCenter from "@/components/NotificationCenter";
import SupportCenter from "@/components/SupportCenter";
import AdminOperationsPanel from "@/components/AdminOperationsPanel";
import AdminCustomerPanel from "@/components/AdminCustomerPanel";
import AdminStaffPanel from "@/components/AdminStaffPanel";
import MessageCenter from "@/components/MessageCenter";
import AdminReports from "@/components/pg/AdminReports";
import AuditViewer from "@/components/pg/AuditViewer";
import BillingPanel from "@/components/pg/BillingPanel";
import ContentAdminPanel from "@/components/pg/ContentAdminPanel";
import CrmPanel from "@/components/pg/CrmPanel";
import MfaRecoveryPanel from "@/components/pg/MfaRecoveryPanel";
import PublicContent from "@/components/pg/PublicContent";
import ReferralAdminPanel from "@/components/pg/ReferralAdminPanel";
import ReferralPanel from "@/components/pg/ReferralPanel";
import ProfileForm from "@/components/ProfileForm";
import type { UserRole } from "@/lib/auth";
import {
  adminNavigation,
  customerNavigation,
  postgresCopy,
  postgresOnlyPages,
  publicNavigation,
  staffNavigation,
  type DemoPageContent,
} from "@/lib/demo-pages";

type PortalPreviewProps = {
  slug: string;
  page: DemoPageContent;
  actorRole?: UserRole;
  messageFilings?: Array<{ id: string; tax_year: number; filing_type: string }>;
  postgres?: boolean;
};

type SavedAction = { action: string; label: string; data: Record<string, string> };
type SavedItem = { title: string; body: string; status?: string; actions?: SavedAction[] };

async function fetchSavedItems(resource: string): Promise<SavedItem[]> {
  const response = await fetch(`/api/workflows?resource=${resource}`, { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Could not load saved records.");
  if (resource === "profile" && result.profile?.data_json) {
    const profile = JSON.parse(result.profile.data_json) as Record<string, unknown>;
    return Object.entries(profile).map(([key, value]) => ({
      title: key.replace(/[A-Z]/g, (letter) => ` ${letter}`).replace(/^./, (letter) => letter.toUpperCase()),
      body: String(value),
    }));
  }
  if (resource === "filings") {
    return (result.filings ?? []).map((item: { id: string; tax_year: number; filing_type: string; filing_scope: string; status: string }) => ({
      title: `${item.tax_year} ${item.filing_type}`,
      body: `${item.filing_scope} · Filing ID ${item.id}`,
      status: item.status,
    }));
  }
  if (resource === "messages") {
    return (result.messages ?? []).map((item: { id: string; sender_name: string; body: string; created_at: string }) => ({
      title: `${item.sender_name} · ${new Date(item.created_at).toLocaleString()}`,
      body: item.body,
      status: "Saved locally",
    }));
  }
  if (resource === "support") {
    return (result.supportRequests ?? []).map((item: { subject: string; body: string; status: string }) => ({
      title: item.subject,
      body: item.body,
      status: item.status,
    }));
  }
  if (resource === "leads") {
    return (result.leads ?? []).map((item: { id: string; name: string; email: string; service: string; note: string; status: string; assigned_staff_id: string | null; appointment_at: string | null; appointment_timezone: string | null }) => ({
      title: `${item.name} · ${item.email}`,
      body: `${item.service} · ${item.note} · Assigned staff: ${item.assigned_staff_id ?? "Unassigned"} · Appointment: ${item.appointment_at ? `${item.appointment_at} ${item.appointment_timezone ?? ""}` : "Not scheduled"} · Lead ID: ${item.id}`,
      status: item.status,
    }));
  }
  if (resource === "referrals") {
    const items: SavedItem[] = result.referralCode ? [{ title: "Your referral code", body: result.referralCode, status: "Share only with people you know" }] : [];
    items.push(...(result.referrals ?? []).map((item: { referred_name: string | null; status: string; id: string; created_at: string }) => ({
      title: item.referred_name ?? "Referred sign-up",
      body: `Referral ID ${item.id} · ${new Date(item.created_at).toLocaleDateString()}`,
      status: item.status,
    })));
    items.push({ title: "Available local referral balance", body: "Ledger value only. It is not cash, a payment method, or a tax credit.", status: `$${Number(result.balance ?? 0).toFixed(2)}` });
    items.push(...(result.ledger ?? []).map((item: { id: string; entry_type: string; amount: number; note: string; created_at: string; redeemed: number }) => ({
      title: `Ledger ${item.entry_type}`,
      body: `${item.note} · ${new Date(item.created_at).toLocaleDateString()}`,
      status: `${item.entry_type === "redemption" || item.entry_type === "reversal" ? "−" : ""}$${Number(item.amount).toFixed(2)} local ledger`,
      actions: item.entry_type === "credit" && !item.redeemed
        ? [{ action: "referral.redeem", label: "Redeem local credit", data: { creditId: item.id } }]
        : [],
    })));
    return items;
  }
  if (resource === "referral-admin") {
    const campaigns: SavedItem[] = (result.campaigns ?? []).map((item: { id: string; name: string; enabled: number; reward_type: string; reward_value: number }) => ({
      title: `${item.name} · Campaign ${item.id}`,
      body: `${item.reward_type} reward: ${item.reward_value} · ${item.enabled ? "Enabled" : "Disabled"}`,
      status: item.enabled ? "Enabled" : "Disabled",
    }));
    const referrals: SavedItem[] = (result.referrals ?? []).map((item: { id: string; status: string; referrer_name: string; referred_name: string | null; campaign_name: string }) => ({
      title: `${item.referrer_name} referred ${item.referred_name ?? "new customer"}`,
      body: `${item.campaign_name} · Referral ID ${item.id}`,
      status: item.status,
      actions: item.status === "pending"
        ? [{ action: "referral.update", label: "Qualify", data: { id: item.id, status: "qualified" } }, { action: "referral.update", label: "Reject", data: { id: item.id, status: "rejected" } }]
        : item.status === "qualified" ? [{ action: "referral.approve", label: "Approve local credit", data: { id: item.id } }] : [],
    }));
    return [...campaigns, ...referrals];
  }
  return [];
}

export default function PortalPreview({ slug, page: preview, actorRole, messageFilings = [], postgres = false }: PortalPreviewProps) {
  const page = postgres ? { ...preview, ...postgresCopy[slug] } : preview;
  // PostgreSQL mode gives these pages their own panels in place of the generic form and list.
  const ownPanel = postgres && ["leads", "referrals", "referral-admin", "content"].includes(slug);
  const hideCards = postgres && (page.group === "staff" || page.group === "admin" || ["services", "faq", "help"].includes(slug));
  const [confirmation, setConfirmation] = useState("");
  const [actionStatus, setActionStatus] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [savedItems, setSavedItems] = useState<SavedItem[] | null>(null);
  const [loadError, setLoadError] = useState("");
  // PostgreSQL conversations are per application and replace the generic message form.
  const conversations = postgres && slug === "messages" && actorRole === "customer";
  const recordResource = conversations || ownPanel ? null : slug === "profile" ? "profile"
    : slug === "filings" || slug === "new-filing" ? "filings"
      : slug === "messages" ? "messages"
        : slug === "help" ? null
          : slug === "leads" ? "leads"
            : slug === "referrals" ? "referrals"
              : slug === "referral-admin" ? "referral-admin" : null;
  const allNavigation = page.group === "customer"
    ? customerNavigation
    : page.group === "staff"
      ? staffNavigation
      : page.group === "admin"
        ? adminNavigation
        : publicNavigation;
  const navigation = allNavigation.filter((item) => postgres || !postgresOnlyPages.includes(item.href.slice(1)));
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
  const portalHome = actorRole === "customer" ? "/dashboard"
    : actorRole === "tax_preparer" || actorRole === "tax_reviewer" ? "/workspace"
      : actorRole === "administrator" || actorRole === "super_administrator" ? "/admin" : "/login";
  const workspaceTitle = page.group === "customer" ? "Customer workspace"
    : page.group === "staff" ? "Tax professional workspace"
      : page.group === "admin" ? "Administrator workspace" : "Public information";
  const workspaceDescription = page.group === "customer"
    ? "Your local tax-year applications, documents, and support records."
    : page.group === "staff"
      ? "Assigned application work and review tasks for this role."
      : page.group === "admin"
        ? "Local staff assignment, CRM, and referral administration."
        : "Explore the Protaxfiler local workflow preview.";

  const workflowAction: Record<string, string> = {
    contact: "lead.create",
    profile: "profile.update",
    "new-filing": "filing.create",
    questionnaire: "questionnaire.save",
    messages: "message.create",
    help: "support.create",
    documents: "document.upload",
    leads: "lead.update",
    "referral-admin": "referral.campaign.create",
  };

  useEffect(() => {
    if (!recordResource) return;
    let cancelled = false;
    fetchSavedItems(recordResource).then((items) => {
      if (!cancelled) {
        setSavedItems(items);
        setLoadError("");
      }
    }).catch((error: unknown) => {
      if (!cancelled) setLoadError(error instanceof Error ? error.message : "Could not load saved records.");
    });
    return () => { cancelled = true; };
  }, [recordResource]);

  async function handleSavedAction(savedAction: SavedAction) {
    setConfirmation("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(savedAction),
      });
      const result = await response.json();
      setConfirmation(result.message ?? result.error ?? "The request could not be completed.");
      if (response.ok && recordResource) setSavedItems(await fetchSavedItems(recordResource));
    } catch {
      setConfirmation("Could not reach the local server. Please try again.");
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const action = workflowAction[slug];
    if (!action) {
      setConfirmation("This screen is a visual preview; this action is not connected or saved.");
      return;
    }

    setSubmitting(true);
    setConfirmation("");
    const form = new FormData(event.currentTarget);
    const data: Record<string, unknown> = {};
    if (action === "questionnaire.save") {
      for (const [key, value] of form.entries()) data[key] = value;
      data.answers = {
        filingStatus: data.filingStatus,
        incomeSources: data.incomeSources,
        notes: data.notes,
      };
    } else {
      for (const [key, value] of form.entries()) {
        if (typeof value === "string") data[key] = value;
      }
    }

    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, data }),
      });
      const result = await response.json();
      setConfirmation(result.message ?? result.error ?? "The request could not be completed.");
      if (response.ok && recordResource) setSavedItems(await fetchSavedItems(recordResource));
    } catch {
      setConfirmation("Could not reach the local server. Please try again.");
    } finally {
      setSubmitting(false);
    }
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
            <span className="hidden rounded-full bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-800 sm:inline-flex">LOCAL DEMO</span>
            {actorRole
              ? <><Link href="/notifications" aria-label="Notifications" className="grid h-10 w-10 place-items-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"><Bell size={17} /></Link><Link href={portalHome} className="inline-flex items-center gap-2 rounded-lg bg-[#2563eb] px-3 py-2 text-sm font-semibold text-white hover:bg-[#1d4ed8]"><LayoutDashboard size={16} /> Portal</Link><SignOutButton /></>
              : <Link href="/login" className="inline-flex items-center gap-2 rounded-lg bg-[#2563eb] px-3 py-2 text-sm font-semibold text-white hover:bg-[#1d4ed8]"><LogIn size={16} /> Demo sign in</Link>}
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

          {slug === "account-settings" && actorRole && <SecuritySettings />}
          {conversations && <MessageCenter />}
          {slug === "documents" && actorRole === "customer" && <DocumentCenter />}
          {slug === "questionnaire" && actorRole === "customer" && <TaxQuestionnaire />}
          {slug === "filing-review" && actorRole === "customer" && <FilingReview />}
          {slug === "payments" && actorRole === "customer" && (postgres ? <BillingPanel admin={false} /> : <InvoiceCenter />)}
          {postgres && slug === "billing" && actorRole && <BillingPanel admin />}
          {postgres && slug === "referrals" && actorRole === "customer" && <ReferralPanel />}
          {postgres && slug === "referral-admin" && actorRole && <ReferralAdminPanel />}
          {postgres && slug === "leads" && actorRole && <CrmPanel />}
          {postgres && slug === "content" && actorRole && <ContentAdminPanel />}
          {postgres && slug === "mfa-recovery" && actorRole && <MfaRecoveryPanel />}
          {postgres && (slug === "services" || slug === "faq" || slug === "contact") && <PublicContent show={slug === "services" ? "service" : slug} />}
          {slug === "notifications" && actorRole && <NotificationCenter />}
          {(slug === "help" || slug === "support" || slug === "support-queue") && actorRole && <SupportCenter role={actorRole} />}
          {slug === "admin" && actorRole && <AdminOperationsPanel view="dashboard" billingHref={postgres ? "/billing" : "/reports"} />}
          {slug === "reports" && actorRole && (postgres ? <AdminReports /> : <AdminOperationsPanel view="reports" />)}
          {slug === "audit" && actorRole && (postgres ? <AuditViewer /> : <AdminOperationsPanel view="audit" />)}
          {slug === "customers" && actorRole && <AdminCustomerPanel details={postgres} />}
          {slug === "staff" && actorRole && <AdminStaffPanel actorRole={actorRole} />}
          {(slug === "admin" || (page.group === "staff" && slug !== "support-queue")) && actorRole && <StaffWorkflowPanel role={actorRole} />}

          {recordResource && (
            <section className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6" aria-live="polite">
              <h2 className="font-bold text-[#102a43]">Saved local records</h2>
              {loadError ? <p role="alert" className="mt-3 text-sm text-red-700">{loadError}</p>
                : savedItems === null ? <p className="mt-3 text-sm text-slate-500">Loading saved records…</p>
                  : savedItems.length === 0 ? <p className="mt-3 text-sm text-slate-500">No saved records yet.</p>
                    : <ul className="mt-4 space-y-3">{savedItems.map((item, index) => <li key={`${item.title}-${index}`} className="rounded-lg border border-slate-100 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-slate-800">{item.title}</h3>{item.status && <span className="text-xs font-semibold text-blue-800">{item.status}</span>}</div><p className="mt-1 break-words text-sm leading-6 text-slate-600">{item.body}</p>{item.actions && item.actions.length > 0 && <div className="mt-3 flex flex-wrap gap-2">{item.actions.map((action) => <button key={`${action.action}-${action.label}`} type="button" onClick={() => void handleSavedAction(action)} className="rounded-lg border border-blue-200 px-3 py-1.5 text-sm font-semibold text-blue-800 hover:bg-blue-50">{action.label}</button>)}</div>}</li>)}</ul>}
            </section>
          )}

          {slug === "profile" && actorRole === "customer" && <ProfileForm onSaved={() => void fetchSavedItems("profile").then(setSavedItems)} />}
          {page.fields && !conversations && !ownPanel && slug !== "profile" && slug !== "documents" && slug !== "questionnaire" && slug !== "help" && (
            <form onSubmit={handleSubmit} className="mt-7 rounded-xl border border-slate-200 bg-white p-5 md:p-6">
              <h2 className="font-bold text-[#102a43]">{slug === "documents" ? "Document upload unavailable" : slug === "messages" ? "Write a secure message" : page.submitLabel ?? "Demo form"}</h2>
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                {postgres && slug === "contact" && (
                  // Left empty by people; automated form fillers tend to complete it.
                  <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
                )}
                {slug === "messages" && (
                  <label className="block text-sm font-semibold text-slate-700 sm:col-span-2">
                    Filing
                    <select name="filingId" required disabled={messageFilings.length === 0} defaultValue={messageFilings[0]?.id ?? ""} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal disabled:bg-slate-100">
                      <option value="" disabled>{messageFilings.length ? "Select a filing with an assigned professional" : "No filing has an assigned professional yet"}</option>
                      {messageFilings.map((filing) => <option key={filing.id} value={filing.id}>{filing.tax_year} {filing.filing_type}</option>)}
                    </select>
                  </label>
                )}
                {slug === "referral-admin" && (
                  <label className="flex items-center gap-3 text-sm font-semibold text-slate-700 sm:col-span-2">
                    <input name="enabled" type="checkbox" value="true" defaultChecked />
                    Enable this local demo campaign
                  </label>
                )}
                {page.fields.map((field) => (
                  <label key={field} className="block text-sm font-semibold text-slate-700">
                    {field}
                    {field.toLowerCase().includes("message") || field.toLowerCase().includes("notes") || field.toLowerCase().includes("internal note") || field.toLowerCase().includes("help") || field.toLowerCase().includes("sources") || field.toLowerCase().includes("terms") ? (
                      <textarea name={field.toLowerCase().includes("help") ? "message" : field.toLowerCase().includes("internal note") || field.toLowerCase().includes("notes") ? "internalNote" : field.toLowerCase().includes("sources") ? "incomeSources" : field.toLowerCase().includes("terms") ? "terms" : "message"} rows={3} maxLength={field.toLowerCase().includes("internal note") ? 2000 : 4000} className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal" placeholder={workflowAction[slug] ? "Use fictional demo data only" : "Preview only"} />
                    ) : field.toLowerCase().includes("file") ? (
                      <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-normal text-amber-900">File transfer is disabled; private storage and malware scanning are not configured.</p>
                    ) : field.toLowerCase().includes("tax year") ? (
                      <select name="taxYear" defaultValue="2026" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option>2026</option><option>2025</option><option>2024</option><option>2023</option><option>2022</option>
                      </select>
                    ) : field.toLowerCase().includes("filing type") ? (
                      <select name="filingType" defaultValue="" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option value="" disabled>Select a filing type</option><option>Original return</option><option>Amended return</option><option>Prior-year return</option>
                      </select>
                    ) : field.toLowerCase().includes("federal or state") ? (
                      <select name="filingScope" defaultValue="" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option value="" disabled>Select return scope</option><option>Federal</option><option>State</option><option>Federal and state</option>
                      </select>
                    ) : field.toLowerCase().includes("filing status") ? (
                      <select name="filingStatus" defaultValue="" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option value="" disabled>Select status</option><option>Single</option><option>Married filing jointly</option><option>Married filing separately</option><option>Head of household</option><option>Qualifying surviving spouse</option>
                      </select>
                    ) : field.toLowerCase().includes("status") ? (
                      <select name="status" defaultValue="" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option value="" disabled>Select status</option><option>New</option><option>Contacted</option><option>Qualified</option><option>Closed</option>
                      </select>
                    ) : field.toLowerCase().includes("reward type") ? (
                      <select name="rewardType" defaultValue="fixed" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal"><option value="fixed">Fixed amount</option><option value="percentage">Percentage of paid invoice</option></select>
                    ) : field.toLowerCase().includes("qualifying event") ? (
                      <select name="qualifyingEvent" defaultValue="application_completed" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal"><option value="application_completed">Application completed</option><option value="invoice_paid">Invoice paid</option></select>
                    ) : field.toLowerCase().includes("date and time") ? (
                      <input name="appointmentAt" type="datetime-local" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal"/>
                    ) : field.toLowerCase().includes("reward value") || field.toLowerCase().includes("maximum rewards") ? (
                      <input name={field.toLowerCase().includes("reward value") ? "rewardValue" : "maxRewards"} type="number" min={field.toLowerCase().includes("reward value") ? "0.01" : "1"} step={field.toLowerCase().includes("reward value") ? "0.01" : "1"} required={field.toLowerCase().includes("reward value")} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal"/>
                    ) : field.toLowerCase().includes("document category") ? (
                      <select name="category" defaultValue="" className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
                        <option value="" disabled>Select category</option><option>W-2</option><option>1099</option><option>1098</option><option>Prior-year return</option><option>Other supporting document</option>
                      </select>
                    ) : (
                      <input
                        name={field.toLowerCase().includes("first name") ? "firstName" : field.toLowerCase().includes("last name") ? "lastName" : field.toLowerCase().includes("email") ? (slug === "leads" ? "staffEmail" : "email") : field.toLowerCase().includes("phone") ? "phone" : field.toLowerCase().includes("occupation") ? "occupation" : field.toLowerCase().includes("street address") ? "address" : field.toLowerCase().includes("postal code") ? "postalCode" : field.toLowerCase() === "city" ? "city" : field.toLowerCase() === "state" ? "state" : field.toLowerCase().includes("your name") ? "name" : field.toLowerCase().includes("lead id") || field.toLowerCase().includes("referral id") ? "id" : field.toLowerCase().includes("time zone") ? "timezone" : field.toLowerCase().includes("subject") ? "subject" : field.toLowerCase().includes("campaign name") ? "name" : "value"}
                        type={field.toLowerCase().includes("email") ? "email" : field.toLowerCase().includes("phone") ? "tel" : "text"}
                        maxLength={field.toLowerCase().includes("email") ? 254 : 160}
                        required={!field.toLowerCase().includes("phone") && !field.toLowerCase().includes("occupation") && !field.toLowerCase().includes("address") && !["city", "state"].includes(field.toLowerCase()) && !field.toLowerCase().includes("postal code") && !field.toLowerCase().includes("internal note") && !field.toLowerCase().includes("assign staff") && !field.toLowerCase().includes("time zone")}
                        className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal"
                        placeholder={workflowAction[slug] ? "Fictional demo data only" : "Preview only"}
                      />
                    )}
                  </label>
                ))}
              </div>
              <button disabled={submitting || slug === "documents" || (slug === "messages" && messageFilings.length === 0)} type="submit" className="mt-5 rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1d4ed8] disabled:cursor-not-allowed disabled:opacity-60">
                {submitting ? "Saving…" : page.submitLabel ?? "Preview action"}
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

          {page.cards.length > 0 && !hideCards && !["admin", "reports", "audit", "support", "support-queue", "notifications", "customers", "staff"].includes(slug) && (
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
            <div><h2 className="font-bold text-[#102a43]">{workspaceTitle}</h2><p className="text-xs text-slate-500">Quick navigation</p></div>
          </div>
          <p className="mt-4 text-sm leading-6 text-slate-600">{workspaceDescription}</p>
          <div className="mt-5 space-y-2">
            {actorRole === "customer" && <Link href="/dashboard" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"><LayoutDashboard size={16} /> Customer portal</Link>}
            {(actorRole === "tax_preparer" || actorRole === "tax_reviewer") && <Link href="/workspace" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"><FileText size={16} /> Staff workspace</Link>}
            {(actorRole === "administrator" || actorRole === "super_administrator") && <Link href="/admin" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"><ShieldCheck size={16} /> Admin overview</Link>}
            {actorRole && actorRole !== "customer" && <Link href="/mfa-setup" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"><ShieldCheck size={16} /> Authenticator security</Link>}
            <Link href="/security" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"><ShieldCheck size={16} /> Demo security notes</Link>
          </div>
          <p className="mt-5 border-t border-slate-100 pt-4 text-xs leading-5 text-slate-500">Local demo only. Never enter real tax data; uploads are synthetic, scanned, and not production-approved.</p>
        </aside>
      </div>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap justify-between gap-3 px-5 py-6 text-xs text-slate-500">
          <div><p>© <DynamicYear /> Protaxfiler · Local demo</p><p className="mt-1">CEO: Boddu Naga Malleswara Rao</p><p>Developer: Raviteja Vemulapelli</p></div>
          <div className="flex gap-4"><Link href="/privacy" className="hover:text-blue-700">Privacy draft</Link><Link href="/terms" className="hover:text-blue-700">Terms draft</Link><Link href="/security" className="hover:text-blue-700">Security</Link></div>
        </div>
      </footer>
    </main>
  );
}
