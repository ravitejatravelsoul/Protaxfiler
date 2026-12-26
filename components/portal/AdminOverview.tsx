"use client";

import { Bars, Empty, Figures, Section } from "@/components/portal/widgets";
import { Feedback, money, useWorkflow } from "@/components/pg/shared";
import { formatTime } from "@/lib/format-time";
import type { AdminExtras } from "@/lib/portal-summaries";

type Metrics = {
  customers: number; newCustomers30d: number; activeApplications: number; completedApplications: number; requiringAttention: number;
  openLeads: number; openSupport: number; revenueCollectedCents: number; accountsReceivableCents: number;
  staffWorkload: Array<{ id: string; name: string; role: string; assigned_applications: number }>;
  filingStatuses: Array<{ tax_year: number; status: string; count: number }>;
  // Recorded by PostgreSQL only.
  leadStatuses?: Array<{ status: string; count: number }>;
  supportStatuses?: Array<{ status: string; priority: string; count: number }>;
  referralCredit?: { awarded: number; redeemed: number; available: number };
};

/** Business figures from stored records. Totals only: no tax or document contents. */
export default function AdminOverview({ billingHref }: { billingHref: string }) {
  const reports = useWorkflow<{ metrics: Metrics }>("resource=reports");
  const extras = useWorkflow<AdminExtras>("resource=admin-overview");
  const metrics = reports.data?.metrics;
  if (!metrics || !extras.data) return <div className="mt-6"><Feedback error={reports.error || extras.error} message="" />{!(reports.error || extras.error) && <p className="text-sm text-slate-600">Loading business figures…</p>}</div>;
  const support = new Map<string, number>();
  for (const item of metrics.supportStatuses ?? []) support.set(item.status, (support.get(item.status) ?? 0) + item.count);
  const converted = metrics.leadStatuses?.find((item) => item.status === "Converted")?.count ?? 0;
  const leads = metrics.leadStatuses?.reduce((sum, item) => sum + item.count, 0) ?? 0;
  return (
    <div className="mt-6 space-y-5">
      <Figures items={[
        { title: "Customers", value: metrics.customers, detail: `${metrics.newCustomers30d} new in 30 days`, href: "/customers" },
        { title: "Active applications", value: metrics.activeApplications, detail: `${metrics.completedApplications} completed`, href: "/queue" },
        { title: "Needs attention", value: metrics.requiringAttention, detail: "Customer or staff action", href: "/queue" },
        { title: "Open leads", value: metrics.openLeads, detail: leads ? `${converted} of ${leads} converted` : "No leads recorded", href: "/leads" },
        { title: "Open support", value: metrics.openSupport, detail: "Unresolved cases", href: "/support" },
        { title: "Accounts receivable", value: money(metrics.accountsReceivableCents), detail: "Recorded balances", href: billingHref },
        { title: "Test payments", value: money(metrics.revenueCollectedCents), detail: "No money moved", href: billingHref },
        { title: "Referral credit", value: metrics.referralCredit ? money(metrics.referralCredit.available) : "—", detail: metrics.referralCredit ? `${money(metrics.referralCredit.redeemed)} redeemed` : "Not recorded in this mode", href: "/referral-admin" },
      ]} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Customer registrations, last six months">
          <Bars empty="No registrations recorded." rows={extras.data.registrations.map((item) => ({ label: new Date(`${item.month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }), value: item.count }))} />
        </Section>
        <Section title="Applications by tax year and status" href="/reports" linkText="Full report">
          <Bars limit={12} empty="No application records." rows={metrics.filingStatuses.map((item) => ({ label: `${item.tax_year} · ${item.status}`, value: item.count }))} />
        </Section>
        <Section title="Staff workload" href="/staff" linkText="Manage staff">
          <Bars empty="No preparers or reviewers yet." limit={8} rows={metrics.staffWorkload.map((item) => ({ label: `${item.name} · ${item.role.replaceAll("_", " ")}`, value: item.assigned_applications }))} />
        </Section>
        <Section title="Leads and conversions" href="/leads" linkText="Open leads">
          <Bars empty="No leads recorded." rows={(metrics.leadStatuses ?? []).map((item) => ({ label: item.status, value: item.count }))} />
        </Section>
        <Section title="Support activity" href="/support" linkText="Open cases">
          <Bars empty="No support cases recorded." rows={[...support].map(([status, value]) => ({ label: status.replaceAll("_", " "), value }))} />
        </Section>
        <Section title="Recent audit activity" href="/audit" linkText="Audit log">
          {!extras.data.activity.length ? <Empty>No recorded events yet.</Empty> : <ul className="divide-y divide-navy/5">{extras.data.activity.map((item) => <li key={item.id} className="py-2 text-sm"><p className="break-words font-semibold">{item.action}</p><p className="text-xs text-slate-600">{item.actor_name} · {formatTime(item.created_at)}</p></li>)}</ul>}
        </Section>
      </div>
    </div>
  );
}
