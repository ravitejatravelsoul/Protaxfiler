"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, Field, Loading } from "@/components/portal/ui";
import { Empty, StatusBadge } from "@/components/portal/widgets";
import { area, Feedback, input, label, primary, secondary } from "@/components/pg/shared";
import { formatTime } from "@/lib/format-time";

type Filing = { id: string; tax_year: number; filing_type: string; status: string };
type PreparedDocument = { id: string; category: string; safe_name: string; mime_type: string; status: string; review_note: string | null };
type Review = { id: string; version_number: number; stage: string; decision: string; note: string; created_at: string };

const stages = ["Preparation", "Quality review", "Your review", "Receipt recorded"];
const stageOf: Record<string, number> = { "Ready for Quality Review": 1, "In Quality Review": 1, "Ready for Customer Review": 2, "Customer Acknowledged Review": 4, "Completed": 4 };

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
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch("/api/workflows?resource=filings", { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load filing workspaces.");
      const list = (result.filings ?? []) as Filing[];
      setFilings(list);
      setFilingId(list.find((item) => item.status === "Ready for Customer Review")?.id ?? list[0]?.id ?? "");
      setLoaded(true);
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
    if (!window.confirm("Record that you have received this review copy? This is not a signature or filing authorization.")) return;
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
  const stage = stageOf[selected?.status ?? ""] ?? 0;
  const awaiting = selected?.status === "Ready for Customer Review" && returnDocuments.length > 0;
  const earlier = documents.filter((item) => item.status !== "approved" && reviews.some((review) => review.decision === "acknowledged" && item.safe_name === `Prepared return v${review.version_number}`));

  if (!loaded) return <div className="mt-7">{error ? <Feedback error={error} message="" /> : <Loading>Loading your return…</Loading>}</div>;
  if (!filings.length) return <div className="mt-7"><Card title="No return to review yet"><Empty>No filing workspaces are available. <Link href="/new-filing" className="font-bold text-brand-800 underline">Start a filing</Link></Empty></Card></div>;

  return (
    <div className="mt-7 space-y-5">
      <Card title="Your filing" actions={selected && <StatusBadge status={selected.status} />}>
        <label className={label}>Filing workspace
          <select value={filingId} onChange={(event) => { setFilingId(event.target.value); setMessage(""); setError(""); }} required className={input}>
            {filings.map((item) => <option key={item.id} value={item.id}>{item.tax_year} · {item.filing_type} · {item.status}</option>)}
          </select>
        </label>
        <ol aria-label="Review progress" className="mt-4 grid gap-2 sm:grid-cols-4">{stages.map((name, index) => (
          <li key={name} aria-current={index === stage ? "step" : undefined} className={`rounded-lg border px-3 py-2 text-sm font-bold ${index < stage ? "border-brand-600 bg-mint text-navy" : index === stage ? "border-navy bg-white text-navy" : "border-navy/10 text-slate-600"}`}>
            <span aria-hidden="true">{index < stage ? "✓ " : `${index + 1}. `}</span>{name}{index < stage && <span className="sr-only"> (complete)</span>}
          </li>
        ))}</ol>
      </Card>

      {selected && (
        <>
          <Card title={`Prepared return · ${selected.tax_year}`} description="This receipt records only that you received the review copy. It is not a signature, consent, or legal filing authorization.">
            {returnDocuments.length ? <ul className="space-y-3">{returnDocuments.map((item) => (
              <li key={item.id} className="rounded-lg border border-navy/10 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold text-navy">{item.safe_name}</p><StatusBadge status="approved" /></div>
                {item.review_note && <p className="mt-1 text-sm text-slate-700">{item.review_note}</p>}
                <a href={`/api/documents/${item.id}`} className={`${secondary} mt-3 inline-block`}>Download approved return copy</a>
              </li>
            ))}</ul> : <Empty>No return copy has completed staff review for this filing. You will be notified when there is something to look at.</Empty>}
            {versioned && earlier.length > 0 && (
              <div className="mt-4">
                <h3 className="text-sm font-semibold text-slate-700">Versions you acknowledged earlier</h3>
                <ul className="mt-1 space-y-1">{earlier.map((item) => <li key={item.id}><a href={`/api/documents/${item.id}`} className="text-sm font-semibold text-brand-800 underline">Download {item.safe_name} (replaced)</a></li>)}</ul>
              </div>
            )}
            {selected.status === "Customer Acknowledged Review" && <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">Review receipt recorded. No tax authority submission or authorization was created.</p>}
          </Card>

          {awaiting && (
            <Card title="Your decision" description="Download and read the copy first. Then confirm you received it, or say what needs to change.">
              <button type="button" disabled={busy} onClick={() => void acknowledge()} className={primary}>{busy ? "Saving…" : "Acknowledge receipt of review copy"}</button>
              {versioned && (
                <form onSubmit={(event) => void requestCorrection(event)} className="mt-5 border-t border-navy/10 pt-4">
                  <Field label="What needs to be corrected?"><textarea value={correction} onChange={(event) => setCorrection(event.target.value)} required maxLength={1000} rows={3} className={area} /></Field>
                  <button disabled={busy} className={`${secondary} mt-3`}>Request a correction</button>
                </form>
              )}
            </Card>
          )}

          <Feedback error={error} message={message} />

          {versioned && reviews.length > 0 && (
            <Card title="Your review history">
              <ul className="space-y-2 text-sm text-slate-800">{reviews.map((item) => <li key={item.id} className="rounded-lg border border-navy/10 p-3">Version {item.version_number} · {item.decision === "acknowledged" ? "Review receipt recorded" : "Correction requested"} · {formatTime(item.created_at)}{item.note ? ` · ${item.note}` : ""}</li>)}</ul>
            </Card>
          )}
          <p className="text-sm text-slate-700">Questions about a figure? <Link href="/messages" className="font-bold text-brand-800 underline">Send your tax professional a secure message</Link>.</p>
        </>
      )}
    </div>
  );
}
