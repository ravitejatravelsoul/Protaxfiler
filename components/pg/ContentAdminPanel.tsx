"use client";

import { area, card, Feedback, heading, input, label, primary, secondary, useWorkflow } from "@/components/pg/shared";
import { useEffect, useState } from "react";

type Item = { id: string; kind: "service" | "faq"; title: string; body: string; position: number; published: boolean };
type Data = { items: Item[]; settings: {
  display_name: string; support_email: string; support_phone: string; legal_name: string;
  business_address: string; website_url: string; payment_instructions: string;
} };

export default function ContentAdminPanel() {
  const { data, error, message, busy, post, setError } = useWorkflow<Data>("resource=content");
  const [stepUpCode, setStepUpCode] = useState("");
  const [stepUpExpiresAt, setStepUpExpiresAt] = useState(0);
  const [stepUpMessage, setStepUpMessage] = useState("");
  const stepUpActive = stepUpExpiresAt > 0;

  useEffect(() => {
    if (!stepUpExpiresAt) return;
    const timer = window.setTimeout(() => setStepUpExpiresAt(0), Math.max(0, stepUpExpiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [stepUpExpiresAt]);

  async function verifyStepUp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStepUpMessage("");
    try {
      const response = await fetch("/api/billing/step-up", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: stepUpCode }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Authenticator verification failed.");
      setStepUpExpiresAt(Date.parse(result.expiresAt));
      setStepUpCode("");
      setStepUpMessage("Company and payment settings unlocked for this session for five minutes.");
    } catch (reason) {
      setStepUpExpiresAt(0);
      setStepUpMessage(reason instanceof Error ? reason.message : "Authenticator verification failed.");
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>, action: string, extra: Record<string, unknown> = {}) {
    event.preventDefault();
    if (action === "content.settings" && !stepUpActive) {
      setError("Verify your authenticator before changing company or payment settings.");
      return;
    }
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    const ok = await post(action, { ...values, ...extra, ...(action === "content.save" ? { published: values.published === "true" } : {}) });
    if (ok && action === "content.save" && !extra.id) form.reset();
  }

  function editor(item?: Item) {
    return (
      <form key={item?.id ?? "new"} onSubmit={(event) => void save(event, "content.save", item ? { id: item.id } : {})} aria-label={item ? `Edit ${item.title}` : "New content"} className="grid gap-3 sm:grid-cols-2">
        <label className={label}>Type<select name="kind" defaultValue={item?.kind ?? "service"} className={input}><option value="service">Service</option><option value="faq">FAQ</option></select></label>
        <label className={label}>Position<input name="position" type="number" min={0} max={1000} defaultValue={item?.position ?? 100} className={input} /></label>
        <label className={`${label} sm:col-span-2`}>Title<input name="title" required maxLength={160} defaultValue={item?.title} className={input} /></label>
        <label className={`${label} sm:col-span-2`}>Text<textarea name="body" required maxLength={2000} rows={3} defaultValue={item?.body} className={area} /></label>
        <label className="flex items-center gap-2 text-sm font-semibold text-slate-700"><input type="checkbox" name="published" value="true" defaultChecked={item?.published} />Published</label>
        <button disabled={busy} className={secondary}>{item ? "Save changes" : "Add content"}</button>
      </form>
    );
  }

  if (!data) return <div className="mt-7"><Feedback error={error} message="" />{!error && <p className="text-sm text-slate-600">Loading content…</p>}</div>;
  return (
    <div className="mt-7 space-y-5">
      <Feedback error={error} message={message} />
      <form onSubmit={(event) => void verifyStepUp(event)} className={`${card} flex flex-wrap items-end gap-3`}>
        <label className={label}>Administrator authenticator code<input value={stepUpCode} onChange={(event) => setStepUpCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required className={input} /></label>
        <button disabled={busy || stepUpCode.length !== 6} className={secondary}>Verify financial action</button>
        <p role="status" className="basis-full text-sm text-slate-600">{stepUpMessage || (stepUpActive ? "Settings are verified for this session." : "Authenticator verification is required to change company or payment settings.")}</p>
      </form>
      <form onSubmit={(event) => void save(event, "content.settings")} className={card}>
        <h2 className={heading}>Company settings</h2>
        <p className="mt-1 text-sm text-slate-600">Shown on public pages, invoices and receipts. Enter only company details and payment instructions that the business has approved.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className={label}>Business display name<input name="displayName" required maxLength={120} defaultValue={data.settings.display_name} className={input} /></label>
          <label className={label}>Support email<input name="supportEmail" type="email" maxLength={254} defaultValue={data.settings.support_email} className={input} /></label>
          <label className={label}>Support phone<input name="supportPhone" maxLength={40} defaultValue={data.settings.support_phone} className={input} /></label>
          <label className={label}>Legal business name<input name="legalName" maxLength={160} defaultValue={data.settings.legal_name} className={input} /></label>
          <label className={label}>Business address<input name="businessAddress" maxLength={500} defaultValue={data.settings.business_address} className={input} /></label>
          <label className={label}>Website URL<input name="websiteUrl" type="url" maxLength={254} defaultValue={data.settings.website_url} className={input} /></label>
          <label className={`${label} sm:col-span-3`}>Approved Zelle/ACH payment instructions<textarea name="paymentInstructions" rows={4} maxLength={2000} defaultValue={data.settings.payment_instructions} className={area} /></label>
        </div>
        <button disabled={busy || !stepUpActive} className={`${primary} mt-3`}>Save company settings</button>
      </form>
      <section className={card}><h2 className={heading}>Add a service or FAQ</h2><div className="mt-3">{editor()}</div></section>
      <section className={card}>
        <h2 className={heading}>Services and FAQs</h2>
        <p className="mt-1 text-sm text-slate-600">Privacy and terms pages stay as drafts until legal review and are not edited here.</p>
        <ul className="mt-3 space-y-2">{data.items.map((item) => <li key={item.id} className="rounded-lg border border-slate-100 p-3">
          <details><summary className="cursor-pointer text-sm font-semibold text-slate-800">{item.kind === "faq" ? "FAQ" : "Service"} · {item.title} · {item.published ? "Published" : "Draft"}</summary><div className="mt-3">{editor(item)}</div></details>
        </li>)}</ul>
      </section>
    </div>
  );
}
