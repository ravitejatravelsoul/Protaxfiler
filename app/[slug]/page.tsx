import { notFound } from "next/navigation";
import PortalPreview from "@/components/PortalPreview";
import { demoPages } from "@/lib/demo-pages";

export const instant = false;

export function generateStaticParams() {
  return Object.keys(demoPages).map((slug) => ({ slug }));
}

export default async function DemoPage({ params }: PageProps<"/[slug]">) {
  const { slug } = await params;
  const page = demoPages[slug];

  if (!page) notFound();

  return <PortalPreview slug={slug} page={page} />;
}
