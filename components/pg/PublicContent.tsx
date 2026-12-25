"use client";

import { useEffect, useState } from "react";
import { card, heading } from "@/components/pg/shared";

type Data = {
  items: Array<{ id: string; kind: "service" | "faq"; title: string; body: string }>;
  settings: { display_name: string; support_email: string; support_phone: string } | null;
};

/** Published services, FAQs or company contact details from the database. */
export default function PublicContent({ show }: { show: "service" | "faq" | "contact" }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/content", { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setData(result);
    }).catch(() => setError("Content is temporarily unavailable."));
  }, []);
  if (error) return <p role="alert" className="mt-7 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>;
  if (!data) return <p className="mt-7 text-sm text-slate-600">Loading…</p>;
  if (show === "contact") {
    const settings = data.settings;
    if (!settings?.support_email && !settings?.support_phone) return null;
    return <section className={`${card} mt-7`}><h2 className={heading}>{settings.display_name}</h2><p className="mt-2 text-sm text-slate-600">{[settings.support_email, settings.support_phone].filter(Boolean).join(" · ")}</p></section>;
  }
  return (
    <div className="mt-7 grid gap-4 md:grid-cols-2">
      {data.items.filter((item) => item.kind === show).map((item) => <article key={item.id} className={card}><h2 className={heading}>{item.title}</h2><p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-600">{item.body}</p></article>)}
    </div>
  );
}
