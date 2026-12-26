"use client";

import { Card, Facts } from "@/components/portal/ui";
import { Empty, StatusBadge } from "@/components/portal/widgets";
import { formatTime } from "@/lib/format-time";
import { describe, humanize, isSensitive, mask, parseRecord, redact } from "@/lib/sensitive";
import { useState } from "react";

// Read-only presentations of one case. Stored JSON is always shown as labelled text.

export type Household = { member_type: string; first_name: string; last_name: string; relationship: string; details_json: string };
export type CaseDocument = { id: string; category: string; safe_name: string; status: string; review_note: string | null; version_number: number; mime_type: string };
export type History = { event_type: string; from_status: string | null; to_status: string | null; details_json: string; created_at: string };

const profileOrder = ["firstName", "lastName", "email", "phone", "occupation", "address", "city", "state", "postalCode"];

/** A value that stays masked until the person asks to see it. */
function Protected({ name, value }: { name: string; value: string }) {
  const [shown, setShown] = useState(false);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span>{shown ? value : mask(name, value)}</span>
      <button type="button" aria-pressed={shown} onClick={() => setShown(!shown)} className="text-xs font-bold text-brand-800 underline">
        {shown ? "Hide" : "Show"} <span className="sr-only">{humanize(name).toLowerCase()}</span>
      </button>
    </span>
  );
}

const fact = (key: string, value: unknown) => ({
  label: humanize(key),
  value: isSensitive(key) && typeof value !== "object" && value ? <Protected name={key} value={String(value)} /> : describe(value),
});

export function TaxpayerPanel({ taxpayerJson, household }: { taxpayerJson: string; household: Household[] }) {
  const profile = parseRecord(taxpayerJson);
  const keys = [...profileOrder.filter((key) => key in profile), ...Object.keys(profile).filter((key) => !profileOrder.includes(key))];
  return (
    <>
      <Card title="Taxpayer details" description="Sensitive values are hidden until you choose to show them.">
        {keys.length ? <Facts items={keys.map((key) => fact(key, profile[key]))} />
          : <Empty>No profile details are attached to this case. A customer&apos;s own profile stays private to them, so ask for anything you need by secure message.</Empty>}
      </Card>
      <Card title="Household">
        {!household.length ? <Empty>No spouse or dependent information saved.</Empty> : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {household.map((member, index) => {
              const notes = describe(parseRecord(member.details_json).notes);
              return (
                <li key={index} className="min-w-0 rounded-lg border border-navy/10 p-3">
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-600">{member.member_type === "spouse" ? "Spouse" : `Dependent · ${member.relationship}`}</p>
                  <p className="mt-0.5 font-semibold text-navy">{member.first_name} {member.last_name}</p>
                  {notes && <p className="mt-1 text-sm text-slate-700">{notes}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}

const known = ["filingStatus", "incomeSources", "businessIncome", "rentalIncome", "notes"];
const incomeSources = (answers: Record<string, unknown>) => Array.isArray(answers.incomeSources) ? answers.incomeSources.map(String) : describe(answers.incomeSources) ? [describe(answers.incomeSources)] : [];

export function QuestionnairePanel({ questionnaireJson }: { questionnaireJson: string }) {
  const answers = parseRecord(questionnaireJson);
  const other = Object.keys(answers).filter((key) => !known.includes(key));
  if (!Object.keys(answers).length) return <Card title="Questionnaire responses"><Empty>The customer has not answered the questionnaire yet.</Empty></Card>;
  return (
    <Card title="Questionnaire responses" description="As entered by the customer.">
      <Facts items={[
        { label: "Filing status", value: describe(answers.filingStatus) },
        { label: "Income sources selected", value: incomeSources(answers).join(", ") },
        { label: "Notes for the preparer", value: describe(answers.notes) },
        ...other.map((key) => fact(key, answers[key])),
      ]} />
    </Card>
  );
}

const incomeForms: Record<string, string> = { "W-2 wages": "W-2", "Interest/dividends": "1099", "Retirement": "1099", "Self-employment": "Other supporting document", "Rental": "Other supporting document", "Education": "1098" };
const deductionCategories = ["1098", "Mortgage interest", "Charitable contributions", "Other supporting document"];

export function IncomePanel({ questionnaireJson, documents }: { questionnaireJson: string; documents: CaseDocument[] }) {
  const answers = parseRecord(questionnaireJson);
  const sources = incomeSources(answers);
  const current = documents.filter((item) => item.status !== "superseded" && item.category !== "Prepared return");
  const count = (category: string) => current.filter((item) => item.category === category && item.status !== "rejected").length;
  const context: Record<string, string> = { "Self-employment": redact(String(answers.businessIncome ?? "")), "Rental": redact(String(answers.rentalIncome ?? "")) };
  return (
    <>
      <Card title="Income reported" description="Sources the customer selected. No amounts are collected or calculated here.">
        {!sources.length ? <Empty>No income sources have been selected.</Empty> : (
          <table className="stack-table w-full text-left text-sm">
            <thead><tr className="border-b border-navy/15 text-xs uppercase text-slate-600"><th scope="col" className="py-2 pr-3">Source</th><th scope="col" className="py-2 pr-3">Customer&apos;s description</th><th scope="col" className="py-2">Supporting files</th></tr></thead>
            <tbody className="divide-y divide-navy/5">{sources.map((source) => {
              const form = incomeForms[source];
              return <tr key={source}><td data-label="Source" className="py-2 pr-3 font-semibold">{source}</td><td data-label="Customer's description" className="py-2 pr-3">{context[source] || "—"}</td><td data-label="Supporting files" className="py-2">{form ? `${count(form)} × ${form}` : "Ask the customer"}</td></tr>;
            })}</tbody>
          </table>
        )}
      </Card>
      <Card title="Deductions and credits" description="Supporting files on the case, by category.">
        <Facts items={deductionCategories.map((category) => ({ label: category, value: count(category) ? `${count(category)} file${count(category) === 1 ? "" : "s"}` : "None uploaded" }))} />
      </Card>
    </>
  );
}

export function HistoryPanel({ events }: { events: History[] }) {
  return (
    <Card title="Application status history">
      {!events.length ? <Empty>No status events yet.</Empty> : (
        <ol className="space-y-3">{events.map((event, index) => (
          <li key={`${event.event_type}-${index}`} className="border-l-2 border-brand-200 pl-3 text-sm">
            <p className="font-semibold text-navy">{humanize(event.event_type.replaceAll(".", " "))}</p>
            {(event.from_status || event.to_status) && <p className="mt-0.5">{event.from_status && <><StatusBadge status={event.from_status} /> <span aria-label="to">→</span> </>}{event.to_status && <StatusBadge status={event.to_status} />}</p>}
            <p className="text-xs text-slate-600">{formatTime(event.created_at)}</p>
          </li>
        ))}</ol>
      )}
    </Card>
  );
}
