"use client";

import { useId, useRef, useState } from "react";
import { panel } from "@/components/portal/widgets";

// Shared pieces for portal screens: tabs, labelled facts, validated fields, progress and states.

export type TabItem = { id: string; label: string; count?: number };

/** Keyboard behaviour follows the ARIA tabs pattern: arrows, Home and End move and select. */
export function Tabs({ label, items, value, onChange, idBase }: { label: string; items: TabItem[]; value: string; onChange: (id: string) => void; idBase: string }) {
  const list = useRef<HTMLDivElement>(null);
  function onKeyDown(event: React.KeyboardEvent) {
    const index = items.findIndex((item) => item.id === value);
    const next = event.key === "ArrowRight" ? (index + 1) % items.length
      : event.key === "ArrowLeft" ? (index - 1 + items.length) % items.length
        : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    onChange(items[next].id);
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }
  return (
    <div ref={list} role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex flex-wrap gap-1 border-b border-navy/15">
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button key={item.id} type="button" role="tab" id={`${idBase}-tab-${item.id}`} aria-selected={selected} aria-controls={`${idBase}-panel-${item.id}`} tabIndex={selected ? 0 : -1} onClick={() => onChange(item.id)}
            className={`-mb-px rounded-t-md border-b-2 px-3 py-2.5 text-sm font-bold ${selected ? "border-brand-600 bg-mint/60 text-navy" : "border-transparent text-slate-600 hover:text-navy"}`}>
            {item.label}{item.count ? <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 text-xs text-amber-900">{item.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Panels stay mounted so half-typed input survives switching tabs. */
export function TabPanel({ id, value, idBase, children }: { id: string; value: string; idBase: string; children: React.ReactNode }) {
  return <div role="tabpanel" id={`${idBase}-panel-${id}`} aria-labelledby={`${idBase}-tab-${id}`} hidden={id !== value} className="space-y-5">{children}</div>;
}

export function Card({ title, description, actions, children, label, id }: { title: string; description?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; label?: string; id?: string }) {
  return (
    <section id={id} aria-label={label} className={`${panel} min-w-0 scroll-mt-24`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-extrabold text-navy">{title}</h2>
          {description && <p className="mt-1 text-sm text-slate-600">{description}</p>}
        </div>
        {actions}
      </div>
      {children && <div className="mt-4">{children}</div>}
    </section>
  );
}

export function Facts({ items }: { items: Array<{ label: string; value: React.ReactNode }> }) {
  return (
    <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => (
        <div key={item.label} className="min-w-0 border-l-2 border-mint pl-3">
          <dt className="text-xs font-bold uppercase tracking-wide text-slate-600">{item.label}</dt>
          <dd className="mt-0.5 whitespace-pre-line break-words text-sm text-navy">{item.value === "" || item.value === null || item.value === undefined ? <span className="text-slate-500">Not provided</span> : item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A labelled control with its validation message underneath. The browser's own rules decide
 * validity; this shows the message as text and links it to the control for screen readers.
 */
export function Field({ label, hint, className = "", children }: { label: string; hint?: string; className?: string; children: React.ReactNode }) {
  const [problem, setProblem] = useState("");
  const id = useId();
  return (
    <div className={`min-w-0 ${className}`}
      onInvalidCapture={(event) => {
        const control = event.target as HTMLInputElement;
        control.setAttribute("aria-invalid", "true");
        control.setAttribute("aria-describedby", `${id}-problem`);
        setProblem(control.validationMessage);
      }}
      onInput={(event) => {
        const control = event.target as HTMLInputElement;
        control.removeAttribute("aria-invalid");
        control.removeAttribute("aria-describedby");
        setProblem("");
      }}>
      <label className="block text-sm font-semibold text-slate-700">{label}{children}</label>
      {hint && <p className="mt-1 text-xs text-slate-600">{hint}</p>}
      {problem && <p id={`${id}-problem`} className="mt-1 text-sm font-semibold text-red-800">{problem}</p>}
    </div>
  );
}

export function Progress({ label, done, total }: { label: string; done: number; total: number }) {
  const percent = total ? Math.round((done / total) * 100) : 0;
  return (
    <div>
      <div className="flex flex-wrap justify-between gap-2 text-sm font-bold text-navy"><span>{label}</span><span>{done} of {total}</span></div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-1.5 h-2 overflow-hidden rounded bg-slate-200">
        <div className="h-full bg-brand-600" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function Loading({ children }: { children: React.ReactNode }) {
  return <p role="status" className="animate-pulse rounded-xl border border-navy/10 bg-white p-5 text-sm text-slate-600">{children}</p>;
}

export function SectionNav({ label, items }: { label: string; items: Array<{ href: string; label: string }> }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {items.map((item) => <a key={item.href} href={item.href} className="rounded-md border border-navy/15 bg-white px-3 py-1.5 text-sm font-bold text-navy hover:border-brand-600">{item.label}</a>)}
    </nav>
  );
}
