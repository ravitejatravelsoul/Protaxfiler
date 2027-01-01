import { Check, FolderLock, MessageSquareText } from "lucide-react";

const steps = [
  { icon: FolderLock, title: "Organize documents", body: "Keep records with the tax year they belong to." },
  { icon: MessageSquareText, title: "Answer questions", body: "Work through requests and messages in one place." },
  { icon: Check, title: "Review before delivery", body: "A prepared return goes through a separate review step." },
];

export default function RefundShowcase() {
  return (
    <section aria-label="Tax return preparation steps" data-testid="refund-showcase" className="rounded-xl border border-navy/10 bg-white p-5 shadow-lift sm:p-6">
      <p className="eyebrow">A clearer process</p>
      <h2 className="mt-1 text-lg font-semibold text-navy">From documents to review</h2>
      <ol className="mt-4 space-y-4">
        {steps.map(({ icon: Icon, title, body }, index) => (
          <li key={title} className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-mint text-brand-700" aria-hidden="true"><Icon size={18} /></span>
            <div><p className="font-semibold text-slate-800">{index + 1}. {title}</p><p className="text-sm leading-5 text-slate-600">{body}</p></div>
          </li>
        ))}
      </ol>
      <p className="mt-4 border-t border-navy/10 pt-3 text-xs leading-5 text-slate-600">
        No refund estimate is displayed. Tax results depend on each person&apos;s circumstances; tax calculation and e-file transmission are not connected in this preview.
      </p>
    </section>
  );
}
