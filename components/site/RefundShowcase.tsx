"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Coins, FileText, Pause, Play, Receipt, TrendingUp } from "lucide-react";

// Fixed, fictional display values. Nothing here is a tax calculation or a prediction.
const examples = [
  { id: "A", who: "Fictional single filer", federal: 1850, state: 600 },
  { id: "B", who: "Fictional family of three", federal: 2400, state: 725 },
  { id: "C", who: "Fictional freelancer", federal: 980, state: 310 },
];
const money = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;
const reducedQuery = "(prefers-reduced-motion: reduce)";
const useReducedMotion = () => useSyncExternalStore(
  (notify) => {
    const media = window.matchMedia(reducedQuery);
    media.addEventListener("change", notify);
    return () => media.removeEventListener("change", notify);
  },
  () => window.matchMedia(reducedQuery).matches,
  () => false,
);

export default function RefundShowcase() {
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  const example = examples[index];
  const total = example.federal + example.state;

  // Counts from the value on screen to the new example's total.
  useEffect(() => {
    if (reduced) { from.current = total; return; }
    const start = from.current;
    let began = 0;
    let frame = requestAnimationFrame(function step(time) {
      began ||= time;
      const progress = Math.min((time - began) / 1400, 1);
      from.current = start + (total - start) * (1 - (1 - progress) ** 3);
      setShown(from.current);
      if (progress < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [total, reduced]);

  useEffect(() => {
    if (paused || reduced) return;
    const timer = setTimeout(() => setIndex((value) => (value + 1) % examples.length), 6500);
    return () => clearTimeout(timer);
  }, [index, paused, reduced]);

  const value = reduced ? total : shown;

  return (
    <section aria-label="Illustrative refund example" data-testid="refund-showcase" data-motion={paused ? "paused" : "running"} className="relative">
      <span aria-hidden="true" className="float absolute -left-3 -top-9 z-10 grid h-12 w-12 place-items-center rounded-lg bg-white text-brand-600 shadow-lift sm:-left-6"><FileText size={22} /></span>
      <span aria-hidden="true" className="float-late absolute -right-2 -top-9 z-10 grid h-12 w-12 place-items-center rounded-full bg-mint text-brand-700 shadow-lift sm:-right-5"><span className="coin grid place-items-center"><Coins size={22} /></span></span>
      <span aria-hidden="true" className="float-late absolute -bottom-8 -right-2 z-10 hidden h-11 w-11 place-items-center rounded-lg bg-navy text-mint shadow-lift sm:grid sm:-right-5"><Receipt size={20} /></span>

      <div className="rounded-xl border border-navy/10 bg-white p-5 shadow-lift sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Illustrative example</p>
            <p key={example.id} className="rise mt-1 text-sm font-semibold text-slate-700">Example {example.id} · {example.who}</p>
          </div>
          <svg aria-hidden="true" viewBox="0 0 96 44" className="h-11 w-24 shrink-0 text-teal">
            <path key={example.id} className="draw" pathLength={1} d="M3 39 L24 29 L38 33 L58 18 L70 22 L90 6" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M79 5 L91 5 L91 17" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>

        <p className="mt-4 text-sm font-semibold text-slate-600">Example refund</p>
        <p className="sr-only">{money(total)}</p>
        <p aria-hidden="true" data-testid="refund-total" className="display text-5xl font-semibold tabular-nums text-navy sm:text-6xl">{money(value)}</p>

        <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-navy/10 pt-4">
          <div><dt className="text-xs font-bold uppercase tracking-wide text-slate-600">Federal</dt><dd className="text-xl font-extrabold tabular-nums text-brand-700">{money(example.federal)}</dd></div>
          <div><dt className="text-xs font-bold uppercase tracking-wide text-slate-600">State</dt><dd className="text-xl font-extrabold tabular-nums text-brand-700">{money(example.state)}</dd></div>
        </dl>
        <div aria-hidden="true" className="mt-3 flex h-2 overflow-hidden rounded-full bg-mint">
          <div className="h-full origin-left bg-brand-600 transition-transform duration-700" style={{ width: "100%", transform: `scaleX(${example.federal / total})` }} />
        </div>

        <p className="mt-4 flex items-start gap-2 text-xs leading-5 text-slate-600"><TrendingUp size={15} className="mt-0.5 shrink-0 text-brand-600" aria-hidden="true" />Fictional figures for illustration — not an estimate, a calculation or a guarantee.</p>

        <div className="mt-4 flex items-center justify-between gap-3">
          <div className="flex gap-2" role="group" aria-label="Choose a fictional example">
            {examples.map((item, position) => (
              <button key={item.id} type="button" aria-pressed={position === index} onClick={() => { setIndex(position); setPaused(true); }}
                className="h-9 min-w-9 rounded-lg border border-navy/15 px-2 text-sm font-bold text-navy aria-pressed:border-navy aria-pressed:bg-navy aria-pressed:text-white">{item.id}</button>
            ))}
          </div>
          {!reduced && (
            <button type="button" onClick={() => setPaused((value) => !value)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-navy/15 px-3 text-sm font-bold text-navy">
              {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}{paused ? "Play animation" : "Pause animation"}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
