import Link from "next/link";
import SecuritySettings from "@/components/SecuritySettings";
import SignOutButton from "@/components/SignOutButton";

export default function MfaSetupPage() {
  return (
    <main className="min-h-screen bg-[#f4f7f9] px-5 py-12">
      <div className="mx-auto max-w-2xl">
        <div className="flex items-center justify-between gap-3">
          <Link href="/" className="font-bold text-[#102a43]">Protaxfiler</Link>
          <div className="w-32"><SignOutButton /></div>
        </div>
        <h1 className="mt-7 text-3xl font-bold text-[#102a43]">Authenticator setup</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">Staff accounts, and customers completing an approved MFA recovery, must verify an authenticator before any account data is available.</p>
        <SecuritySettings />
      </div>
    </main>
  );
}
