"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Card, Facts, Field, Loading, Progress } from "@/components/portal/ui";
import { Empty, StatusBadge } from "@/components/portal/widgets";
import FilingInformation from "@/components/pg/FilingInformation";
import { area, Feedback, input, label, primary, secondary } from "@/components/pg/shared";

type Filing = { id: string; tax_year: number; filing_type: string; status: string; questionnaire_json: string };
type HouseholdMember = { application_id: string; member_type: "spouse" | "dependent"; first_name: string; last_name: string; relationship: string; details_json: string };
type Answers = { filingStatus?: string; incomeSources?: string[]; notes?: string; businessIncome?: string; rentalIncome?: string };
type Dependent = { firstName: string; lastName: string; relationship: "child" | "parent" | "other"; details: string };
const incomeOptions = ["W-2 wages", "Interest/dividends", "Self-employment", "Rental", "Retirement", "Education", "Other"];
const filingStatuses = ["Single", "Married filing jointly", "Married filing separately", "Head of household", "Qualifying surviving spouse"];
const steps = ["Filing status", "Income", "Household", "Review and submit"];
const editableStatuses = ["Draft", "In Progress", "Awaiting Customer Documents"];

/** The first step that still needs an answer, so returning customers resume where they stopped. */
function firstIncomplete(answers: Answers) {
  if (!answers.filingStatus) return 0;
  return answers.incomeSources?.length ? 3 : 1;
}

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

