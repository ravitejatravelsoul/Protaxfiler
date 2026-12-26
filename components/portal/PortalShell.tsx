"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Bell, ChevronDown, Menu, X } from "lucide-react";
import Logo from "@/components/brand/Logo";
import DynamicYear from "@/components/DynamicYear";
import SignOutButton from "@/components/SignOutButton";
import type { UserRole } from "@/lib/auth";
import { homeFor, navigationFor, roleLabels } from "@/lib/portal-navigation";
import { useHydrated } from "@/lib/use-hydrated";

type Props = { role: UserRole; name: string; postgres: boolean; current: string; crumb: string; children: React.ReactNode };

/** The one frame every signed-in screen uses: role navigation, breadcrumbs, notifications and account menu. */
export default function PortalShell({ role, name, postgres, current, crumb, children }: Props) {
  const [drawer, setDrawer] = useState(false);
  const ready = useHydrated();
  const [account, setAccount] = useState(false);
  const [unread, setUnread] = useState(0);
  const accountBox = useRef<HTMLDivElement>(null);
  const groups = navigationFor(role, postgres);
  const home = homeFor(role);
  const initials = name.split(/\s+/).map((part) => part[0] ?? "").join("").slice(0, 2).toUpperCase();

  useEffect(() => {
    let active = true;
    fetch("/api/workflows?resource=notifications", { cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((result) => { if (active && result) setUnread(Number(result.unreadCount ?? 0)); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [current]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { setDrawer(false); setAccount(false); } };
    const onClick = (event: MouseEvent) => { if (!accountBox.current?.contains(event.target as Node)) setAccount(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("click", onClick); };
  }, []);

  const navigation = (
    <nav aria-label={`${roleLabels[role]} navigation`} className="space-y-6">
      {groups.map((group) => (
        <div key={group.title}>
          <p className="px-3 text-[0.7rem] font-extrabold uppercase tracking-[0.14em] text-slate-500">{group.title}</p>
          <ul className="mt-1.5">
            {group.links.map((item) => (
              <li key={item.href}>
                <Link href={item.href} onClick={() => setDrawer(false)} aria-current={item.href === current ? "page" : undefined}
                  className={`block border-l-[3px] px-3 py-2 text-sm font-bold ${item.href === current ? "border-teal bg-mint/70 text-navy" : "border-transparent text-slate-600 hover:bg-ivory hover:text-navy"}`}>
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="portal min-h-screen bg-ivory text-navy lg:grid lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <a href="#portal-content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-navy focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-white">Skip to content</a>
      {/* Sticky and independently scrollable, so it can never be cut off by a long page. */}
      <div className="hidden border-r border-navy/10 bg-white lg:block">
      <aside className="sticky top-0 flex h-screen flex-col overflow-y-auto px-3 py-5">
        <Logo className="mx-3 w-40 shrink-0" eager />
        <div className="mt-8 flex-1">{navigation}</div>
        <div className="mt-6 px-1"><SignOutButton /></div>
      </aside>
      </div>

      <div className="flex min-w-0 flex-col">
        <header className="flex min-h-16 items-center justify-between gap-3 border-b border-navy/10 bg-white px-4 py-2 md:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" disabled={!ready} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-navy/15 lg:hidden" aria-expanded={drawer} aria-controls="portal-drawer" aria-label={drawer ? "Close navigation" : "Open navigation"} onClick={() => setDrawer((open) => !open)}>
              {drawer ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
            </button>
            <Logo className="w-28 shrink-0 sm:w-32 lg:hidden" eager />
            <nav aria-label="Breadcrumb" className="hidden min-w-0 text-sm sm:block">
              <ol className="flex items-center gap-2 font-semibold text-slate-600">
                <li><Link href={home} className="hover:text-brand-700">{role === "customer" ? "My portal" : role === "tax_preparer" || role === "tax_reviewer" ? "Workspace" : "Administration"}</Link></li>
                {current !== home && <><li aria-hidden="true">/</li><li aria-current="page" className="truncate text-navy">{crumb}</li></>}
              </ol>
            </nav>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Link href="/notifications" aria-label={unread ? `Notifications, ${unread > 99 ? "99+" : unread} unread` : "Notifications"} className="relative grid h-10 w-10 place-items-center rounded-lg border border-navy/15 hover:bg-ivory">
              <Bell size={17} aria-hidden="true" />
              {unread > 0 && <span aria-hidden="true" className="absolute -right-1.5 -top-1.5 min-w-5 rounded-full bg-brand-700 px-1 text-center text-[0.7rem] font-bold leading-5 text-white">{unread > 99 ? "99+" : unread}</span>}
            </Link>
            <div className="relative" ref={accountBox}>
              <button type="button" disabled={!ready} className="flex h-10 items-center gap-1.5 rounded-lg border border-navy/15 pl-1.5 pr-2 hover:bg-ivory" aria-expanded={account} aria-label={`Account menu ${initials}`} onClick={() => setAccount((open) => !open)}>
                <span aria-hidden="true" className="grid h-7 w-7 place-items-center rounded-md bg-navy text-xs font-bold text-white">{initials}</span>
                <ChevronDown size={14} aria-hidden="true" />
              </button>
              {account && (
                <div className="absolute right-0 z-30 mt-2 w-60 rounded-xl border border-navy/10 bg-white p-3 shadow-lift">
                  <p className="break-words text-sm font-extrabold">{name}</p>
                  <p className="text-xs text-slate-600">{roleLabels[role]} · Local demo</p>
                  <ul className="my-3 border-y border-navy/10 py-2 text-sm font-semibold">
                    {role === "customer"
                      ? <><li><Link href="/profile" className="block py-1.5 hover:text-brand-700">Edit profile</Link></li><li><Link href="/account-settings" className="block py-1.5 hover:text-brand-700">Sign-in security</Link></li></>
                      : <li><Link href="/mfa-setup" className="block py-1.5 hover:text-brand-700">Authenticator security</Link></li>}
                  </ul>
                  <SignOutButton />
                </div>
              )}
            </div>
          </div>
        </header>
        {drawer && (
          <div id="portal-drawer" className="border-b border-navy/10 bg-white px-3 py-4 lg:hidden">
            {navigation}
            <div className="mt-4"><SignOutButton /></div>
          </div>
        )}
        <main id="portal-content" className="mx-auto w-full min-w-0 max-w-6xl flex-1 px-4 py-7 md:px-8 md:py-9">{children}</main>
        <footer className="border-t border-navy/10 bg-white px-4 py-5 text-xs text-slate-600 md:px-8">
          <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-3">
            <div><p>© <DynamicYear /> Protaxfiler · Local demo</p><p className="mt-1">Never enter real tax data; uploads are synthetic, scanned, and not production-approved.</p></div>
            <p>Teja&apos;s Development</p>
            <div className="flex gap-4"><Link href="/privacy" className="hover:text-brand-700">Privacy draft</Link><Link href="/terms" className="hover:text-brand-700">Terms draft</Link><Link href="/security" className="hover:text-brand-700">Security</Link></div>
          </div>
        </footer>
      </div>
    </div>
  );
}
