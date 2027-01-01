// How a rendered message leaves the application. A transport has `send(message)` and,
// where the provider can answer, `wasAccepted(messageId)` for recovery after a crash.
// Only local capture exists: external delivery is not implemented.
import nodemailer from "nodemailer";
import { deploymentEnvironment, localHosts } from "../deployment.mjs";

function createCaptureTransport(env) {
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

function resendError(status, body) {
  const name = typeof body?.name === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.name) ? body.name : `HTTP_${status}`;
  return Object.assign(new Error("Resend request failed."), { code: `RESEND_${name}`, responseCode: status });
}

async function responseJson(response) {
  try {
    return await response.json();
  } catch {
    throw Object.assign(new Error("Resend returned an invalid response."), { code: "RESEND_INVALID_RESPONSE" });
  }
}

function createResendTransport(env, fetchImpl) {
  if (deploymentEnvironment(env) !== "staging" || env.PROTAXFILER_ENV !== "staging") {
    throw new Error("Resend delivery is available only in explicitly configured staging.");
  }
  if (env.PROTAXFILER_EXTERNAL_EMAIL_APPROVED !== "true") {
    throw new Error("PROTAXFILER_EXTERNAL_EMAIL_APPROVED must be true before Resend delivery.");
  }
  const apiKey = env.RESEND_API_KEY;
  if (typeof apiKey !== "string" || apiKey.length < 24 || /^(test|example|replace|change)/i.test(apiKey)) {
    throw new Error("RESEND_API_KEY must be configured with an approved provider key.");
  }
  const from = env.EMAIL_FROM?.trim();
  if (!from || /[\r\n]/.test(from) || !/^(?:[^<>\r\n]*<)?[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}>?$/i.test(from)) {
    throw new Error("EMAIL_FROM must be a configured sender address.");
  }
  const recipients = new Set(String(env.STAGING_ALLOWED_EMAILS ?? "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean));
  if (!recipients.size) throw new Error("STAGING_ALLOWED_EMAILS must authorize Resend recipients.");
  const dailyLimit = Number(env.RESEND_DAILY_LIMIT ?? 90);
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 100) {
    throw new Error("RESEND_DAILY_LIMIT must be an integer from 1 to 100.");
  }

  const request = async (url, options) => fetchImpl(url, { ...options, signal: AbortSignal.timeout(10_000) });
  const headers = (idempotencyKey) => ({
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
  });
  const responseFailure = async (response) => {
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return resendError(response.status, body);
  };

  return {
    name: "resend",
    dailyLimit,
    idleDelayMs: 15_000,
    idempotencyWindowMs: 23 * 60 * 60 * 1000,
    async send({ to, subject, text, html, messageId }) {
      if (!recipients.has(String(to).toLowerCase())) {
        throw Object.assign(new Error("Recipient is not authorized for staging delivery."), { code: "RESEND_RECIPIENT_NOT_ALLOWED" });
      }
      const response = await request("https://api.resend.com/emails", {
        method: "POST",
        headers: headers(messageId),
        body: JSON.stringify({ from, to: [to], subject, text, html }),
      });
      if (!response.ok) throw await responseFailure(response);
      const result = await responseJson(response);
      if (typeof result?.id !== "string" || !/^em_[A-Za-z0-9_-]{1,240}$/.test(result.id)) {
        throw Object.assign(new Error("Resend returned an invalid email identifier."), { code: "RESEND_INVALID_RESPONSE" });
      }
      return result.id;
    },
    async wasAccepted(_messageId, providerMessageId) {
      if (!providerMessageId) return false;
      const response = await request(`https://api.resend.com/emails/${encodeURIComponent(providerMessageId)}`, {
        method: "GET",
        headers: headers(),
      });
      if (response.status === 404) return false;
      if (!response.ok) throw await responseFailure(response);
      const result = await responseJson(response);
      if (result?.id !== providerMessageId) {
        throw Object.assign(new Error("Resend returned a mismatched email identifier."), { code: "RESEND_INVALID_RESPONSE" });
      }
      return true;
    },
  };
}

export function createTransport(env = process.env, fetchImpl = globalThis.fetch) {
  const name = env.EMAIL_TRANSPORT ?? "capture";
  if (name === "capture") return createCaptureTransport(env);
  if (name === "resend") return createResendTransport(env, fetchImpl);
  throw new Error("Only EMAIL_TRANSPORT=capture or approved staging Resend is available; external delivery is not enabled by default.");
}