export default function TaxQuestionnaire({ postgres = false }: { postgres?: boolean }) {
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
  const [step, setStep] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [loaded, setLoaded] = useState(false);

  // Leaving with unsaved answers asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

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
        setStep(firstIncomplete(selected.answers));
      }
      setLoaded(true);
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load filing workspaces."));
  }, []);

  function changeFiling(nextId: string) {
    const filing = filings.find((item) => item.id === nextId);
    if (!filing) return;
    if (dirty && !window.confirm("Switch filings and discard the answers you have not saved?")) return;
    try {
      const selected = selectionData(filing, household);
      setAnswers(selected.answers);
      setSpouseFirstName(selected.spouseFirstName);
      setSpouseLastName(selected.spouseLastName);
      setDependents(selected.dependents);
      setFilingId(nextId);
      setStep(firstIncomplete(selected.answers));
      setDirty(false);
      setMessage("");
      setError("");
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
    setDirty(true);
    setAnswers((current) => {
      const existing = new Set(current.incomeSources ?? []);
      if (checked) existing.add(option); else existing.delete(option);
      return { ...current, incomeSources: [...existing] };
    });
  }

  /** What stops this step being left, in words the person can act on. */
  function problemWith(index: number) {
    if (index === 0 && !answers.filingStatus) return "Choose a filing status to continue.";
    if (index === 1 && !answers.incomeSources?.length) return "Select at least one income source to continue.";
    if (index === 2 && Boolean(spouseFirstName.trim()) !== Boolean(spouseLastName.trim())) return "Enter both spouse names or leave both blank.";
    if (index === 2 && dependents.some((item) => !item.firstName.trim() || !item.lastName.trim())) return "Each dependent needs a first and last name, or remove the entry.";
    return "";
  }

  async function save(): Promise<boolean> {
    if (!filingId) return false;
    const problem = problemWith(2);
    if (problem) { setStep(2); setMessage(""); setError(problem); return false; }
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
      setDirty(false);
      const refresh = await fetch("/api/workflows?resource=filings", { cache: "no-store" });
      const refreshed = await refresh.json();
      if (!refresh.ok) throw new Error(refreshed.error ?? "Questionnaire saved, but reload failed.");
      setFilings(refreshed.filings ?? []);
      setHousehold(refreshed.household ?? []);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save questionnaire.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Moving between steps saves what has changed, so progress is kept without a separate action. */
  async function goTo(next: number) {
    const problem = next > step ? problemWith(step) : "";
    if (problem) { setMessage(""); setError(problem); return; }
    if (editable && dirty && !(await save())) return;
    setError("");
    setStep(next);
  }

  async function submitFiling() {
    if (!window.confirm("Submit this filing for professional review? Your answers are locked while it is reviewed.")) return;
    if (dirty && !(await save())) return;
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
    setDirty(true);
    setDependents((current) => current.map((item, position) => position === index ? { ...item, [key]: value } : item));
  }

  const selected = filings.find((item) => item.id === filingId);
  const editable = editableStatuses.includes(selected?.status ?? "");
  const done = [Boolean(answers.filingStatus), Boolean(answers.incomeSources?.length), Boolean(answers.filingStatus && answers.incomeSources?.length && !problemWith(2)), Boolean(selected && !editable)];
  const change = (next: Answers) => { setDirty(true); setAnswers(next); };

  if (!loaded) return <div className="mt-7">{error ? <Feedback error={error} message="" /> : <Loading>Loading your questionnaire…</Loading>}</div>;
  if (!filings.length) return <div className="mt-7"><Card title="Start a filing first"><Empty>The questionnaire belongs to a tax-year filing. <Link href="/new-filing" className="font-bold text-brand-800 underline">Start a filing</Link></Empty></Card></div>;

  return (
    <div className="mt-7 space-y-5">
      <Card title="Your filing" actions={selected && <StatusBadge status={selected.status} />}>
        <label className={label}>Filing workspace
          <select value={filingId} onChange={(event) => changeFiling(event.target.value)} required className={input}>
            {filings.map((item) => <option key={item.id} value={item.id}>{item.tax_year} · {item.filing_type} · {item.status}</option>)}
          </select>
        </label>
        <div className="mt-4"><Progress label="Questionnaire progress" done={done.slice(0, 3).filter(Boolean).length} total={3} /></div>
        {postgres && <p className="mt-3 text-sm"><a href="#filing-information" className="font-bold text-brand-800 underline">Review your filing information</a> before submitting.</p>}
        {!editable && <p className="mt-3 rounded-lg bg-mint/60 p-3 text-sm text-slate-800">This filing has been submitted, so these answers can no longer be changed. Send your tax professional a <Link href="/messages" className="font-bold underline">secure message</Link> if something is wrong.</p>}
      </Card>

      <nav aria-label="Questionnaire steps">
        <ol className="grid gap-2 sm:grid-cols-4">{steps.map((name, index) => (
          <li key={name}>
            <button type="button" disabled={busy} aria-current={step === index ? "step" : undefined} onClick={() => void goTo(index)}
              className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-sm font-bold ${step === index ? "border-brand-600 bg-mint text-navy" : "border-navy/15 bg-white text-slate-700"}`}>
              <span aria-hidden="true" className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs ${done[index] ? "bg-brand-600 text-white" : "bg-slate-200 text-slate-700"}`}>{done[index] ? "✓" : index + 1}</span>
              {name}{done[index] && <span className="sr-only"> (complete)</span>}
            </button>
          </li>
        ))}</ol>
      </nav>

      {/* Editing clears the last message, so a corrected field is not still reported as wrong. */}
      <form noValidate onInput={() => setError("")} onSubmit={(event) => { event.preventDefault(); void save(); }} className="space-y-5">
        <fieldset disabled={!editable} className="min-w-0 space-y-5">
          <div hidden={step !== 0}>
            <Card title="How will you file?" description="Choose the status you expect to use. Your preparer confirms it during review.">
              <label className={label}>Filing status
                <select value={answers.filingStatus ?? ""} onChange={(event) => change({ ...answers, filingStatus: event.target.value })} required className={input}>
                  <option value="" disabled>Select filing status</option>{filingStatuses.map((item) => <option key={item}>{item}</option>)}
                </select>
              </label>
            </Card>
          </div>

          <div hidden={step !== 1}>
            <Card title="What income did you have?" description="Select every source that may apply. No amounts are needed here.">
              <fieldset>
                <legend className="text-sm font-semibold text-slate-700">Income sources that may apply</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {incomeOptions.map((item) => <label key={item} className="flex items-center gap-2 rounded-lg border border-navy/10 p-3 text-sm"><input type="checkbox" checked={(answers.incomeSources ?? []).includes(item)} onChange={(event) => setIncome(item, event.target.checked)} />{item}</label>)}
                </div>
              </fieldset>
              {answers.incomeSources?.includes("Self-employment") && <Field label="Self-employment context" className="mt-4"><textarea value={answers.businessIncome ?? ""} onChange={(event) => change({ ...answers, businessIncome: event.target.value })} maxLength={2000} rows={3} className={area} /></Field>}
              {answers.incomeSources?.includes("Rental") && <Field label="Rental context" className="mt-4"><textarea value={answers.rentalIncome ?? ""} onChange={(event) => change({ ...answers, rentalIncome: event.target.value })} maxLength={2000} rows={3} className={area} /></Field>}
            </Card>
          </div>

          <div hidden={step !== 2} className="space-y-5">
            <Card title="Your household" description="Use fictional names only. Do not enter identification numbers.">
              <section>
                <h3 className="font-semibold text-navy">Spouse information</h3>
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  <Field label="First name"><input value={spouseFirstName} onChange={(event) => { setDirty(true); setSpouseFirstName(event.target.value); }} maxLength={80} className={input} /></Field>
                  <Field label="Last name"><input value={spouseLastName} onChange={(event) => { setDirty(true); setSpouseLastName(event.target.value); }} maxLength={80} className={input} /></Field>
                </div>
              </section>
              <section className="mt-6 border-t border-navy/10 pt-5">
                <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold text-navy">Dependents</h3><button type="button" disabled={dependents.length >= 20} onClick={() => { setDirty(true); setDependents([...dependents, { firstName: "", lastName: "", relationship: "child", details: "" }]); }} className={secondary}>Add dependent</button></div>
                {!dependents.length && <p className="mt-2 text-sm text-slate-600">No dependents added.</p>}
                <div className="mt-3 space-y-4">{dependents.map((dependent, index) => <div key={index} role="group" aria-label={`Dependent ${index + 1}`} className="grid gap-3 rounded-lg border border-navy/10 p-4 sm:grid-cols-2">
                  <Field label="First name"><input value={dependent.firstName} onChange={(event) => updateDependent(index, "firstName", event.target.value)} maxLength={80} required className={input} /></Field>
                  <Field label="Last name"><input value={dependent.lastName} onChange={(event) => updateDependent(index, "lastName", event.target.value)} maxLength={80} required className={input} /></Field>
                  <Field label="Relationship"><select value={dependent.relationship} onChange={(event) => updateDependent(index, "relationship", event.target.value)} className={input}><option value="child">Child</option><option value="parent">Parent</option><option value="other">Other</option></select></Field>
                  <Field label="Notes"><textarea value={dependent.details} onChange={(event) => updateDependent(index, "details", event.target.value)} maxLength={300} rows={2} className={area} /></Field>
                  <button type="button" onClick={() => { setDirty(true); setDependents(dependents.filter((_, position) => position !== index)); }} className="justify-self-start text-sm font-semibold text-red-800 underline sm:col-span-2">Remove dependent</button>
                </div>)}</div>
              </section>
            </Card>
          </div>

          <div hidden={step !== 3} className="space-y-5">
            <Card title="Check your answers">
              <Facts items={[
                { label: "Selected filing status", value: answers.filingStatus },
                { label: "Selected income", value: (answers.incomeSources ?? []).join(", ") },
                { label: "Spouse", value: `${spouseFirstName} ${spouseLastName}`.trim() || "None" },
                { label: "Dependents", value: dependents.map((item) => `${item.firstName} ${item.lastName}`.trim()).filter(Boolean).join(", ") || "None" },
              ]} />
              <Field label="Notes for your preparer" className="mt-4"><textarea value={answers.notes ?? ""} onChange={(event) => change({ ...answers, notes: event.target.value })} maxLength={4000} rows={4} className={area} /></Field>
            </Card>
            <Card title="Your personalized document checklist" description="Generic guidance; it does not determine eligibility or replace professional advice.">
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-800">{checklist.map((item) => <li key={item}>{item}</li>)}</ul>
              <p className="mt-3 text-sm"><Link href="/documents" className="font-bold text-brand-800 underline">Upload these documents</Link></p>
            </Card>
          </div>
        </fieldset>

        <Feedback error={error} message={message} />

        {editable && (
          <div className="rounded-xl border border-navy/10 bg-white p-4">
            <p aria-live="polite" className="mb-3 text-sm font-semibold text-slate-700">{busy ? "Saving…" : dirty ? "You have unsaved changes." : "Your answers are saved."}</p>
            <div className="flex flex-wrap gap-3">
              {step > 0 && <button type="button" disabled={busy} onClick={() => void goTo(step - 1)} className={secondary}>Back</button>}
              {step < 3 && <button type="button" disabled={busy} onClick={() => void goTo(step + 1)} className={primary}>Save and continue</button>}
              <button type="submit" disabled={busy} className={secondary}>Save and resume later</button>
              {step === 3 && <button type="button" disabled={busy || !answers.filingStatus || !(answers.incomeSources?.length)} onClick={() => void submitFiling()} className={primary}>Submit for professional review</button>}
            </div>
            {step === 3 && <p className="mt-3 text-xs text-slate-600">Submitting sends the application to its assigned professional. It does not prepare or transmit a tax return.</p>}
          </div>
        )}
      </form>

      {postgres && selected && (
        <FilingInformation key={selected.id} filingId={selected.id} taxYear={selected.tax_year} status={selected.status}
          onStatusChange={() => setFilings((current) => current.map((item) => item.id === selected.id ? { ...item, status: "Needs Preparation Changes" } : item))} />
      )}
    </div>
  );
}
