"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import MessageCenter from "@/components/MessageCenter";
import Pager, { SearchBox, type PageInfo } from "@/components/Pager";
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
type ApplicationDetails = { id: string; customer_id: string; customer_name: string; customer_email: string; tax_year: number; filing_type: string; status: string; questionnaire_json: string; taxpayer_json: string; assigned_reviewer_id: string | null };
type HistoryRow = { event_type: string; from_status: string | null; to_status: string | null; details_json: string; created_at: string };
type RequestRow = { id: string; category: string; instructions: string; status: string; cancel_reason: string | null };
type HouseholdRow = { member_type: string; first_name: string; last_name: string; relationship: string; details_json: string };

const stages = ["Draft", "Submitted", "In Preparation", "Awaiting Customer Documents", "Ready for Quality Review", "In Quality Review", "Needs Preparation Changes", "Ready for Customer Review", "Customer Acknowledged Review", "On Hold", "Cancelled", "Completed"];

export default function StaffWorkflowPanel({ role }: { role: UserRole }) {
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
    setDocuments(documentData.documents ?? []);
    setTasks(taskData.tasks ?? []);
  }, [applicationId]);

  useEffect(() => {
    // Summary figures link here with a stage already chosen.
    const linked = new URLSearchParams(window.location.search).get("status");
    if (linked) void Promise.resolve().then(() => setQueueStatus(linked));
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

  return (
    <div className="mt-7 space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-bold text-navy">Assigned tax applications</h2><p className="mt-1 text-sm text-slate-600">Only your assigned preparer/reviewer applications are available here.</p></div><button type="button" onClick={() => void loadQueue()} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">Refresh queue</button></div>
        {queueInfo && <div className="mt-4"><SearchBox label="Find an application (customer or tax year)" onSearch={(value) => { setQueueSearch(value); setQueuePage(1); }} /></div>}
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-semibold text-slate-700">Stage filter
            <select value={queueStatus} disabled={!ready} onChange={(event) => { setQueueStatus(event.target.value); setQueuePage(1); }} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
              <option value="">All stages</option>{stages.map((item) => <option key={item}>{item}</option>)}
            </select>
          </label>
          <label className="block text-sm font-semibold text-slate-700">Sort by
            <select value={queueSort} disabled={!ready} onChange={(event) => { setQueueSort(event.target.value); setQueuePage(1); }} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal">
              <option value="updated:desc">Recently updated</option><option value="customer:asc">Customer name</option><option value="year:desc">Tax year, newest</option><option value="status:asc">Stage</option>
            </select>
          </label>
        </div>
        {visible.length === 0 ? <p className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">{queueStatus ? "No applications are at this stage." : "No applications are currently assigned to this workspace."}</p> : (
          <label className="mt-4 block text-sm font-semibold text-slate-700">Application
            <select value={applicationId} onChange={(event) => setApplicationId(event.target.value)} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
              {visible.map((item) => <option key={item.id} value={item.id}>{item.tax_year} · {item.customer_name} · {item.status}{item.unread ? ` · ${item.unread} unread` : ""}</option>)}
            </select>
          </label>
        )}
        <Pager info={queueInfo} onPage={setQueuePage} label="Application" />
      </section>

      {application && (
        <>
          <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-bold text-navy">{application.customer_name} · {application.tax_year}</h2><p className="mt-1 text-sm text-slate-600">{application.customer_email} · {application.filing_type} · {application.status}</p></div><span className="rounded-full bg-brand-50 px-3 py-1 text-xs font-bold text-brand-800">{application.id}</span></div>
            <h3 className="mt-5 font-semibold text-slate-800">Taxpayer profile snapshot</h3><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-xs text-slate-700">{JSON.stringify(JSON.parse(application.taxpayer_json || "{}"), null, 2)}</pre>
            <h3 className="mt-4 font-semibold text-slate-800">Questionnaire</h3><pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-xs text-slate-700">{JSON.stringify(JSON.parse(application.questionnaire_json || "{}"), null, 2)}</pre>
            <h3 className="mt-4 font-semibold text-slate-800">Spouse and dependents</h3>
            {household.length ? <ul className="mt-2 space-y-2 text-sm text-slate-700">{household.map((member, index) => <li key={`${member.member_type}-${index}`} className="rounded-lg bg-slate-50 p-3">{member.member_type}: {member.first_name} {member.last_name} · {member.relationship}</li>)}</ul> : <p className="mt-2 text-sm text-slate-500">No spouse or dependent information saved.</p>}
          </section>

          {isAdmin && (
            <form onSubmit={(event) => { event.preventDefault(); void post("filing.assign", { filingId: applicationId, preparerEmail, reviewerEmail }); }} className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="font-bold text-navy">Assign staff</h2>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="text-sm font-semibold text-slate-700">Preparer email<input type="email" required value={preparerEmail} onChange={(event) => setPreparerEmail(event.target.value)} className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label>
                <label className="text-sm font-semibold text-slate-700">Reviewer email (optional)<input type="email" value={reviewerEmail} onChange={(event) => setReviewerEmail(event.target.value)} className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label>
              </div>
              <button disabled={busy} className="mt-3 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white">Save assignment</button>
            </form>
          )}

          {possibleStatuses.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="font-bold text-navy">Workflow status</h2>
              <div className="mt-3 flex flex-wrap gap-2">{possibleStatuses.map((status) => <button key={status} type="button" disabled={busy || status === application.status} onClick={() => void post("filing.status", { filingId: applicationId, status, reason }).then((saved) => { if (saved) setReason(""); })} className="rounded-lg border border-brand-200 px-3 py-2 text-sm font-semibold text-brand-800 disabled:opacity-50">{status}</button>)}</div>
              {postgres && <label className="mt-3 block text-sm font-semibold text-slate-700">Reason (required to pause, cancel, request documents or reopen)<input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3 font-normal"/></label>}
            </section>
          )}

          <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
            <h2 className="font-bold text-navy">Scanned documents</h2>
            {!documents.length ? <p className="mt-3 text-sm text-slate-600">No documents are attached to this filing.</p> : <ul className="mt-3 space-y-3">{documents.map((document) => {
              const canReviewDocument = document.category === "Prepared return"
                ? role === "tax_reviewer" && application.assigned_reviewer_id !== null && (!postgres || application.status === "In Quality Review")
                : role === "tax_reviewer" || isAdmin || role === "tax_preparer";
              return <li key={document.id} className="rounded-lg border border-slate-100 p-3"><div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold">{document.safe_name}</h3><span className="text-xs font-bold text-brand-800">{document.status.replaceAll("_", " ")}</span></div><p className="mt-1 text-sm text-slate-600">{document.category} · Version {document.version_number}{document.review_note ? ` · ${document.review_note}` : ""}</p><div className="mt-2 flex flex-wrap gap-3 text-sm font-semibold"><a href={`/api/documents/${document.id}`} className="text-brand-800 underline">Download</a>{document.mime_type.startsWith("image/") && <a href={`/api/documents/${document.id}?preview=1`} target="_blank" rel="noreferrer" className="text-brand-800 underline">Preview</a>}</div>{document.status === "pending_review" && canReviewDocument && <div className="mt-3 flex gap-2"><button type="button" onClick={() => void post("document.review", { documentId: document.id, decision: "approved", checklistVerified: String(checklistVerified) })} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white">Approve</button><button type="button" onClick={() => void post("document.review", { documentId: document.id, decision: "rejected", note }).then((saved) => { if (saved) setNote(""); })} className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-800">Reject</button></div>}</li>;
            })}</ul>}
            {postgres && role === "tax_reviewer" && application.status === "In Quality Review" && <label className="mt-4 flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700"><input type="checkbox" checked={checklistVerified} onChange={(event) => setChecklistVerified(event.target.checked)} className="mt-1"/>I verified the customer documents and the completed preparation checklist against this return version.</label>}
            <label className="mt-4 block text-sm font-semibold text-slate-700">{postgres ? "Review note (required to reject)" : "Review note (optional)"}<textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} rows={2} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-normal"/></label>
          </section>

          {postgres && reviews.length > 0 && <section className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-bold text-navy">Return review history</h2>
            <ul className="mt-3 space-y-2 text-sm text-slate-700">{reviews.map((item) => <li key={item.id} className="rounded-lg bg-slate-50 p-3"><p className="font-semibold">Version {item.version_number} · {item.stage === "quality" ? "Quality review" : "Customer review"} · {item.decision.replaceAll("_", " ")}</p><p className="text-xs text-slate-500">{new Date(item.created_at).toLocaleString()}</p>{item.note && <p className="mt-1">{item.note}</p>}</li>)}</ul>
          </section>}

          {canUploadReturn && <form onSubmit={(event) => void uploadPreparedReturn(event)} className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-bold text-navy">Upload prepared customer copy</h2><p className="mt-1 text-sm text-slate-600">The return must be scanned and independently reviewed before the customer can access it. No e-file is submitted.</p>
            <input name="file" type="file" aria-label="Prepared return file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" required className="mt-3 block w-full rounded-lg border border-slate-300 p-3 text-sm"/>
            <button disabled={busy} className="mt-3 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white">Upload prepared return</button>
          </form>}

          <div className="grid gap-5 md:grid-cols-2">
            <form onSubmit={(event) => { event.preventDefault(); void post("document.request", { filingId: applicationId, category: requestCategory, instructions: requestInstructions }); setRequestInstructions(""); }} className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="font-bold text-navy">Request additional document</h2><label className="mt-3 block text-sm font-semibold">Category<select value={requestCategory} onChange={(event) => setRequestCategory(event.target.value)} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3">{["W-2", "1099", "1098", "Mortgage interest", "Charitable contributions", "Other supporting document"].map((item) => <option key={item}>{item}</option>)}</select></label><label className="mt-3 block text-sm font-semibold">Instructions<textarea value={requestInstructions} onChange={(event) => setRequestInstructions(event.target.value)} required maxLength={1000} rows={3} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-normal"/></label><button disabled={busy} className="mt-3 rounded-lg border border-brand-200 px-4 py-2 text-sm font-semibold text-brand-800">Save document request</button>
            </form>
            {canPrepare && <form onSubmit={(event) => { event.preventDefault(); void post("task.create", { filingId: applicationId, title: taskTitle, details: taskDetails }); setTaskTitle(""); setTaskDetails(""); }} className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="font-bold text-navy">Preparation task</h2><label className="mt-3 block text-sm font-semibold">Task title<input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} required maxLength={160} className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label><label className="mt-3 block text-sm font-semibold">Details<textarea value={taskDetails} onChange={(event) => setTaskDetails(event.target.value)} maxLength={1000} rows={2} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-normal"/></label><button disabled={busy} className="mt-3 rounded-lg border border-brand-200 px-4 py-2 text-sm font-semibold text-brand-800">Create task</button>
            </form>}
          </div>

          {postgres && requests.length > 0 && <section className="rounded-xl border border-slate-200 bg-white p-5" aria-label="Document requests">
            <h2 className="font-bold text-navy">Document requests</h2>
            <label className="mt-3 block text-sm font-semibold text-slate-700">Cancellation reason (shown to the customer)<input value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} maxLength={1000} className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3 font-normal"/></label>
            <ul className="mt-3 space-y-2">{requests.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 p-3 text-sm">
              <span><strong>{item.category}</strong> · {item.instructions} · {item.status}{item.cancel_reason ? ` · ${item.cancel_reason}` : ""}</span>
              {item.status === "open" && <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Cancel the ${item.category} request? The customer will see your reason.`)) void post("document.request-cancel", { requestId: item.id, reason: cancelReason }).then((saved) => { if (saved) setCancelReason(""); }); }} className="rounded-lg border border-red-200 px-3 py-2 font-semibold text-red-800">Cancel request</button>}
            </li>)}</ul>
          </section>}

          {postgres && isAdmin && application.status === "Customer Acknowledged Review" && <form onSubmit={(event) => { event.preventDefault(); void post("filing.reopen", { filingId: applicationId, reason: reopenReason }).then((saved) => { if (saved) setReopenReason(""); }); }} className="rounded-xl border border-amber-200 bg-amber-50 p-5">
            <h2 className="font-bold text-navy">Reopen for correction</h2>
            <p className="mt-1 text-sm text-slate-700">Earlier versions, approvals and receipts are kept unchanged. The corrected version needs a new independent review and acknowledgement. This does not amend any filed return.</p>
            <label className="mt-3 block text-sm font-semibold text-slate-700">Reason for reopening<input value={reopenReason} onChange={(event) => setReopenReason(event.target.value)} required maxLength={1000} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal"/></label>
            <button disabled={busy} className="mt-3 rounded-lg border border-amber-400 bg-white px-4 py-2 text-sm font-semibold text-amber-900">Reopen return</button>
          </form>}

          {postgres && isAdmin && <p className="rounded-xl border border-slate-200 bg-white p-5 text-sm"><Link href="/billing" className="font-semibold text-brand-800 underline">Create or manage invoices for this customer</Link></p>}

          {!postgres && isAdmin && <form onSubmit={(event) => { event.preventDefault(); void post("invoice.create", { customerId: application.customer_id, filingId: applicationId, description: invoiceDescription, amountCents: String(Math.round(Number(invoiceAmount) * 100)) }); }} className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-bold text-navy">Record a demo invoice</h2><p className="mt-1 text-sm text-slate-600">Ledger tracking only; this does not charge or collect payment.</p><div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="text-sm font-semibold">Amount in dollars<input value={invoiceAmount} onChange={(event) => setInvoiceAmount(event.target.value)} type="number" min="0" step="0.01" required className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label><label className="text-sm font-semibold">Description<input value={invoiceDescription} onChange={(event) => setInvoiceDescription(event.target.value)} required maxLength={240} className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label></div><button disabled={busy} className="mt-3 rounded-lg border border-brand-200 px-4 py-2 text-sm font-semibold text-brand-800">Save local invoice</button>
          </form>}

          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-bold text-navy">Application status history</h2>
            {history.length ? <ol className="mt-3 space-y-2">{history.map((event, index) => <li key={`${event.event_type}-${index}`} className="border-l-2 border-brand-200 pl-3 text-sm"><p className="font-semibold text-slate-800">{event.event_type.replaceAll(".", " ")}{event.from_status || event.to_status ? ` · ${event.from_status ?? "—"} → ${event.to_status ?? "—"}` : ""}</p><p className="text-xs text-slate-500">{new Date(event.created_at).toLocaleString()}</p></li>)}</ol> : <p className="mt-3 text-sm text-slate-600">No status events yet.</p>}
          </section>
        </>
      )}
      {postgres && applicationId && <MessageCenter key={applicationId} staff filingId={applicationId} />}
      <section aria-label="Preparation task list" className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="font-bold text-navy">Preparation tasks</h2>
        {tasks.length ? <ul className="mt-3 space-y-2">{tasks.map((task) => <li key={task.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 p-3"><div><p className="font-semibold">{task.title} · {task.tax_year}</p><p className="text-sm text-slate-600">{task.details} · {task.status}</p></div>{task.status !== "completed" && canPrepare && <button type="button" onClick={() => void post("task.update", { taskId: task.id, status: "completed" })} className="text-sm font-semibold text-brand-800 underline">Mark complete</button>}</li>)}</ul> : <p className="mt-3 text-sm text-slate-600">No preparation tasks assigned.</p>}
      </section>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-brand-50 p-3 text-sm text-brand-900">{message}</p>}
    </div>
  );
}
