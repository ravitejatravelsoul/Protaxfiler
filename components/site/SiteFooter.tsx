import Link from "next/link";
import Logo from "@/components/brand/Logo";
import DynamicYear from "@/components/DynamicYear";

const columns = [
  { title: "Explore", links: [["Services", "/services"], ["How it works", "/how-it-works"], ["Document checklist", "/checklist"], ["FAQ", "/faq"]] },
  { title: "Company", links: [["About", "/about"], ["Contact", "/contact"], ["Referrals", "/referrals"]] },
  { title: "Your account", links: [["Log in", "/login"], ["Create account", "/register"], ["Recover password", "/forgot-password"]] },
  { title: "Trust", links: [["Privacy draft", "/privacy"], ["Terms draft", "/terms"], ["Security", "/security"]] },
];

export default function SiteFooter() {
  return (
    <footer className="border-t-4 border-teal bg-ivory">
      <div className="shell grid gap-10 py-12 lg:grid-cols-[1.2fr_2fr]">
        <div>
          <Logo className="w-48" />
          <p className="mt-4 max-w-xs text-sm leading-6 text-slate-700">A local preview of organized, professional tax preparation. Fictional data only; nothing is filed with a tax authority.</p>
        </div>
        <nav aria-label="Footer navigation" className="grid grid-cols-2 gap-8 sm:grid-cols-4">
          {columns.map((column) => (
            <div key={column.title}>
              <h2 className="text-sm font-extrabold text-navy">{column.title}</h2>
              <ul className="mt-3 space-y-2 text-sm">
                {column.links.map(([label, href]) => <li key={href}><Link href={href} className="text-slate-700 hover:text-brand-700 hover:underline">{label}</Link></li>)}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <div className="border-t border-navy/10">
        <div className="shell flex flex-wrap justify-between gap-3 py-5 text-sm text-slate-700">
          <p>© <DynamicYear /> Protaxfiler. All rights reserved.</p>
          <div className="flex flex-wrap gap-x-6 gap-y-1"><p>CEO: Boddu Naga Malleswara Rao</p><p>Developer: Raviteja Vemulapelli</p></div>
        </div>
      </div>
    </footer>
  );
}
