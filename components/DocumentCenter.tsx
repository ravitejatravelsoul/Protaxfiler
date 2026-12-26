"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Card, Field, Loading, Progress, SectionNav } from "@/components/portal/ui";
import { Empty, StatusBadge } from "@/components/portal/widgets";
import { danger, Feedback, input, label, primary, secondary } from "@/components/pg/shared";

type Filing = { id: string; tax_year: number; filing_type: string; status: string; questionnaire_json?: string };
type DocumentRecord = {
  id: string;
  category: string;
  safe_name: string;
  mime_type: string;
  byte_size: number;
  status: string;
  review_note: string | null;
  version_number: number;
  replaces_document_id: string | null;
  request_id?: string | null;
};
type DocumentRequest = { id: string; category: string; instructions: string; status: string; cancel_reason?: string | null };

const categories = ["W-2", "1099", "1098", "Mortgage interest", "Charitable contributions", "Other supporting document"];
const sourceForms: Record<string, [string, string]> = {
  "W-2 wages": ["W-2", "W-2 wage statement"], "Interest/dividends": ["1099", "1099 interest or dividend statement"],
  "Retirement": ["1099", "1099 retirement statement"], "Education": ["1098", "1098 education statement"],
  "Self-employment": ["Other supporting document", "Business income and expense records"], "Rental": ["Other supporting document", "Rental income and expense records"],
};
const maximumBytes = 10 * 1024 * 1024;

/** What the questionnaire answers suggest is needed, with where each item stands now. */
function checklistFor(filing: Filing | undefined, documents: DocumentRecord[]) {
  let sources: string[] = [];
  try {
    const answers = JSON.parse(filing?.questionnaire_json || "{}") as { incomeSources?: unknown };
    if (Array.isArray(answers.incomeSources)) sources = answers.incomeSources.map(String);
  } catch {
    sources = [];
  }
  const items = new Map<string, string>();
  for (const source of sources) {
    const form = sourceForms[source];
    if (form) items.set(form[1], form[0]);
  }
  if (!items.size) items.set("At least one supporting document", "");
  return [...items].map(([name, category]) => {
    const files = documents.filter((item) => item.category !== "Prepared return" && item.status !== "superseded" && (!category || item.category === category));
    const state = files.some((item) => item.status === "approved") ? "Approved"
      : files.some((item) => item.status === "pending_review") ? "Waiting for review"
        : files.some((item) => item.status === "rejected") ? "Needs replacement" : "Missing";
    return { name, category: category || categories[0], state };
  });
}

