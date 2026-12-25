"use client";

import { area, card, Feedback, heading, input, label, primary, secondary, useWorkflow } from "@/components/pg/shared";

type Item = { id: string; kind: "service" | "faq"; title: string; body: string; position: number; published: boolean };
type Data = { items: Item[]; settings: { display_name: string; support_email: string; support_phone: string } };

export default function ContentAdminPanel() {
  const { data, error, message, busy, post } = useWorkflow<Data>("resource=content");

  async function save(event: React.FormEvent<HTMLFormElement>, action: string, extra: Record<string, unknown> = {}) {
    event.preventDefault();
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
      <form onSubmit={(event) => void save(event, "content.settings")} className={card}>
        <h2 className={heading}>Company settings</h2>
        <p className="mt-1 text-sm text-slate-600">Shown on the public contact page. Enter only details the business has confirmed.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className={label}>Business display name<input name="displayName" required maxLength={120} defaultValue={data.settings.display_name} className={input} /></label>
          <label className={label}>Support email<input name="supportEmail" type="email" maxLength={254} defaultValue={data.settings.support_email} className={input} /></label>
          <label className={label}>Support phone<input name="supportPhone" maxLength={40} defaultValue={data.settings.support_phone} className={input} /></label>
        </div>
        <button disabled={busy} className={`${primary} mt-3`}>Save company settings</button>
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
