import Link from "next/link";
import { Bell, ChevronRight, CircleDollarSign, FileText, LayoutDashboard, MessageSquareText, Settings, Upload, UserRound, WalletCards } from "lucide-react";

export default function DashboardPage() {
  const name = "Maria Thompson";

  const nav = [
    ["Dashboard", LayoutDashboard, true], ["My Profile", UserRound, false], ["My Tax Filings", FileText, false],
    ["Documents", Upload, false], ["Messages", MessageSquareText, false], ["Payments", WalletCards, false],
    ["Notifications", Bell, false], ["Settings", Settings, false],
  ] as const;

  return (
    <main className="min-h-screen bg-[#f4f7f9]">
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-64 border-r border-slate-200 bg-white px-4 py-5 lg:block">
        <Link href="/" className="flex items-center gap-3 px-2"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#102a43] text-white font-bold">P</span><span className="font-bold text-[#102a43]">Protaxfiler</span></Link>
        <nav className="mt-8 space-y-1" aria-label="Customer navigation">
          {nav.map(([label, Icon, active]) => <Link key={label} href={active ? "/dashboard" : "/dashboard"} className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold ${active ? "bg-[#edf5f3] text-[#16866b]" : "text-slate-600 hover:bg-slate-50"}`}><Icon size={18}/>{label}</Link>)}
        </nav>
        <form action="/api/auth" method="post" className="absolute bottom-5 left-4 right-4">
          <Link href="/login" className="block w-full rounded-lg border border-slate-200 px-3 py-2.5 text-center text-sm font-semibold text-slate-600">Sign out</Link>
        </form>
      </aside>

      <section className="lg:ml-64">
        <header className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-5 md:px-8"><div><p className="text-xs font-semibold text-slate-400">2025 TAX YEAR</p><p className="font-bold text-[#102a43]">Customer portal</p></div><div className="flex items-center gap-3"><button aria-label="Notifications" className="grid h-10 w-10 place-items-center rounded-full border border-slate-200 text-slate-600"><Bell size={18}/></button><div className="grid h-10 w-10 place-items-center rounded-full bg-[#dcece7] text-sm font-bold text-[#16866b]">MT</div></div></header>
        <div className="mx-auto max-w-6xl px-5 py-8 md:px-8">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end"><div><p className="text-sm font-semibold text-[#16866b]">Monday, December 25</p><h1 className="mt-1 text-3xl font-bold text-[#102a43]">Welcome back, {name}</h1></div><Link href="/dashboard" className="inline-flex items-center gap-2 rounded-lg bg-[#16866b] px-4 py-2.5 text-sm font-semibold text-white">Continue filing <ChevronRight size={17}/></Link></div>

          <div className="mt-8 grid gap-5 xl:grid-cols-[1.55fr_.75fr]">
            <section className="rounded-xl border border-slate-200 bg-white p-6"><div className="flex items-start justify-between"><div><p className="text-sm font-semibold text-slate-500">2025 Federal & State Return</p><h2 className="mt-1 text-xl font-bold text-[#102a43]">Tax filing progress</h2></div><span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-700">IN PREPARATION</span></div><div className="mt-7"><div className="mb-2 flex justify-between text-sm"><span className="font-semibold text-slate-700">Overall completion</span><span className="font-bold text-[#16866b]">68%</span></div><div className="h-2.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full w-[68%] rounded-full bg-[#16866b]"/></div></div><div className="mt-7 grid gap-3 sm:grid-cols-3"><div className="rounded-lg bg-[#f7faf9] p-4"><p className="text-xs font-semibold text-slate-400">PROFILE</p><p className="mt-2 text-lg font-bold text-[#102a43]">82%</p></div><div className="rounded-lg bg-[#f7faf9] p-4"><p className="text-xs font-semibold text-slate-400">DOCUMENTS</p><p className="mt-2 text-lg font-bold text-[#102a43]">3 of 5</p></div><div className="rounded-lg bg-[#f7faf9] p-4"><p className="text-xs font-semibold text-slate-400">MESSAGES</p><p className="mt-2 text-lg font-bold text-[#102a43]">2 unread</p></div></div></section>

            <section className="rounded-xl border border-slate-200 bg-white p-6"><p className="text-sm font-semibold text-slate-500">Next required action</p><h2 className="mt-2 text-lg font-bold text-[#102a43]">Complete your profile</h2><p className="mt-2 text-sm leading-6 text-slate-600">Confirm your mailing address before document review can continue.</p><Link href="/dashboard" className="mt-5 inline-flex w-full justify-center rounded-lg border border-slate-300 py-2.5 text-sm font-bold text-[#102a43]">Complete profile</Link></section>
          </div>

          <div className="mt-5 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            <section className="rounded-xl border border-slate-200 bg-white p-5"><div className="flex items-center justify-between"><h2 className="font-bold text-[#102a43]">Recent documents</h2><Upload size={18} className="text-slate-400"/></div><div className="mt-4 space-y-3"><div className="flex items-center justify-between rounded-lg border border-slate-100 p-3"><div><p className="text-sm font-semibold">W-2 · TEST DATA</p><p className="text-xs text-slate-400">Received today</p></div><span className="rounded-full bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-700">Accepted</span></div><div className="flex items-center justify-between rounded-lg border border-slate-100 p-3"><div><p className="text-sm font-semibold">1099-INT · TEST DATA</p><p className="text-xs text-slate-400">Received Dec 21</p></div><span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-bold text-amber-700">Review</span></div></div></section>
            <section className="rounded-xl border border-slate-200 bg-white p-5"><div className="flex items-center justify-between"><h2 className="font-bold text-[#102a43]">Assigned professional</h2><UserRound size={18} className="text-slate-400"/></div><div className="mt-5 flex items-center gap-3"><div className="grid h-12 w-12 place-items-center rounded-full bg-[#102a43] font-bold text-white">JL</div><div><p className="font-bold text-slate-800">Jordan Lee</p><p className="text-sm text-slate-500">Tax Preparer</p></div></div><button className="mt-5 w-full rounded-lg border border-slate-300 py-2.5 text-sm font-bold text-[#102a43]">Send a secure message</button></section>
            <section className="rounded-xl border border-slate-200 bg-white p-5"><div className="flex items-center justify-between"><h2 className="font-bold text-[#102a43]">Invoice status</h2><CircleDollarSign size={18} className="text-slate-400"/></div><div className="mt-5"><p className="text-xs font-semibold text-slate-400">OUTSTANDING</p><p className="mt-1 text-2xl font-bold text-[#102a43]">$325.00</p></div><button className="mt-5 w-full rounded-lg bg-[#102a43] py-2.5 text-sm font-bold text-white">View invoice</button></section>
          </div>
        </div>
      </section>
    </main>
  );
}

