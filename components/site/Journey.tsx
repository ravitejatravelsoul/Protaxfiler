"use client";

import { useEffect, useRef } from "react";
import { FileCheck2, FolderOpen, MessagesSquare, UserRoundPlus } from "lucide-react";

const steps = [
  { icon: UserRoundPlus, title: "Create account", body: "Register with fictional details and confirm the address through a local verification link." },
  { icon: FolderOpen, title: "Organize tax documents", body: "Open a tax-year workspace, answer the guided questions and add synthetic files." },
  { icon: MessagesSquare, title: "Work with a tax professional", body: "Respond to document requests and exchange secure messages about your filing." },
  { icon: FileCheck2, title: "Review your prepared return", body: "Read the reviewed copy, ask for corrections or acknowledge it. Nothing is sent to the IRS." },
];

export default function Journey() {
  const root = useRef<HTMLDivElement>(null);

  // Steps below the fold are hidden until they scroll into view; without script they stay visible.
  useEffect(() => {
    const element = root.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (element.getBoundingClientRect().top < window.innerHeight) return;
    element.dataset.state = "armed";
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      element.dataset.state = "shown";
      observer.disconnect();
    }, { threshold: 0.2 });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={root} className="journey relative mt-12">
      <ol className="relative grid gap-8 md:grid-cols-4 md:gap-6">
        {steps.map(({ icon: Icon, title, body }, index) => (
          <li key={title} className="journey-step relative flex gap-5 md:block" style={{ transitionDelay: `${index * 220}ms` }}>
            {/* A connector runs from each step to the next, so none trails past the last. */}
            {index < steps.length - 1 && <span aria-hidden="true" className="journey-line absolute -bottom-8 left-6 top-12 w-0.5 bg-teal md:-right-6 md:bottom-auto md:left-12 md:top-6 md:h-0.5 md:w-auto" style={{ transitionDelay: `${index * 220 + 200}ms` }} />}
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full border-2 border-teal bg-white text-brand-700"><Icon size={21} aria-hidden="true" /></span>
            <div className="md:mt-5">
              <p className="text-xs font-extrabold uppercase tracking-[.16em] text-brand-700">Step {index + 1}</p>
              <h3 className="display mt-1 text-xl font-semibold text-navy">{title}</h3>
              <p className="mt-2 text-sm leading-6 text-slate-700">{body}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
