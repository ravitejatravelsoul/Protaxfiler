"use client";

import { useEffect, useState } from "react";

type Filing = { id: string; tax_year: number; filing_type: string; status: string };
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
};
type DocumentRequest = { id: string; category: string; instructions: string; status: string; cancel_reason?: string | null };

const categories = ["W-2", "1099", "1098", "Mortgage interest", "Charitable contributions", "Prepared return", "Other supporting document"];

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
    form.set("applicationId", filingId);
    if (requestId) form.set("requestId", requestId);
    if (replaceId) form.set("replaceDocumentId", replaceId);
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

  return (
    <div className="mt-7 space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
        <h2 className="font-bold text-[#102a43]">Tax-year document checklist</h2>
        <label className="mt-4 block text-sm font-semibold text-slate-700">Filing
          <select value={filingId} onChange={(event) => setFilingId(event.target.value)} required className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
            <option value="" disabled>Select a filing workspace</option>
            {filings.map((item) => <option key={item.id} value={item.id}>{item.tax_year} · {item.filing_type} · {item.status}</option>)}
          </select>
        </label>
        {filings.length === 0 ? <p className="mt-4 text-sm text-slate-600">Create a filing before uploading a document.</p> : (
          <>
            <ul className="mt-4 grid gap-2 text-sm text-slate-700 sm:grid-cols-2">
              {["W-2 wages", "1099 income", "1098 education or interest", "Other requested supporting documents"].map((item) => (
                <li key={item} className="rounded-lg bg-slate-50 px-3 py-2">Checklist item: {item}</li>
              ))}
            </ul>
            {openRequests.length > 0 && <div className="mt-4 space-y-2"><h3 className="font-semibold text-slate-800">Requested by your tax professional</h3>{openRequests.map((item) => <article key={item.id} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"><p className="font-semibold">{item.category}</p><p className="mt-1">{item.instructions}</p><p className="mt-1 text-xs text-amber-900">Request {item.id}</p></article>)}</div>}
            {cancelledRequests.length > 0 && <div className="mt-4"><h3 className="text-sm font-semibold text-slate-700">Cancelled requests</h3><ul className="mt-1 space-y-1 text-sm text-slate-600">{cancelledRequests.map((item) => <li key={item.id}>{item.category} · no longer needed{item.cancel_reason ? ` · ${item.cancel_reason}` : ""}</li>)}</ul></div>}
          </>
        )}
      </section>

      {filingId && (
        <form onSubmit={submit} className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
          <h2 className="font-bold text-[#102a43]">{replaceId ? "Replace document" : "Upload a document"}</h2>
          <p className="mt-2 text-sm leading-6 text-slate-600">Private local storage, content signature checks, and Windows Defender/ClamAV scanning are required. The upload fails closed if scanning is unavailable. PDF, JPEG, or PNG; 10 MB maximum.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-semibold text-slate-700">Category
              <select name="category" value={category} onChange={(event) => setCategory(event.target.value)} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
                {categories.filter((item) => item !== "Prepared return").map((item) => <option key={item}>{item}</option>)}
              </select>
            </label>
            <label className="block text-sm font-semibold text-slate-700">Requested document (optional)
              <select value={requestId} onChange={(event) => { setRequestId(event.target.value); const selectedRequest = requests.find((item) => item.id === event.target.value); if (selectedRequest) setCategory(selectedRequest.category); }} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
                <option value="">Not linked to a request</option>
                {openRequests.map((item) => <option key={item.id} value={item.id}>{item.category} · {item.id.slice(0, 8)}</option>)}
              </select>
            </label>
            <label className="block text-sm font-semibold text-slate-700 sm:col-span-2">Choose synthetic document
              <input name="file" type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" required className="mt-2 block w-full rounded-lg border border-slate-300 p-3 text-sm"/>
            </label>
          </div>
          {replaceId && <p className="mt-3 text-sm text-blue-900">Replacing document {replaceId}. The current approved version remains available until the replacement is approved.</p>}
          {busy && <div className="mt-4"><div className="h-2 overflow-hidden rounded bg-slate-100"><div className="h-full bg-blue-600 transition-all" style={{ width: `${progress}%` }}/></div><p className="mt-1 text-xs text-slate-600" aria-live="polite">Uploading: {progress}%</p></div>}
          {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          {message && <p role="status" className="mt-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{message}</p>}
          <div className="mt-4 flex flex-wrap gap-3">
            <button disabled={busy || !filingId} className="rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{busy ? "Uploading…" : replaceId ? "Upload replacement" : "Upload and scan"}</button>
            {replaceId && <button type="button" onClick={() => setReplaceId("")} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold">Cancel replacement</button>}
          </div>
        </form>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
        <h2 className="font-bold text-[#102a43]">Document history</h2>
        {documents.length === 0 ? <p className="mt-3 text-sm text-slate-600">No saved documents for this filing.</p> : <ul className="mt-4 space-y-3">{documents.map((item) => (
          <li key={item.id} className="rounded-lg border border-slate-100 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-slate-800">{item.safe_name}</h3><span className="text-xs font-semibold text-blue-800">{item.status.replaceAll("_", " ")}</span></div>
            <p className="mt-1 text-sm text-slate-600">{(item.byte_size / 1024).toFixed(1)} KB · Version {item.version_number}{item.review_note ? ` · ${item.review_note}` : ""}</p>
            <div className="mt-3 flex flex-wrap gap-3 text-sm font-semibold">
              {(item.category !== "Prepared return" || item.status === "approved") && <a href={`/api/documents/${item.id}`} className="text-blue-800 underline">Download</a>}
              {item.mime_type.startsWith("image/") && (item.category !== "Prepared return" || item.status === "approved") && <a href={`/api/documents/${item.id}?preview=1`} target="_blank" rel="noreferrer" className="text-blue-800 underline">Preview image</a>}
              {item.status !== "superseded" && item.category !== "Prepared return" && <button type="button" onClick={() => { setReplaceId(item.id); setCategory(item.category); window.scrollTo({ top: 0, behavior: "smooth" }); }} className="text-blue-800 underline">Replace</button>}
            </div>
          </li>
        ))}</ul>}
      </section>
    </div>
  );
}
