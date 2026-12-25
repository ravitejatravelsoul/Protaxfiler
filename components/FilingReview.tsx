"use client";

import { useEffect, useState } from "react";

type Filing = { id: string; tax_year: number; filing_type: string; status: string };
type PreparedDocument = { id: string; category: string; safe_name: string; mime_type: string; status: string; review_note: string | null };
type Review = { id: string; version_number: number; stage: string; decision: string; note: string; created_at: string };

export default function FilingReview() {
  const [filings, setFilings] = useState<Filing[]>([]);
  const [filingId, setFilingId] = useState("");
  const [documents, setDocuments] = useState<PreparedDocument[]>([]);
  // Returned in PostgreSQL mode, which supports version-specific review and corrections.
  const [versioned, setVersioned] = useState(false);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [correction, setCorrection] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/workflows?resource=filings", { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load filing workspaces.");
      const list = (result.filings ?? []) as Filing[];
      setFilings(list);
      setFilingId(list.find((item) => item.status === "Ready for Customer Review")?.id ?? list[0]?.id ?? "");
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load filing workspaces."));
  }, []);

  useEffect(() => {
    if (!filingId) return;
    fetch(`/api/workflows?resource=documents&applicationId=${encodeURIComponent(filingId)}`, { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load prepared return.");
      setDocuments((result.documents ?? []).filter((item: PreparedDocument) => item.category === "Prepared return"));
      setReviews(result.reviews ?? []);
      setVersioned(result.postgres === true);
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load prepared return."));
  }, [filingId, revision]);

  async function requestCorrection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "filing.request-correction", data: { filingId, documentId: returnDocuments[0]?.id, message: correction } }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not send the correction request.");
      setMessage(result.message);
      setCorrection("");
      setFilings((current) => current.map((item) => item.id === filingId ? { ...item, status: "Needs Preparation Changes" } : item));
      setRevision((value) => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not send the correction request.");
    } finally {
      setBusy(false);
    }
  }

  async function acknowledge() {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "filing.customer-review", data: { filingId, documentId: returnDocuments[0]?.id } }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not save the review receipt.");
      setMessage(result.message);
      setFilings((current) => current.map((item) => item.id === filingId ? { ...item, status: "Customer Acknowledged Review" } : item));
      setRevision((value) => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the review receipt.");
    } finally {
      setBusy(false);
    }
  }

  const selected = filings.find((item) => item.id === filingId);
  const returnDocuments = documents.filter((item) => item.status === "approved");
  return (
    <div className="mt-7 space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
        <label className="block text-sm font-semibold text-slate-700">Filing workspace
          <select value={filingId} onChange={(event) => setFilingId(event.target.value)} required className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
            <option value="" disabled>Select a filing</option>
            {filings.map((item) => <option key={item.id} value={item.id}>{item.tax_year} · {item.filing_type} · {item.status}</option>)}
          </select>
        </label>
        {!filings.length && <p className="mt-3 text-sm text-slate-600">No filing workspaces are available.</p>}
      </section>
      {selected && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
          <h2 className="font-bold text-[#102a43]">Prepared return · {selected.tax_year}</h2>
          <p className="mt-2 text-sm leading-6 text-slate-600">Review the approved customer copy and contact your preparer about corrections. This local receipt records only that you viewed the review step; it is not a signature, consent, or legal filing authorization.</p>
          {returnDocuments.length ? <ul className="mt-4 space-y-3">{returnDocuments.map((item) => <li key={item.id} className="rounded-lg border border-slate-100 p-3"><p className="font-semibold text-slate-800">{item.safe_name}</p>{item.review_note && <p className="mt-1 text-sm text-slate-600">{item.review_note}</p>}<a href={`/api/documents/${item.id}`} className="mt-2 inline-block text-sm font-semibold text-blue-800 underline">Download approved return copy</a></li>)}</ul> : <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">No return copy has completed staff review for this filing.</p>}
          {versioned && documents.some((item) => item.status !== "approved" && reviews.some((review) => review.decision === "acknowledged" && item.safe_name === `Prepared return v${review.version_number}`)) && (
            <div className="mt-4">
              <h3 className="text-sm font-semibold text-slate-700">Versions you acknowledged earlier</h3>
              <ul className="mt-1 space-y-1">{documents.filter((item) => item.status !== "approved" && reviews.some((review) => review.decision === "acknowledged" && item.safe_name === `Prepared return v${review.version_number}`)).map((item) => <li key={item.id}><a href={`/api/documents/${item.id}`} className="text-sm font-semibold text-blue-800 underline">Download {item.safe_name} (replaced)</a></li>)}</ul>
            </div>
          )}
          {selected.status === "Ready for Customer Review" && returnDocuments.length > 0 && <button type="button" disabled={busy} onClick={() => void acknowledge()} className="mt-5 rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{busy ? "Saving…" : "Acknowledge receipt of review copy"}</button>}
          {versioned && selected.status === "Ready for Customer Review" && returnDocuments.length > 0 && (
            <form onSubmit={(event) => void requestCorrection(event)} className="mt-5 border-t border-slate-100 pt-4">
              <label className="block text-sm font-semibold text-slate-700">What needs to be corrected?
                <textarea value={correction} onChange={(event) => setCorrection(event.target.value)} required maxLength={1000} rows={3} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-normal"/>
              </label>
              <button disabled={busy} className="mt-3 rounded-lg border border-amber-300 px-4 py-2.5 text-sm font-semibold text-amber-900 disabled:opacity-60">Request a correction</button>
            </form>
          )}
          {versioned && reviews.length > 0 && (
            <div className="mt-5 border-t border-slate-100 pt-4">
              <h3 className="font-semibold text-slate-800">Your review history</h3>
              <ul className="mt-2 space-y-2 text-sm text-slate-700">{reviews.map((item) => <li key={item.id} className="rounded-lg bg-slate-50 p-3">Version {item.version_number} · {item.decision === "acknowledged" ? "Review receipt recorded" : "Correction requested"} · {new Date(item.created_at).toLocaleString()}{item.note ? ` · ${item.note}` : ""}</li>)}</ul>
            </div>
          )}
          {selected.status === "Customer Acknowledged Review" && <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">Review receipt recorded. No tax authority submission or authorization was created.</p>}
        </section>
      )}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{message}</p>}
    </div>
  );
}
