// How a rendered message leaves the application. A transport has `send(message)` and,
// where the provider can answer, `wasAccepted(messageId)` for recovery after a crash.
// Only local capture exists: external delivery is not implemented.
import nodemailer from "nodemailer";
import { localHosts } from "../deployment.mjs";

export function createTransport(env = process.env) {
  if ((env.EMAIL_TRANSPORT ?? "capture") !== "capture") throw new Error("Only EMAIL_TRANSPORT=capture is available; external delivery is not enabled.");
  const host = env.SMTP_HOST ?? "127.0.0.1";
  if (!localHosts(env).includes(host)) throw new Error("SMTP_HOST must be a capture service on this machine or in this stack.");
  const smtp = nodemailer.createTransport({
    host, port: Number(env.SMTP_PORT ?? 1025), secure: false, ignoreTLS: true,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
  const api = env.MAIL_CAPTURE_API;
  return {
    name: "capture",
    async send({ to, subject, text, html, messageId }) {
      await smtp.sendMail({
        from: env.EMAIL_FROM ?? "Protaxfiler staging <no-reply@protaxfiler.test>", to, subject, text, html,
        messageId: `<${messageId}>`, headers: { "Auto-Submitted": "auto-generated" },
      });
    },
    async wasAccepted(messageId) {
      if (!api) return false;
      const response = await fetch(`${api}/api/v1/search?query=${encodeURIComponent(`message-id:${messageId}`)}`, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error("The capture service did not answer the search.");
      return (await response.json()).messages_count > 0;
    },
  };
}
