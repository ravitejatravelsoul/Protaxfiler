"use client";

import { useEffect, useMemo, useState } from "react";

type Filing = { id: string; tax_year: number; filing_type: string; status: string; questionnaire_json: string };
type HouseholdMember = { application_id: string; member_type: "spouse" | "dependent"; first_name: string; last_name: string; relationship: string; details_json: string };
type Answers = { filingStatus?: string; incomeSources?: string[]; notes?: string; businessIncome?: string; rentalIncome?: string };
type Dependent = { firstName: string; lastName: string; relationship: "child" | "parent" | "other"; details: string };
const incomeOptions = ["W-2 wages", "Interest/dividends", "Self-employment", "Rental", "Retirement", "Education", "Other"];

function selectionData(filing: Filing, members: HouseholdMember[]) {
  const answers = JSON.parse(filing.questionnaire_json || "{}") as Answers;
  const filingMembers = members.filter((item) => item.application_id === filing.id);
  const spouse = filingMembers.find((item) => item.member_type === "spouse");
  const dependents = filingMembers.filter((item) => item.member_type === "dependent").map((item) => {
    let details = "";
    try {
      details = String((JSON.parse(item.details_json) as { notes?: string }).notes ?? "");
    } catch {
      details = "";
    }
    return { firstName: item.first_name, lastName: item.last_name, relationship: item.relationship as Dependent["relationship"], details };
  });
  return { answers, spouseFirstName: spouse?.first_name ?? "", spouseLastName: spouse?.last_name ?? "", dependents };
}

