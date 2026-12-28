import SignIn from "@/components/auth/SignIn";
import { deploymentEnvironment } from "@/lib/deployment.mjs";

// A production build, which staging also uses, renders this page with no demo accounts.
// Rendering it without waiting for the request keeps the form usable before scripts load.
export default function LoginPage() {
  return <SignIn demo={!process.env.DATABASE_URL && deploymentEnvironment() === "development"} />;
}
