// Branded notification emails. They carry a title and a link, never document content,
// amounts, filing values or passwords.

const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const authentication = {
  verification: { intro: "Confirm this address to finish creating your account.", action: "Verify email", life: "This link works once and expires in 24 hours." },
  "password-reset": { intro: "A password reset was requested for this address.", action: "Choose a new password", life: "This link works once and expires in 20 minutes." },
  "staff-invitation": { intro: "Create your staff account to continue.", action: "Accept invitation", life: "This link works once and expires in 24 hours." },
  "account-recovery": { intro: "Your previous authenticator was removed.", action: "Set a new password", life: "This link works once and expires in 20 minutes." },
};
const notification = { intro: "There is an update in your account. Sign in to see the details.", action: "Open Protaxfiler", life: "" };
const notifications = {
  application: { intro: "There is a filing status update. Sign in to review it.", action: "Review filing", life: "" },
  documents: { intro: "There is a document update. Sign in to review the request or file.", action: "Review documents", life: "" },
  messages: { intro: "A secure message is available in your account.", action: "Open messages", life: "" },
  support: { intro: "There is an update to your support case.", action: "Review support case", life: "" },
  billing: { intro: "There is a billing update. Sign in to review your account.", action: "Review billing", life: "" },
  referrals: { intro: "There is a referral program update. Sign in to review your account.", action: "Review referrals", life: "" },
  appointments: { intro: "There is an appointment update. Sign in to review the details.", action: "Review appointments", life: "" },
};

/**
 * @param {{ template: string, title: string, link: string }} message
 * @param {string} baseUrl The public address of this deployment.
 */
export function renderEmail(message, baseUrl) {
  const auth = authentication[message.template];
  if (!auth && !message.template.startsWith("notification.")) throw new Error("Unknown email template.");
  const category = message.template.slice("notification.".length);
  const copy = auth ?? notifications[category] ?? notification;
  // A link is only ever followed to this deployment.
  const target = new URL(message.link, baseUrl);
  const url = new URL(`${target.pathname}${target.search}`, baseUrl).toString();
  const subject = `Protaxfiler: ${message.title}`.replace(/[\r\n]+/g, " ").slice(0, 200);
  const footer = "Protaxfiler will never ask for a password or a tax document by email.";
  const text = [message.title, "", copy.intro, "", `${copy.action}: ${url}`, copy.life, "", footer].filter((line, i, all) => line || all[i - 1]).join("\n");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(subject)}</title>
<style>@media (max-width:600px){.card{width:100%!important;border-radius:0!important}.pad{padding:24px 20px!important}.button{display:block!important;text-align:center!important}}</style></head>
<body style="margin:0;background:#f4f1ea;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#10233f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" class="card" width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td class="pad" style="background:#10233f;color:#ffffff;padding:20px 32px;font-size:20px;font-weight:700">Protaxfiler</td></tr>
<tr><td class="pad" style="padding:32px">
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3">${escape(message.title)}</h1>
<p style="margin:0 0 24px;font-size:16px;line-height:1.5">${escape(copy.intro)}</p>
<p style="margin:0 0 24px"><a class="button" href="${escape(url)}" style="display:inline-block;background:#0f7a5a;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 24px;border-radius:8px">${escape(copy.action)}</a></p>
${copy.life ? `<p style="margin:0 0 16px;font-size:14px;color:#4b5b73">${escape(copy.life)}</p>` : ""}
<p style="margin:0;font-size:13px;color:#4b5b73;word-break:break-all">${escape(url)}</p>
</td></tr>
<tr><td class="pad" style="padding:16px 32px;border-top:1px solid #e6e1d6;font-size:12px;color:#4b5b73">${footer}</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, text, html };
}