export default function TaxQuestionnaire() {
  const [filings, setFilings] = useState<Filing[]>([]);
  const [household, setHousehold] = useState<HouseholdMember[]>([]);
  const [filingId, setFilingId] = useState("");
  const [answers, setAnswers] = useState<Answers>({});
  const [spouseFirstName, setSpouseFirstName] = useState("");
  const [spouseLastName, setSpouseLastName] = useState("");
  const [dependents, setDependents] = useState<Dependent[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/workflows?resource=filings", { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not load filing workspaces.");
      const nextFilings = (result.filings ?? []) as Filing[];
      const nextHousehold = (result.household ?? []) as HouseholdMember[];
      setFilings(nextFilings);
      setHousehold(nextHousehold);
      if (nextFilings[0]) {
        const selected = selectionData(nextFilings[0], nextHousehold);
        setAnswers(selected.answers);
        setSpouseFirstName(selected.spouseFirstName);
        setSpouseLastName(selected.spouseLastName);
        setDependents(selected.dependents);
        setFilingId(nextFilings[0].id);
      }
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load filing workspaces."));
  }, []);

  function changeFiling(nextId: string) {
    const filing = filings.find((item) => item.id === nextId);
    if (!filing) return;
    try {
      const selected = selectionData(filing, household);
      setAnswers(selected.answers);
      setSpouseFirstName(selected.spouseFirstName);
      setSpouseLastName(selected.spouseLastName);
      setDependents(selected.dependents);
      setFilingId(nextId);
    } catch {
      setError("Saved questionnaire data could not be read.");
    }
  }

  const checklist = useMemo(() => {
    const incomeSources = new Set(answers.incomeSources ?? []);
    const items = ["Prior-year return, if available"];
    if (incomeSources.has("W-2 wages")) items.push("W-2 for each employer");
    if (incomeSources.has("Interest/dividends")) items.push("1099-INT and 1099-DIV statements");
    if (incomeSources.has("Self-employment")) items.push("Business income and expense records");
    if (incomeSources.has("Rental")) items.push("Rental income and expense records");
    if (incomeSources.has("Retirement")) items.push("1099-R and retirement statements");
    if (incomeSources.has("Education")) items.push("1098-T and education expense records");
    if (incomeSources.has("Other")) items.push("Other income records requested by your preparer");
    if (dependents.length) items.push("Dependent eligibility documents requested by your preparer");
    return items;
  }, [answers.incomeSources, dependents.length]);

  function setIncome(option: string, checked: boolean) {
    setAnswers((current) => {
      const existing = new Set(current.incomeSources ?? []);
      if (checked) existing.add(option); else existing.delete(option);
      return { ...current, incomeSources: [...existing] };
    });
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!filingId) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "questionnaire.save",
          data: {
            filingId,
            answers,
            household: {
              spouse: spouseFirstName || spouseLastName ? { firstName: spouseFirstName, lastName: spouseLastName, relationship: "spouse" } : null,
              dependents,
            },
          },
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not save questionnaire.");
      setMessage(result.message ?? "Questionnaire saved.");
      const refresh = await fetch("/api/workflows?resource=filings", { cache: "no-store" });
      const refreshed = await refresh.json();
      if (!refresh.ok) throw new Error(refreshed.error ?? "Questionnaire saved, but reload failed.");
      setFilings(refreshed.filings ?? []);
      setHousehold(refreshed.household ?? []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save questionnaire.");
    } finally {
      setBusy(false);
    }
  }

  async function submitFiling() {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "filing.submit", data: { filingId } }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not submit filing.");
      setMessage(result.message);
      setFilings((current) => current.map((item) => item.id === filingId ? { ...item, status: "Submitted" } : item));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not submit filing.");
    } finally {
      setBusy(false);
    }
  }

  function updateDependent(index: number, key: keyof Dependent, value: string) {
    setDependents((current) => current.map((item, position) => position === index ? { ...item, [key]: value } : item));
  }

  return (
    <div className="mt-7 space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
        <label className="block text-sm font-semibold text-slate-700">Filing workspace
          <select value={filingId} onChange={(event) => changeFiling(event.target.value)} required className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
            <option value="" disabled>Select a tax-year filing</option>
            {filings.map((item) => <option key={item.id} value={item.id}>{item.tax_year} · {item.filing_type} · {item.status}</option>)}
          </select>
        </label>
        {!filings.length && <p className="mt-3 text-sm text-slate-600">Start a filing first to save a tax-year questionnaire.</p>}
      </section>
      {filingId && (
        <form onSubmit={save} className="rounded-xl border border-slate-200 bg-white p-5 md:p-6">
          <h2 className="font-bold text-[#102a43]">Tax-year questionnaire</h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-semibold text-slate-700">Filing status
              <select value={answers.filingStatus ?? ""} onChange={(event) => setAnswers({ ...answers, filingStatus: event.target.value })} required className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3">
                <option value="" disabled>Select filing status</option><option>Single</option><option>Married filing jointly</option><option>Married filing separately</option><option>Head of household</option><option>Qualifying surviving spouse</option>
              </select>
            </label>
            <fieldset className="text-sm font-semibold text-slate-700 sm:col-span-2">
              <legend>Income sources that may apply</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {incomeOptions.map((item) => <label key={item} className="flex items-center gap-2 rounded-lg bg-slate-50 p-3 font-normal"><input type="checkbox" checked={(answers.incomeSources ?? []).includes(item)} onChange={(event) => setIncome(item, event.target.checked)}/>{item}</label>)}
              </div>
            </fieldset>
            {answers.incomeSources?.includes("Self-employment") && <label className="block text-sm font-semibold text-slate-700 sm:col-span-2">Self-employment context<textarea value={answers.businessIncome ?? ""} onChange={(event) => setAnswers({ ...answers, businessIncome: event.target.value })} maxLength={2000} rows={3} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-normal"/></label>}
            {answers.incomeSources?.includes("Rental") && <label className="block text-sm font-semibold text-slate-700 sm:col-span-2">Rental context<textarea value={answers.rentalIncome ?? ""} onChange={(event) => setAnswers({ ...answers, rentalIncome: event.target.value })} maxLength={2000} rows={3} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-normal"/></label>}
            <label className="block text-sm font-semibold text-slate-700 sm:col-span-2">Notes for your preparer<textarea value={answers.notes ?? ""} onChange={(event) => setAnswers({ ...answers, notes: event.target.value })} maxLength={4000} rows={4} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-normal"/></label>
          </div>

          <section className="mt-6 border-t border-slate-100 pt-5">
            <h3 className="font-semibold text-[#102a43]">Spouse information</h3>
            <p className="mt-1 text-xs text-slate-500">Local synthetic testing only; do not enter real taxpayer information.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-semibold text-slate-700">First name<input value={spouseFirstName} onChange={(event) => setSpouseFirstName(event.target.value)} maxLength={80} className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label>
              <label className="text-sm font-semibold text-slate-700">Last name<input value={spouseLastName} onChange={(event) => setSpouseLastName(event.target.value)} maxLength={80} className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label>
            </div>
          </section>

          <section className="mt-6 border-t border-slate-100 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold text-[#102a43]">Dependents</h3><button type="button" disabled={dependents.length >= 20} onClick={() => setDependents([...dependents, { firstName: "", lastName: "", relationship: "child", details: "" }])} className="rounded-lg border border-blue-200 px-3 py-2 text-sm font-semibold text-blue-800 disabled:opacity-50">Add dependent</button></div>
            <div className="mt-3 space-y-4">{dependents.map((dependent, index) => <div key={index} className="grid gap-3 rounded-lg bg-slate-50 p-4 sm:grid-cols-2">
              <label className="text-sm font-semibold text-slate-700">First name<input value={dependent.firstName} onChange={(event) => updateDependent(index, "firstName", event.target.value)} maxLength={80} required className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label>
              <label className="text-sm font-semibold text-slate-700">Last name<input value={dependent.lastName} onChange={(event) => updateDependent(index, "lastName", event.target.value)} maxLength={80} required className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3"/></label>
              <label className="text-sm font-semibold text-slate-700">Relationship<select value={dependent.relationship} onChange={(event) => updateDependent(index, "relationship", event.target.value)} className="mt-2 h-11 w-full rounded-lg border border-slate-300 bg-white px-3"><option value="child">Child</option><option value="parent">Parent</option><option value="other">Other</option></select></label>
              <label className="text-sm font-semibold text-slate-700">Notes<textarea value={dependent.details} onChange={(event) => updateDependent(index, "details", event.target.value)} maxLength={300} rows={2} className="mt-2 w-full rounded-lg border border-slate-300 p-3 font-normal"/></label>
              <button type="button" onClick={() => setDependents(dependents.filter((_, position) => position !== index))} className="justify-self-start text-sm font-semibold text-red-700 underline sm:col-span-2">Remove dependent</button>
            </div>)}</div>
          </section>

          <section className="mt-6 rounded-lg border border-blue-100 bg-blue-50 p-4">
            <h3 className="font-semibold text-blue-950">Your personalized document checklist</h3>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-blue-900">{checklist.map((item) => <li key={item}>{item}</li>)}</ul>
            <p className="mt-2 text-xs leading-5 text-blue-900">Checklist guidance is generic and does not determine filing eligibility or replace professional advice.</p>
          </section>

          {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          {message && <p role="status" className="mt-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{message}</p>}
          <div className="mt-5 flex flex-wrap gap-3">
            <button disabled={busy} className="rounded-lg bg-[#2563eb] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{busy ? "Saving…" : "Save and resume later"}</button>
            <button type="button" disabled={busy || !answers.filingStatus || !(answers.incomeSources?.length)} onClick={() => void submitFiling()} className="rounded-lg border border-blue-200 px-4 py-2.5 text-sm font-semibold text-blue-900 disabled:opacity-50">Submit for professional review</button>
          </div>
          <p className="mt-3 text-xs leading-5 text-slate-500">Submitting sends the local application to its assigned professional workflow. It does not prepare or transmit a tax return.</p>
        </form>
      )}
    </div>
  );
}
