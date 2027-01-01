import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import PortalPreview from "@/components/PortalPreview";
import { demoPages, postgresOnlyPages } from "@/lib/demo-pages";
import { getActor, type Actor } from "@/lib/auth";
import { db } from "@/lib/db";
import { publicPreviewEnabled } from "@/lib/deployment.mjs";
import { isPostgresRuntime } from "@/lib/postgres";

export const instant = false;

export function generateStaticParams() {
  return Object.keys(demoPages).map((slug) => ({ slug }));
}

export default async function DemoPage({ params }: PageProps<"/[slug]">) {
  await connection();
  const { slug } = await params;
  const page = demoPages[slug];
  let actor: Actor | null = null;
  if (page && page.group !== "public") {
    actor = await getActor();
  }

  if (!page || (!publicPreviewEnabled() && page.group === "public") || (!isPostgresRuntime && postgresOnlyPages.includes(slug))) notFound();
  if (page.group !== "public") {
    if (!actor) redirect(`/login?next=${encodeURIComponent(`/${slug}`)}`);
    const allowed = slug === "notifications"
      ? true
      : page.group === "customer"
      ? actor.role === "customer"
      : page.group === "staff"
        ? ["tax_preparer", "tax_reviewer", "administrator", "super_administrator"].includes(actor.role)
        : ["administrator", "super_administrator"].includes(actor.role);
    if (!allowed) {
      const home = actor.role === "customer" ? "/dashboard" : actor.role === "tax_preparer" || actor.role === "tax_reviewer" ? "/workspace" : "/admin";
      redirect(home);
    }
  }

  const messageFilings = slug === "messages" && actor?.role === "customer" && !isPostgresRuntime
    ? db.prepare("SELECT id,tax_year,filing_type FROM applications WHERE customer_id=? AND assigned_preparer_id IS NOT NULL ORDER BY created_at DESC")
      .all(actor.id) as Array<{ id: string; tax_year: number; filing_type: string }>
    : [];
  return <PortalPreview slug={slug} page={page} actorRole={actor?.role} actorName={actor?.name} messageFilings={messageFilings} postgres={isPostgresRuntime} />;
}
