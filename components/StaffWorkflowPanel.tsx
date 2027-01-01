"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import MessageCenter from "@/components/MessageCenter";
import Pager, { SearchBox, type PageInfo } from "@/components/Pager";
import { Card, Facts, Field, Loading, TabPanel, Tabs } from "@/components/portal/ui";
import { Empty, StatusBadge } from "@/components/portal/widgets";
import { HistoryPanel, IncomePanel, QuestionnairePanel, TaxpayerPanel } from "@/components/staff/CasePanels";
import { area, danger, Feedback, input, label, primary, secondary } from "@/components/pg/shared";
import { formatTime } from "@/lib/format-time";
import type { UserRole } from "@/lib/auth";
import { useHydrated } from "@/lib/use-hydrated";

type FilingSummary = {
  id: string;
  customer_id: string;
  customer_name: string;
  tax_year: number;
  filing_type: string;
  status: string;
  assigned_preparer_id: string | null;
  assigned_reviewer_id: string | null;
  unread?: number;
};
type ReviewRow = { id: string; version_number: number; stage: string; decision: string; note: string; created_at: string };
type DocumentRow = { id: string; category: string; safe_name: string; status: string; review_note: string | null; version_number: number; mime_type: string };
type TaskRow = { id: string; application_id: string; title: string; details: string; status: string; tax_year: number };
type ApplicationDetails = { id: string; customer_id: string; customer_name: string; customer_email: string; tax_year: number; filing_type: string; filing_scope?: string; submitted_at?: string | null; status: string; questionnaire_json: string; taxpayer_json?: string; assigned_reviewer_id: string | null };
type HistoryRow = { event_type: string; from_status: string | null; to_status: string | null; details_json: string; created_at: string };
type ExternalMilestone = { id: string; milestone: string; occurred_on: string; authorization_source: string; external_reference: string; internal_note: string; recorded_at: string };
type RequestRow = { id: string; category: string; instructions: string; status: string; cancel_reason: string | null };
type HouseholdRow = { member_type: string; first_name: string; last_name: string; relationship: string; details_json: string };

const stages = ["Draft", "Submitted", "In Preparation", "Awaiting Customer Documents", "Ready for Quality Review", "In Quality Review", "Needs Preparation Changes", "Ready for Customer Review", "Customer Acknowledged Review", "On Hold", "Cancelled", "Completed"];

const tabIds = ["overview", "taxpayer", "questionnaire", "income", "documents", "requests", "return", "messages", "tasks"];
const requestCategories = ["W-2", "1099", "1098", "Mortgage interest", "Charitable contributions", "Other supporting document"];
// Changing to one of these stops work on the case, so it is confirmed first.
const confirmedStatuses = ["On Hold", "Cancelled", "Completed"];

/** Empties a field after a save, unless something new was typed while it was running. */
const clearSent = (set: (update: (current: string) => string) => void, sent: string) => set((current) => current === sent ? "" : current);