export default function DocumentCenter() {
  const [filings, setFilings] = useState<Filing[]>([]);
  const [filingId, setFilingId] = useState("");
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [requests, setRequests] = useState<DocumentRequest[]>([]);
  const [category, setCategory] = useState(categories[0]);
  const [requestId, setRequestId] = useState("");
  const [replaceId, setReplaceId] = useState("");
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const openRequests = requests.filter((item) => item.status !== "cancelled");
  const cancelledRequests = requests.filter((item) => item.status === "cancelled");

  async function refreshDocuments(selected = filingId) {
    if (!selected) {
      setDocuments([]);
      setRequests([]);
      return;
    }
    const response = await fetch(`/api/workflows?resource=documents&applicationId=${encodeURIComponent(selected)}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Could not load documents.");
    setDocuments(result.documents ?? []);
    setRequests(result.requests ?? []);
  }

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const response = await fetch("/api/workflows?resource=filings", { cache: "no-store" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Could not load filings.");
        if (!active) return;
        const list = (result.filings ?? []) as Filing[];
        setFilings(list);
        setFilingId(list[0]?.id ?? "");
        setLoaded(true);
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Could not load filings.");
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!filingId) return;
    let active = true;
    fetch(`/api/workflows?resource=documents&applicationId=${encodeURIComponent(filingId)}`, { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Could not load documents.");
        if (active) {
          setDocuments(result.documents ?? []);
          setRequests(result.requests ?? []);
        }
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Could not load documents.");
      });
    return () => { active = false; };
  }, [filingId]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setProgress(0);
    setMessage("");
    setError("");
    const form = new FormData(event.currentTarget);
    const chosen = form.get("file");
    if (chosen instanceof File && chosen.size > maximumBytes) {
      setError("That file is larger than 10 MB. Choose a smaller file.");
      setBusy(false);
      return;
    }
    form.set("applicationId", filingId);
    if (requestId) form.set("requestId", requestId);
    if (replaceId) form.set("replaceDocumentId", replaceId);
    const uploaded = event.currentTarget;
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/documents");
    xhr.upload.onprogress = (progressEvent) => {
      if (progressEvent.lengthComputable) setProgress(Math.round((progressEvent.loaded / progressEvent.total) * 100));
    };
    xhr.onload = () => {
      try {
        const result = JSON.parse(xhr.responseText || "{}") as { message?: string; error?: string };
        if (xhr.status < 200 || xhr.status >= 300) {
          setError(result.error ?? "Upload failed.");
        } else {
          setMessage(result.message ?? "Document saved for review.");
          setReplaceId("");
          setRequestId("");
          uploaded.reset();
          void refreshDocuments().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Upload succeeded, but document history could not be refreshed."));
        }
      } catch {
        setError("The server returned an invalid upload response. Check document history before retrying.");
      } finally {
        setBusy(false);
      }
    };
    xhr.onerror = () => {
      setError("Could not reach the local server. The file was not confirmed as saved.");
      setBusy(false);
    };
    xhr.send(form);
  }

  /** Opens the upload form already set up for one checklist item, request or replacement. */
  function prepareUpload(nextCategory: string, nextRequest = "", replacing = "") {
    setCategory(categories.includes(nextCategory) ? nextCategory : categories[categories.length - 1]);
    setRequestId(nextRequest);
    setReplaceId(replacing);
    setMessage("");
    setError("");
    form.current?.scrollIntoView({ block: "start" });
    form.current?.querySelector<HTMLInputElement>('input[type="file"]')?.focus({ preventScroll: true });
  }

  const filing = filings.find((item) => item.id === filingId);
  const checklist = checklistFor(filing, documents);
  const complete = checklist.filter((item) => item.state === "Approved" || item.state === "Waiting for review").length;
  // A request stays open until staff approve the file, so say when one has already been sent.
  const answered = (requestId: string) => documents.some((item) => item.request_id === requestId && item.status === "pending_review");
  const waitingOnYou = openRequests.filter((item) => !answered(item.id));
  const sent = openRequests.filter((item) => answered(item.id));
  const own = documents.filter((item) => item.category !== "Prepared return" || item.status === "approved");

  if (!loaded) return <div className="mt-7">{error ? <Feedback error={error} message="" /> : <Loading>Loading your documents…</Loading>}</div>;
  if (!filings.length) return <div className="mt-7"><Card title="Tax-year document checklist"><Empty>Create a filing before uploading a document. <Link href="/new-filing" className="font-bold text-brand-800 underline">Start a filing</Link></Empty></Card></div>;

  return (
    <div className="mt-7 space-y-5">
      <SectionNav label="Document sections" items={[{ href: "#needed", label: "Still needed" }, { href: "#requests", label: "Requests" }, { href: "#upload", label: "Upload" }, { href: "#files", label: "Your files" }]} />

      <Card id="needed" title="Tax-year document checklist" description="Based on the income you listed in your questionnaire.">
        <label className={label}>Filing
          <select value={filingId} onChange={(event) => { setFilingId(event.target.value); setReplaceId(""); setRequestId(""); setMessage(""); setError(""); }} required className={input}>
            {filings.map((item) => <option key={item.id} value={item.id}>{item.tax_year} · {item.filing_type} · {item.status}</option>)}
          </select>
        </label>
        <div className="mt-4"><Progress label="Documents provided" done={complete} total={checklist.length} /></div>
        <ul className="mt-3 divide-y divide-navy/5">{checklist.map((item) => (
          <li key={item.name} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="min-w-0 font-semibold text-navy">{item.name}</span>
            <span className="flex items-center gap-3"><StatusBadge status={item.state} />
              {(item.state === "Missing" || item.state === "Needs replacement") && <button type="button" onClick={() => prepareUpload(item.category)} className="font-bold text-brand-800 underline">Add<span className="sr-only"> {item.name}</span></button>}</span>
          </li>
        ))}</ul>
      </Card>

      <Card id="requests" title="Requested by your tax professional" label="Document requests">
        {!waitingOnYou.length ? <Empty>Nothing is waiting on you right now.</Empty> : <ul className="space-y-3">{waitingOnYou.map((item) => (
          <li key={item.id} className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold text-navy">{item.category}</p><StatusBadge status={item.status} /></div>
            <p className="mt-1">{item.instructions}</p>
            <button type="button" onClick={() => prepareUpload(item.category, item.id)} className={`${secondary} mt-2 bg-white`}>Upload for this request</button>
          </li>
        ))}</ul>}
        {sent.length > 0 && <ul className="mt-3 space-y-3">{sent.map((item) => (
          <li key={item.id} className="rounded-lg border border-navy/10 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold text-navy">{item.category}</p><StatusBadge status="Sent, waiting for review" /></div>
            <p className="mt-1 text-slate-700">{item.instructions}</p>
          </li>
        ))}</ul>}
        {cancelledRequests.length > 0 && <div className="mt-4"><h3 className="text-sm font-semibold text-slate-700">Cancelled requests</h3><ul className="mt-1 space-y-1 text-sm text-slate-600">{cancelledRequests.map((item) => <li key={item.id}>{item.category} · no longer needed{item.cancel_reason ? ` · ${item.cancel_reason}` : ""}</li>)}</ul></div>}
      </Card>

      <section id="upload" className="scroll-mt-24">
        <form ref={form} onSubmit={submit} className="scroll-mt-24 rounded-xl border border-navy/10 bg-white p-5">
          <h2 className="font-extrabold text-navy">{replaceId ? "Replace document" : "Upload a document"}</h2>
          <p className="mt-1 text-sm text-slate-600">PDF, JPEG or PNG up to 10 MB. Every file is malware-scanned before anyone can open it, and the upload is refused if scanning is unavailable.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className={label}>Category
              <select name="category" value={category} onChange={(event) => setCategory(event.target.value)} className={input}>
                {categories.map((item) => <option key={item}>{item}</option>)}
              </select>
            </label>
            <label className={label}>Requested document (optional)
              <select value={requestId} onChange={(event) => { setRequestId(event.target.value); const selectedRequest = requests.find((item) => item.id === event.target.value); if (selectedRequest) setCategory(selectedRequest.category); }} className={input}>
                <option value="">Not linked to a request</option>
                {openRequests.filter((item) => item.status === "open").map((item) => <option key={item.id} value={item.id}>{item.category} · {item.id.slice(0, 8)}</option>)}
              </select>
            </label>
            <Field label="Choose synthetic document" className="sm:col-span-2">
              <input name="file" type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" required className="mt-1 block w-full rounded-lg border border-slate-300 p-3 text-sm" />
            </Field>
          </div>
          {replaceId && <p className="mt-3 text-sm text-brand-900">You are replacing {documents.find((item) => item.id === replaceId)?.safe_name ?? "a document"}. An approved version stays available until the replacement is approved.</p>}
          {busy && <div className="mt-4"><div role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="h-2 overflow-hidden rounded bg-slate-200"><div className="h-full bg-brand-600" style={{ width: `${progress}%` }} /></div><p className="mt-1 text-xs text-slate-600" aria-live="polite">{progress < 100 ? `Uploading: ${progress}%` : "Scanning the file…"}</p></div>}
          <div className="mt-3 space-y-3"><Feedback error={error} message={message} /></div>
          <div className="mt-4 flex flex-wrap gap-3">
            <button disabled={busy || !filingId} className={primary}>{busy ? "Uploading…" : replaceId ? "Upload replacement" : "Upload and scan"}</button>
            {replaceId && <button type="button" onClick={() => setReplaceId("")} className={secondary}>Cancel replacement</button>}
          </div>
        </form>
      </section>

      <Card id="files" title="Document history">
        {!own.length ? <Empty>No saved documents for this filing.</Empty> : <ul className="space-y-3">{own.map((item) => (
          <li key={item.id} className="min-w-0 rounded-lg border border-navy/10 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-navy">{item.safe_name}</h3><StatusBadge status={item.status} /></div>
            <p className="mt-1 text-sm text-slate-600">{item.category} · {(item.byte_size / 1024).toFixed(1)} KB · Version {item.version_number}</p>
            {item.review_note && <p className={`mt-1 text-sm ${item.status === "rejected" ? "font-semibold text-red-800" : "text-slate-700"}`}>{item.review_note}</p>}
            <div className="mt-3 flex flex-wrap gap-3 text-sm font-semibold">
              <a href={`/api/documents/${item.id}`} className="text-brand-800 underline">Download<span className="sr-only"> {item.safe_name}</span></a>
              {item.mime_type.startsWith("image/") && <a href={`/api/documents/${item.id}?preview=1`} target="_blank" rel="noreferrer" className="text-brand-800 underline">Preview image<span className="sr-only"> {item.safe_name}</span></a>}
              {item.status !== "superseded" && item.category !== "Prepared return" && <button type="button" onClick={() => prepareUpload(item.category, "", item.id)} className={item.status === "rejected" ? danger : "text-brand-800 underline"}>Replace</button>}
            </div>
          </li>
        ))}</ul>}
      </Card>
    </div>
  );
}
