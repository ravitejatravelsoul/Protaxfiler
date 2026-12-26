"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Menu, X } from "lucide-react";
import Logo from "@/components/brand/Logo";
import { useHydrated } from "@/lib/use-hydrated";

export type HeaderLink = { label: string; href: string };

/** Public navigation. `current` marks the active page. */
export default function SiteHeader({ links, current = "", account }: { links: HeaderLink[]; current?: string; account?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ready = useHydrated();

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);

  return (
    <header className="sticky top-0 z-40 border-b border-navy/10 bg-white/95 backdrop-blur">
      <div className="shell flex h-[4.5rem] items-center justify-between gap-4">
        <Logo className="w-36 sm:w-44" eager />
        <nav className="hidden items-center gap-6 text-sm font-semibold text-slate-700 lg:flex" aria-label="Main navigation">
          {links.map((link) => (
            <Link key={link.href} href={link.href} aria-current={link.href === current ? "page" : undefined}
              className="border-b-2 border-transparent py-1 hover:border-teal hover:text-navy aria-[current=page]:border-teal aria-[current=page]:text-navy">
              {link.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          {account ?? (
            <>
              <Link href="/login" className="hidden rounded-lg px-3 py-2 text-sm font-bold text-navy hover:bg-ivory sm:block">Log in</Link>
              <Link href="/register" className="btn btn-primary hidden !min-h-10 !px-4 !py-2 text-sm sm:inline-flex">Start my tax journey</Link>
            </>
          )}
          <button type="button" disabled={!ready} onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-controls="site-menu" aria-label={open ? "Close menu" : "Open menu"}
            className="grid h-10 w-10 place-items-center rounded-lg border border-navy/15 text-navy lg:hidden">
            {open ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </div>
      <nav id="site-menu" hidden={!open} className="border-t border-navy/10 bg-white lg:hidden" aria-label="Mobile navigation">
        <ul className="shell grid py-2 sm:grid-cols-2">
          {[...links, { label: "Log in", href: "/login" }, { label: "Create account", href: "/register" }].map((link) => (
            <li key={link.href}>
              <Link href={link.href} onClick={() => setOpen(false)} aria-current={link.href === current ? "page" : undefined}
                className="block border-b border-navy/5 py-3 font-semibold text-navy aria-[current=page]:text-brand-700">{link.label}</Link>
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}