export default function StaffWorkflowPanel({ role, initialTab = "overview" }: { role: UserRole; initialTab?: string }) {
  const [tab, setTab] = useState(initialTab);
  const [messagesFor, setMessagesFor] = useState("");
  const [queueLoaded, setQueueLoaded] = useState(false);
  const isAdmin = role === "administrator" || role === "super_administrator";
  const [applications, setApplications] = useState<FilingSummary[]>([]);
  const [applicationId, setApplicationId] = useState("");
  const [queuePage, setQueuePage] = useState(1);
  const [queueSearch, setQueueSearch] = useState("");
  const [queueStatus, setQueueStatus] = useState("");
  const [queueSort, setQueueSort] = useState("updated:desc");
  const ready = useHydrated();
  const [queueInfo, setQueueInfo] = useState<PageInfo | null>(null);
  const [application, setApplication] = useState<ApplicationDetails | null>(null);
  const [household, setHousehold] = useState<HouseholdRow[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [externalMilestones, setExternalMilestones] = useState<ExternalMilestone[]>([]);
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [note, setNote] = useState("");
  const [requestCategory, setRequestCategory] = useState("W-2");
  const [requestInstructions, setRequestInstructions] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDetails, setTaskDetails] = useState("");
  const [preparerEmail, setPreparerEmail] = useState("");
  const [reviewerEmail, setReviewerEmail] = useState("");
  const [invoiceAmount, setInvoiceAmount] = useState("");
  const [invoiceDescription, setInvoiceDescription] = useState("Local demo preparation service");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  // PostgreSQL mode: the server decides which status changes are allowed, and invoices are not migrated.
  const [postgres, setPostgres] = useState(false);
  const [allowedTransitions, setAllowedTransitions] = useState<string[]>([]);
  const [reviews, setReviews] = useState<ReviewRow[]>([]);
  const [reason, setReason] = useState("");
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [cancelReason, setCancelReason] = useState("");
  const [reopenReason, setReopenReason] = useState("");
  const [checklistVerified, setChecklistVerified] = useState(false);
  const [externalMilestone, setExternalMilestone] = useState("authorization_recorded");
  const [externalDate, setExternalDate] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });
  const [authorizationSource, setAuthorizationSource] = useState("signed_form_received");
  const [externalReference, setExternalReference] = useState("");
  const [externalNote, setExternalNote] = useState("");

  const fetchQueue = useCallback(async (include: string) => {
    const [sort, dir] = queueSort.split(":");
    const parameters = new URLSearchParams({ resource: "queue", page: String(queuePage), q: queueSearch, status: queueStatus, sort, dir, include });
    const response = await fetch(`/api/workflows?${parameters}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load assigned applications.");
    return { rows: (result.applications ?? []) as FilingSummary[], info: (result.pagination ?? null) as PageInfo | null };
  }, [queuePage, queueSearch, queueStatus, queueSort]);

  const loadQueue = useCallback(async () => {
    const { rows, info } = await fetchQueue(applicationId);
    setApplications(rows);
    setQueueInfo(info);
    if (!rows.some((item) => item.id === applicationId)) setApplicationId(rows[0]?.id ?? "");
  }, [applicationId, fetchQueue]);

  const loadSelected = useCallback(async () => {
    if (!applicationId) {
      setApplication(null);
      setDocuments([]);
      setExternalMilestones([]);
      return;
    }
    const [detailResponse, documentResponse, taskResponse] = await Promise.all([
      fetch(`/api/workflows?resource=application&applicationId=${encodeURIComponent(applicationId)}`, { cache: "no-store" }),
      fetch(`/api/workflows?resource=documents&applicationId=${encodeURIComponent(applicationId)}`, { cache: "no-store" }),
      fetch(`/api/workflows?resource=tasks&applicationId=${encodeURIComponent(applicationId)}`, { cache: "no-store" }),
    ]);
    const [detail, documentData, taskData] = await Promise.all([detailResponse.json(), documentResponse.json(), taskResponse.json()]);
    if (!detailResponse.ok) throw new Error(detail.error ?? "Could not load selected application.");
    if (!documentResponse.ok) throw new Error(documentData.error ?? "Could not load document review.");
    if (!taskResponse.ok) throw new Error(taskData.error ?? "Could not load preparation tasks.");
    setPostgres(documentData.postgres === true);
    setAllowedTransitions(detail.allowedTransitions ?? []);
    setReviews(documentData.reviews ?? []);
    setRequests(documentData.requests ?? []);
    setApplication(detail.application ?? null);
    setHousehold(detail.household ?? []);
    setHistory(detail.events ?? []);
    setExternalMilestones(detail.externalMilestones ?? []);
    setDocuments(documentData.documents ?? []);
    setTasks(taskData.tasks ?? []);
  }, [applicationId]);

  useEffect(() => {
    // Summary figures link here with a stage already chosen.
    const parameters = new URLSearchParams(window.location.search);
    const linked = parameters.get("status");
    const linkedTab = parameters.get("tab") ?? "";
    if (linked) void Promise.resolve().then(() => setQueueStatus(linked));
    if (tabIds.includes(linkedTab)) void Promise.resolve().then(() => setTab(linkedTab));
  }, []);

  useEffect(() => {
    let active = true;
    // Reports and the customer directory link straight to one filing.
    const linked = new URLSearchParams(window.location.search).get("applicationId") ?? "";
    const include = queuePage === 1 && !queueSearch && !queueStatus ? linked : "";
    fetchQueue(include).then(({ rows, info }) => {
      if (!active) return;
      setApplications(rows);
      setQueueInfo(info);
      setApplicationId(rows.find((item) => item.id === include)?.id ?? rows[0]?.id ?? "");
      setQueueLoaded(true);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load the queue.");
    });
    return () => { active = false; };
  }, [fetchQueue, queuePage, queueSearch, queueStatus]);

  useEffect(() => {
    if (!applicationId) return;
    let active = true;
    Promise.all([
      fetch(`/api/workflows?resource=application&applicationId=${encodeURIComponent(applicationId)}`, { cache: "no-store" }),
      fetch(`/api/workflows?resource=documents&applicationId=${encodeURIComponent(applicationId)}`, { cache: "no-store" }),
      fetch(`/api/workflows?resource=tasks&applicationId=${encodeURIComponent(applicationId)}`, { cache: "no-store" }),
    ]).then(async ([detailResponse, documentResponse, taskResponse]) => {
      const [detail, documentData, taskData] = await Promise.all([detailResponse.json(), documentResponse.json(), taskResponse.json()]);
      if (!detailResponse.ok) throw new Error(detail.error ?? "Could not load selected application.");
      if (!documentResponse.ok) throw new Error(documentData.error ?? "Could not load document review.");
      if (!taskResponse.ok) throw new Error(taskData.error ?? "Could not load preparation tasks.");
      if (!active) return;
      setPostgres(documentData.postgres === true);
      setAllowedTransitions(detail.allowedTransitions ?? []);
      setReviews(documentData.reviews ?? []);
      setRequests(documentData.requests ?? []);
      setChecklistVerified(false);
      setApplication(detail.application ?? null);
      setHousehold(detail.household ?? []);
      setHistory(detail.events ?? []);
      setExternalMilestones(detail.externalMilestones ?? []);
      setDocuments(documentData.documents ?? []);
      setTasks(taskData.tasks ?? []);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load the application.");
    });
    return () => { active = false; };
  }, [applicationId]);

  async function post(action: string, data: Record<string, string>) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, data }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Workflow action failed.");
      setMessage(result.message ?? "Workflow action saved.");
      await Promise.all([loadQueue(), loadSelected()]);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Workflow action failed.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function uploadPreparedReturn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!applicationId) return;
    setBusy(true);
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    form.set("applicationId", applicationId);
    form.set("category", "Prepared return");
    try {
      const response = await fetch("/api/documents", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Prepared return upload failed.");
      setMessage("Prepared return scanned and queued for independent review; it is not filed with a tax authority.");
      await loadSelected();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Prepared return upload failed; the file was not confirmed as saved.");
    } finally {
      setBusy(false);
    }
  }

  // The SQLite demo returns the whole queue, so filtering and sorting happen here; PostgreSQL does both on the server.
  const [sortKey, sortDir] = queueSort.split(":");
  const key = sortKey === "customer" ? "customer_name" : sortKey === "year" ? "tax_year" : sortKey === "status" ? "status" : null;
  const visible = queueInfo ? applications : applications
    .filter((item) => !queueStatus || item.status === queueStatus || item.id === applicationId)
    .sort((a, b) => key ? String(a[key]).localeCompare(String(b[key])) * (sortDir === "asc" ? 1 : -1) : 0);

  const canPrepare = !postgres || role === "tax_preparer" || isAdmin;
  const canUploadReturn = role === "tax_preparer" && (!postgres || ["In Preparation", "Needs Preparation Changes"].includes(application?.status ?? ""));
  const possibleStatuses = postgres
    ? allowedTransitions
    : role === "tax_preparer"
    ? application?.status === "Needs Preparation Changes"
      ? ["In Preparation"]
      : ["In Preparation", "Awaiting Customer Documents", "Ready for Quality Review"]
    : role === "tax_reviewer"
      ? application?.status === "Ready for Quality Review"
        ? ["In Quality Review"]
        : ["Needs Preparation Changes", "Ready for Customer Review"]
      : isAdmin
        ? ["In Preparation", "Awaiting Customer Documents", "Ready for Quality Review", "In Quality Review", "Needs Preparation Changes", "Ready for Customer Review"]
        : [];

  // Messages load only once their tab is opened, because showing them marks them read.
  if (tab === "messages" && applicationId && messagesFor !== applicationId) setMessagesFor(applicationId);

  const selected = applications.find((item) => item.id === applicationId);
  // Nothing from the previously selected case is shown, or actionable, while the next one loads.
  const current = application?.id === applicationId ? application : null;
  const supporting = documents.filter((item) => item.category !== "Prepared return");
  const returns = documents.filter((item) => item.category === "Prepared return");
  const pending = (list: DocumentRow[]) => list.filter((item) => item.status === "pending_review").length;
  const openRequests = requests.filter((item) => item.status === "open").length;
  const openTasks = tasks.filter((item) => item.status !== "completed").length;
  const tabs = [
    { id: "overview", label: "Overview" },
    { id: "taxpayer", label: "Personal & household" },
    { id: "questionnaire", label: "Questionnaire" },
    { id: "income", label: "Income & deductions" },
    { id: "documents", label: "Documents", count: pending(supporting) },
    { id: "requests", label: "Requests", count: openRequests },
    { id: "return", label: "Return & review", count: pending(returns) },
    { id: "messages", label: "Messages", count: selected?.unread },
    { id: "tasks", label: "Tasks & history", count: openTasks },
  ];

  const documentList = (list: DocumentRow[], empty: string) => !list.length ? <Empty>{empty}</Empty> : (
    <ul className="space-y-3">{list.map((document) => {
      const canReviewDocument = document.category === "Prepared return"
        ? role === "tax_reviewer" && current?.assigned_reviewer_id !== null && (!postgres || current?.status === "In Quality Review")
        : role === "tax_reviewer" || isAdmin || role === "tax_preparer";
      return (
        <li key={document.id} className="min-w-0 rounded-lg border border-navy/10 p-3">
          <div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold text-navy">{document.safe_name}</h3><StatusBadge status={document.status} /></div>
          <p className="mt-1 text-sm text-slate-600">{document.category} · Version {document.version_number}{document.review_note ? ` · ${document.review_note}` : ""}</p>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm font-semibold">
            <a href={`/api/documents/${document.id}`} className="text-brand-800 underline">Download<span className="sr-only"> {document.safe_name}</span></a>
            {document.mime_type.startsWith("image/") && <a href={`/api/documents/${document.id}?preview=1`} target="_blank" rel="noreferrer" className="text-brand-800 underline">Preview<span className="sr-only"> {document.safe_name}</span></a>}
            {document.status === "pending_review" && canReviewDocument && <span className="ml-auto flex gap-2">
              <button type="button" disabled={busy} onClick={() => void post("document.review", { documentId: document.id, decision: "approved", checklistVerified: String(checklistVerified) })} className={primary}>Approve</button>
              <button type="button" disabled={busy} onClick={() => void post("document.review", { documentId: document.id, decision: "rejected", note }).then((saved) => { if (saved) setNote(""); })} className={danger}>Reject</button>
            </span>}
          </div>
        </li>
      );
    })}</ul>
  );
  const noteField = (
    <label className={`${label} mt-4`}>{postgres ? "Review note (required to reject)" : "Review note (optional)"}
      <textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} rows={2} className={area} />
    </label>
  );

  return (
    <div className="mt-7 space-y-5">
      <Card title="Assigned tax applications" description={isAdmin ? "Every application, for assignment and oversight." : "Only your assigned preparer/reviewer applications are available here."}
        actions={<button type="button" onClick={() => void loadQueue()} className={secondary}>Refresh queue</button>}>
        {queueInfo && <SearchBox label="Find an application (customer or tax year)" onSearch={(value) => { setQueueSearch(value); setQueuePage(1); }} />}
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className={label}>Stage filter
            <select value={queueStatus} disabled={!ready} onChange={(event) => { setQueueStatus(event.target.value); setQueuePage(1); }} className={input}>
              <option value="">All stages</option>{stages.map((item) => <option key={item}>{item}</option>)}
            </select>
          </label>
          <label className={label}>Sort by
            <select value={queueSort} disabled={!ready} onChange={(event) => { setQueueSort(event.target.value); setQueuePage(1); }} className={input}>
              <option value="updated:desc">Recently updated</option><option value="customer:asc">Customer name</option><option value="year:desc">Tax year, newest</option><option value="status:asc">Stage</option>
            </select>
          </label>
          {visible.length > 0 && (
            <label className={`${label} sm:col-span-2`}>Application
              <select value={applicationId} onChange={(event) => setApplicationId(event.target.value)} className={input}>
                {visible.map((item) => <option key={item.id} value={item.id}>{item.tax_year} · {item.customer_name} · {item.status}{item.unread ? ` · ${item.unread} unread` : ""}</option>)}
              </select>
            </label>
          )}
        </div>
        {!visible.length && <div className="mt-3"><Empty>{!queueLoaded ? "Loading applications…" : queueStatus ? "No applications are at this stage." : "No applications are currently assigned to this workspace."}</Empty></div>}
        <Pager info={queueInfo} onPage={setQueuePage} label="Application" />
      </Card>

      <Feedback error={error} message={message} />
      {applicationId && !current && !error && <Loading>Loading the case…</Loading>}

      {current && (
        <>
          <section aria-label="Case summary" className="rounded-xl border-t-4 border-brand-600 bg-navy p-5 text-white">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="display text-2xl font-semibold">{current.customer_name} · {current.tax_year}</h2>
                <p className="mt-1 text-sm text-slate-200">{current.filing_type} · {current.customer_email}</p>
              </div>
              <StatusBadge status={current.status} />
            </div>
            <p className="mt-3 text-xs text-slate-300">Case reference <span className="font-mono">{current.id}</span></p>
          </section>

          {possibleStatuses.length > 0 && (
            <Card title="Workflow status" description="Only changes your role may make are offered.">
              <div className="flex flex-wrap gap-2">{possibleStatuses.map((status) => <button key={status} type="button" disabled={busy || status === current.status} onClick={() => {
                if (confirmedStatuses.includes(status) && !window.confirm(`Change this application to “${status}”?`)) return;
                void post("filing.status", { filingId: applicationId, status, reason }).then((saved) => { if (saved) setReason(""); });
              }} className={secondary}>{status}</button>)}</div>
              {postgres && <label className={`${label} mt-3`}>Reason (required to pause, cancel, request documents or reopen)<input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} className={input} /></label>}
            </Card>
          )}

          <Tabs label="Case sections" items={tabs} value={tab} onChange={setTab} idBase="case" />

          <TabPanel id="overview" value={tab} idBase="case">
            <Card title="Taxpayer overview">
              <Facts items={[
                { label: "Customer", value: current.customer_name },
                { label: "Email", value: current.customer_email },
                { label: "Tax year", value: String(current.tax_year) },
                { label: "Filing type", value: current.filing_type },
                { label: "Return scope", value: current.filing_scope },
                { label: "Submitted", value: current.submitted_at ? formatTime(current.submitted_at) : "Not yet submitted" },
                { label: "Preparer", value: selected?.assigned_preparer_id ? "Assigned" : "Not assigned" },
                { label: "Reviewer", value: selected?.assigned_reviewer_id ? "Assigned" : "Not assigned" },
              ]} />
            </Card>
            <Card title="Outstanding on this case">
              <ul className="divide-y divide-navy/5 text-sm">
                {([["documents", "Documents waiting for review", pending(supporting)], ["requests", "Open document requests", openRequests], ["return", "Return copies waiting for review", pending(returns)], ["tasks", "Unfinished preparation tasks", openTasks]] as const).map(([target, name, count]) => (
                  <li key={target} className="flex flex-wrap items-center justify-between gap-3 py-2"><span>{name}: <strong>{count}</strong></span><button type="button" onClick={() => setTab(target)} className="font-bold text-brand-800 underline">View<span className="sr-only"> {name.toLowerCase()}</span></button></li>
                ))}
              </ul>
            </Card>
            {isAdmin && (
              <Card title="Assign staff">
                <form onSubmit={(event) => { event.preventDefault(); void post("filing.assign", { filingId: applicationId, preparerEmail, reviewerEmail }); }}>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Preparer email"><input type="email" required value={preparerEmail} onChange={(event) => setPreparerEmail(event.target.value)} className={input} /></Field>
                    <Field label="Reviewer email (optional)"><input type="email" value={reviewerEmail} onChange={(event) => setReviewerEmail(event.target.value)} className={input} /></Field>
                  </div>
                  <button disabled={busy} className={`${primary} mt-3`}>Save assignment</button>
                </form>
              </Card>
            )}
            {postgres && isAdmin && <Card title="Billing"><p className="text-sm"><Link href="/billing" className="font-semibold text-brand-800 underline">Create or manage invoices for this customer</Link></p></Card>}
            {!postgres && isAdmin && (
              <Card title="Record a demo invoice" description="Ledger tracking only; this does not charge or collect payment.">
                <form onSubmit={(event) => { event.preventDefault(); void post("invoice.create", { customerId: current.customer_id, filingId: applicationId, description: invoiceDescription, amountCents: String(Math.round(Number(invoiceAmount) * 100)) }); }}>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Amount in dollars"><input value={invoiceAmount} onChange={(event) => setInvoiceAmount(event.target.value)} type="number" min="0" step="0.01" required className={input} /></Field>
                    <Field label="Description"><input value={invoiceDescription} onChange={(event) => setInvoiceDescription(event.target.value)} required maxLength={240} className={input} /></Field>
                  </div>
                  <button disabled={busy} className={`${secondary} mt-3`}>Save local invoice</button>
                </form>
              </Card>
            )}
          </TabPanel>

          <TabPanel id="taxpayer" value={tab} idBase="case"><TaxpayerPanel key={current.id} applicationId={current.id} taxYear={current.tax_year} postgres={postgres} taxpayerJson={current.taxpayer_json} household={household} /></TabPanel>
          <TabPanel id="questionnaire" value={tab} idBase="case"><QuestionnairePanel key={current.id} questionnaireJson={current.questionnaire_json} /></TabPanel>
          <TabPanel id="income" value={tab} idBase="case"><IncomePanel questionnaireJson={current.questionnaire_json} documents={documents} /></TabPanel>

          <TabPanel id="documents" value={tab} idBase="case">
            <Card title="Scanned documents" description="Customer files that passed malware scanning.">
              {documentList(supporting, "No documents are attached to this filing.")}
              {noteField}
            </Card>
          </TabPanel>

          <TabPanel id="requests" value={tab} idBase="case">
            <Card title="Request additional document">
              <form onSubmit={(event) => { event.preventDefault(); void post("document.request", { filingId: applicationId, category: requestCategory, instructions: requestInstructions }).then((saved) => { if (saved) clearSent(setRequestInstructions, requestInstructions); }); }}>
                <Field label="Category"><select value={requestCategory} onChange={(event) => setRequestCategory(event.target.value)} className={input}>{requestCategories.map((item) => <option key={item}>{item}</option>)}</select></Field>
                <Field label="Instructions" className="mt-3"><textarea value={requestInstructions} onChange={(event) => setRequestInstructions(event.target.value)} required maxLength={1000} rows={3} className={area} /></Field>
                <button disabled={busy} className={`${primary} mt-3`}>Save document request</button>
              </form>
            </Card>
            <Card title="Document requests" label="Document requests">
              {!requests.length ? <Empty>No documents have been requested on this case.</Empty> : <>
                {postgres && openRequests > 0 && <label className={`${label} mb-3`}>Cancellation reason (shown to the customer)<input value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} maxLength={1000} className={input} /></label>}
                <ul className="space-y-2">{requests.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-navy/10 p-3 text-sm">
                    <span className="min-w-0"><strong>{item.category}</strong> · {item.instructions}{item.cancel_reason ? ` · ${item.cancel_reason}` : ""} <StatusBadge status={item.status} /></span>
                    {postgres && item.status === "open" && <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Cancel the ${item.category} request? The customer will see your reason.`)) void post("document.request-cancel", { requestId: item.id, reason: cancelReason }).then((saved) => { if (saved) setCancelReason(""); }); }} className={danger}>Cancel request</button>}
                  </li>
                ))}</ul>
              </>}
            </Card>
          </TabPanel>

          <TabPanel id="return" value={tab} idBase="case">
            <Card title="Prepared return copies" description="Each version needs an independent quality review before the customer can see it.">
              {documentList(returns, "No prepared return has been uploaded.")}
              {postgres && role === "tax_reviewer" && current.status === "In Quality Review" && <label className="mt-4 flex items-start gap-2 rounded-lg bg-mint/50 p-3 text-sm text-slate-800"><input type="checkbox" checked={checklistVerified} onChange={(event) => setChecklistVerified(event.target.checked)} className="mt-1" />I verified the customer documents and the completed preparation checklist against this return version.</label>}
              {role === "tax_reviewer" && pending(returns) > 0 && noteField}
            </Card>
            {canUploadReturn && (
              <Card title="Upload prepared customer copy" description="The return must be scanned and independently reviewed before the customer can access it. No e-file is submitted.">
                <form onSubmit={(event) => void uploadPreparedReturn(event)}>
                  <Field label="Prepared return file" hint="PDF, JPEG or PNG, up to 10 MB."><input name="file" type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" required className="mt-1 block w-full rounded-lg border border-slate-300 p-3 text-sm" /></Field>
                  <button disabled={busy} className={`${primary} mt-3`}>{busy ? "Working…" : "Upload prepared return"}</button>
                </form>
              </Card>
            )}
            {postgres && reviews.length > 0 && (
              <Card title="Return review history">
                <ul className="space-y-2 text-sm">{reviews.map((item) => (
                  <li key={item.id} className="rounded-lg border border-navy/10 p-3">
                    <p className="font-semibold text-navy">Version {item.version_number} · {item.stage === "quality" ? "Quality review" : "Customer review"} · {item.decision.replaceAll("_", " ")}</p>
                    <p className="text-xs text-slate-600">{formatTime(item.created_at)}</p>
                    {item.note && <p className="mt-1">{item.note}</p>}
                  </li>
                ))}</ul>
              </Card>
            )}
            {postgres && (role === "tax_preparer" || isAdmin) && (
              <Card title="External tax-software milestones" description="Record only events verified outside Protaxfiler. Customer acknowledgement is not legal filing authorization, and this application never submits a return.">
                {!externalMilestones.length ? <Empty>No external filing milestones have been recorded.</Empty> : (
                  <ol className="space-y-2">
                    {externalMilestones.map((item) => (
                      <li key={item.id} className="rounded-lg border border-navy/10 p-3 text-sm">
                        <p className="font-semibold text-navy">{item.milestone.replaceAll("_", " ")} · {item.occurred_on}</p>
                        {item.authorization_source && <p className="mt-1 text-slate-600">Evidence: {item.authorization_source.replaceAll("_", " ")}</p>}
                        {item.external_reference && <p className="mt-1 break-all text-slate-600">External reference: {item.external_reference}</p>}
                        {item.internal_note && <p className="mt-1 text-slate-600">Internal note: {item.internal_note}</p>}
                      </li>
                    ))}
                  </ol>
                )}
                {!["Cancelled", "Completed"].includes(current.status) && (
                  <form onSubmit={(event) => {
                    event.preventDefault();
                    void post("filing.external-milestone", {
                      filingId: applicationId,
                      milestone: externalMilestone,
                      occurredOn: externalDate,
                      authorizationSource: externalMilestone === "authorization_recorded" ? authorizationSource : "",
                      reference: externalReference,
                      note: externalNote,
                    }).then((saved) => {
                      if (!saved) return;
                      clearSent(setExternalReference, externalReference);
                      clearSent(setExternalNote, externalNote);
                      void loadSelected().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not refresh filing milestones."));
                    });
                  }} className="mt-4 grid gap-3 sm:grid-cols-2">
                    <label className={label}>Milestone<select value={externalMilestone} onChange={(event) => setExternalMilestone(event.target.value)} className={input}>
                      <option value="authorization_recorded">External authorization recorded</option>
                      <option value="submitted">Submitted in external tax software</option>
                      <option value="accepted">Accepted by tax authority</option>
                      <option value="rejected">Rejected by tax authority</option>
                      <option value="completed">Filing completed</option>
                    </select></label>
                    <label className={label}>Verified date<input type="date" value={externalDate} max={new Date().toISOString().slice(0, 10)} onChange={(event) => setExternalDate(event.target.value)} required className={input} /></label>
                    {externalMilestone === "authorization_recorded" && (
                      <label className={label}>External authorization evidence<select value={authorizationSource} onChange={(event) => setAuthorizationSource(event.target.value)} className={input}>
                        <option value="signed_form_received">Signed authorization form received</option>
                        <option value="external_software_record">Authorization recorded in external software</option>
                        <option value="other">Other verified external record</option>
                      </select></label>
                    )}
                    <label className={label}>Non-sensitive external reference<input value={externalReference} onChange={(event) => setExternalReference(event.target.value)} maxLength={120} className={input} /></label>
                    <label className={`${label} sm:col-span-2`}>Internal note (no taxpayer IDs or tax details)<textarea value={externalNote} onChange={(event) => setExternalNote(event.target.value)} maxLength={500} rows={2} className={area} /></label>
                    <button disabled={busy || !externalDate} className={`${secondary} sm:col-span-2`}>Record verified milestone</button>
                  </form>
                )}
              </Card>
            )}
            {postgres && isAdmin && current.status === "Customer Acknowledged Review" && (
              <Card title="Reopen for correction" description="Earlier versions, approvals and receipts are kept unchanged. The corrected version needs a new independent review and acknowledgement. This does not amend any filed return.">
                <form onSubmit={(event) => { event.preventDefault(); if (window.confirm("Reopen this return for correction?")) void post("filing.reopen", { filingId: applicationId, reason: reopenReason }).then((saved) => { if (saved) setReopenReason(""); }); }}>
                  <Field label="Reason for reopening"><input value={reopenReason} onChange={(event) => setReopenReason(event.target.value)} required maxLength={1000} className={input} /></Field>
                  <button disabled={busy} className={`${secondary} mt-3`}>Reopen return</button>
                </form>
              </Card>
            )}
          </TabPanel>

          <TabPanel id="messages" value={tab} idBase="case">
            {!postgres ? <Card title="Messages"><Empty>Staff messaging is available when the application runs on PostgreSQL.</Empty></Card>
              : messagesFor === current.id && <div className="[&>section]:mt-0"><MessageCenter key={current.id} staff filingId={current.id} /></div>}
          </TabPanel>

          <TabPanel id="tasks" value={tab} idBase="case">
            {canPrepare && (
              <Card title="Preparation task">
                <form onSubmit={(event) => { event.preventDefault(); void post("task.create", { filingId: applicationId, title: taskTitle, details: taskDetails }).then((saved) => { if (saved) { clearSent(setTaskTitle, taskTitle); clearSent(setTaskDetails, taskDetails); } }); }}>
                  <Field label="Task title"><input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} required maxLength={160} className={input} /></Field>
                  <Field label="Details" className="mt-3"><textarea value={taskDetails} onChange={(event) => setTaskDetails(event.target.value)} maxLength={1000} rows={2} className={area} /></Field>
                  <button disabled={busy} className={`${primary} mt-3`}>Create task</button>
                </form>
              </Card>
            )}
            <Card title="Preparation tasks" label="Preparation task list">
              {!tasks.length ? <Empty>No preparation tasks assigned.</Empty> : <ul className="space-y-2">{tasks.map((task) => (
                <li key={task.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-navy/10 p-3">
                  <div className="min-w-0"><p className="font-semibold text-navy">{task.title} · {task.tax_year}</p><p className="text-sm text-slate-600">{task.details} <StatusBadge status={task.status} /></p></div>
                  {task.status !== "completed" && canPrepare && <button type="button" disabled={busy} onClick={() => void post("task.update", { taskId: task.id, status: "completed" })} className={secondary}>Mark complete</button>}
                </li>
              ))}</ul>}
            </Card>
            <HistoryPanel events={history} />
          </TabPanel>
        </>
      )}
    </div>
  );
}
