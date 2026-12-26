"use client";

import Link from "next/link";
import { Bars, Empty, Figures, Section } from "@/components/portal/widgets";
import { Feedback, useWorkflow } from "@/components/pg/shared";
import type { StaffSummary } from "@/lib/portal-summaries";

const open = (applicationId: string, tab: string) => `/queue?applicationId=${applicationId}&tab=${tab}`;

export default function StaffOverview() {
  const { data, error } = useWorkflow<StaffSummary>("resource=staff-summary");
  if (!data) return <div className="mt-6"><Feedback error={error} message="" />{!error && <p className="text-sm text-slate-600">Loading your workload…</p>}</div>;
  const stage = (status: string) => data.stages.find((item) => item.status === status)?.count ?? 0;
  const total = data.stages.reduce((sum, item) => sum + item.count, 0);
  return (
    <div className="mt-6 space-y-5">
      <Figures items={[
        { title: "My applications", value: total, detail: "Within your access", href: "/queue" },
        { title: "Documents to review", value: data.pendingDocumentCount, detail: "Waiting for a decision", href: data.pendingDocuments[0] ? open(data.pendingDocuments[0].application_id, "documents") : "/review" },
        { title: "Open tasks", value: data.taskCount, detail: "Preparation checklist items", href: "/tasks" },
        { title: "Awaiting quality review", value: stage("Ready for Quality Review") + stage("In Quality Review"), detail: "Second-person review", href: "/queue?status=Ready%20for%20Quality%20Review" },
      ]} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Application stages">
          <Bars limit={12} empty="No applications are assigned to you." rows={data.stages.map((item) => ({ label: item.status, value: item.count, href: `/queue?status=${encodeURIComponent(item.status)}` }))} />
        </Section>
        <Section title="Pending document reviews">
          {!data.pendingDocuments.length ? <Empty>No documents are waiting for review.</Empty> : <ul className="divide-y divide-navy/5">{data.pendingDocuments.map((item, index) => <li key={index} className="py-2 text-sm"><Link href={open(item.application_id, "documents")} className="font-semibold text-brand-800 underline">{item.category} · {item.customer_name} · {item.tax_year}</Link></li>)}</ul>}
        </Section>
        <Section title="Messages needing attention">
          {!data.unreadFilings.length ? <Empty>No unread customer messages.</Empty> : <ul className="divide-y divide-navy/5">{data.unreadFilings.map((item) => <li key={item.application_id} className="py-2 text-sm"><Link href={open(item.application_id, "messages")} className="font-semibold text-brand-800 underline">{item.customer_name} · {item.tax_year} · {item.unread} unread</Link></li>)}</ul>}
        </Section>
        <Section title="Upcoming appointments">
          {!data.appointments.length ? <Empty>No upcoming appointments.</Empty> : <ul className="divide-y divide-navy/5">{data.appointments.map((item) => <li key={item.id} className="py-2 text-sm"><span className="font-semibold">{item.contact_name}</span> · {item.local_time} <span className="text-slate-600">{item.timezone}</span></li>)}</ul>}
        </Section>
      </div>
    </div>
  );
}
