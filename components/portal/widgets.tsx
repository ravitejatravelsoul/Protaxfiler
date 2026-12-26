import Link from "next/link";

export const panel = "rounded-xl border border-navy/10 bg-white p-5";

const tones: Array<[RegExp, string]> = [
  [/(complete|acknowledged|approved|clean|paid|resolved|released)/i, "bg-emerald-100 text-emerald-900"],
  [/(await|needs|changes|hold|reject|outstanding|urgent|blocked)/i, "bg-amber-100 text-amber-900"],
  [/(cancel|closed|reversed|superseded)/i, "bg-slate-200 text-slate-800"],
];

export function StatusBadge({ status }: { status: string }) {
  const tone = tones.find(([pattern]) => pattern.test(status))?.[1] ?? "bg-mint text-brand-900";
  return <span className={`inline-block rounded-md px-2 py-0.5 text-xs font-bold ${tone}`}>{status.replaceAll("_", " ")}</span>;
}

export function Section({ title, href, linkText, children, className = "" }: { title: string; href?: string; linkText?: string; children: React.ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={`${panel} min-w-0 ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-extrabold text-navy">{title}</h2>
        {href && <Link href={href} className="text-sm font-bold text-brand-700 underline">{linkText}</Link>}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed border-navy/15 px-3 py-4 text-sm text-slate-600">{children}</p>;
}

/** A row of headline figures separated by rules rather than boxed individually. */
export function Figures({ items }: { items: Array<{ title: string; value: React.ReactNode; detail: string; href: string }> }) {
  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-navy/10 bg-navy/10 lg:grid-cols-4">
      {items.map((item) => (
        <Link key={item.title} href={item.href} className="min-w-0 bg-white p-4 hover:bg-mint/40">
          <p className="text-sm font-semibold text-slate-600">{item.title}</p>
          <p className="display mt-1 break-words text-2xl font-semibold text-navy sm:text-3xl">{item.value}</p>
          <p className="mt-1 text-xs text-slate-600">{item.detail}</p>
        </Link>
      ))}
    </div>
  );
}

/** Labelled horizontal bars. The number is always printed, so the bar is only an aid. */
export function Bars({ rows: all, empty, limit = 8 }: { rows: Array<{ label: string; value: number; href?: string }>; empty: string; limit?: number }) {
  if (!all.length) return <Empty>{empty}</Empty>;
  // Long lists keep their largest entries, in their original order.
  const largest = new Set([...all].sort((a, b) => b.value - a.value).slice(0, limit));
  const rows = all.filter((row) => largest.has(row));
  const maximum = Math.max(1, ...rows.map((row) => row.value));
  return (
    <>
    <ul className="space-y-3">
      {rows.map((row) => (
        <li key={row.label}>
          <div className="flex justify-between gap-3 text-sm">
            {row.href ? <Link href={row.href} className="min-w-0 break-words font-semibold text-brand-800 underline">{row.label}</Link> : <span className="min-w-0 break-words">{row.label}</span>}
            <strong>{row.value}</strong>
          </div>
          <div aria-hidden="true" className="mt-1 h-2 rounded-sm bg-slate-100"><div className="h-2 rounded-sm bg-brand-600" style={{ width: `${row.value ? Math.max(3, (row.value / maximum) * 100) : 0}%` }} /></div>
        </li>
      ))}
    </ul>
    {all.length > rows.length && <p className="mt-3 text-xs text-slate-600">Showing the {rows.length} largest of {all.length}.</p>}
    </>
  );
}
