import AuthShell from "@/components/auth/AuthShell";
import SecuritySettings from "@/components/SecuritySettings";
import SignOutButton from "@/components/SignOutButton";
import consultation from "@/public/images/protaxfiler/consultation.webp";

export default function MfaSetupPage() {
  return (
    <AuthShell wide image={consultation} alt="A tax professional talking through documents with a client" headline="A second step protects your account." blurb="Use an authenticator app. Keep the recovery codes somewhere safe; each works once." actions={<div className="w-32"><SignOutButton /></div>}>
      <h1 className="text-4xl font-semibold text-navy">Authenticator setup</h1>
      <p className="mt-3 text-sm leading-6 text-slate-700">Staff accounts, and customers completing an approved MFA recovery, must verify an authenticator before any account data is available.</p>
      <SecuritySettings />
    </AuthShell>
  );
}
