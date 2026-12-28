// Delivers queued email. Delivery is at least once: a message keeps one Message-ID for
// its whole life, and after a crash the provider is asked before anything is sent again.
import { renderEmail } from "./templates.mjs";

export const maximumAttempts = 8;

export const messageId = (id) => `${id}@protaxfiler.mail`;

/** Delay before the next attempt: doubles each time, up to an hour. */
export const retryDelay = (attempts, baseSeconds) => Math.min(baseSeconds * 2 ** Math.max(attempts - 1, 0), 3600);

/** Never the provider's full reply: it can repeat addresses and message content. */
export const safeError = (error) => `${error?.code ?? error?.name ?? "Error"}${error?.responseCode ? ` ${error.responseCode}` : ""}`.slice(0, 300);

/**
 * Takes one due message and settles it.
 * @returns {Promise<null | "sent" | "confirmed" | "retry" | "failed">}
 */
export async function deliverNext({ client, transport, baseUrl, leaseSeconds = 60, retryBaseSeconds = 30, afterSend }) {
  const message = (await client.query("SELECT * FROM app_claim_email($1)", [leaseSeconds])).rows[0];
  if (!message) return null;
  const finish = async (outcome, error = null, delay = 0) => {
    await client.query("SELECT app_finish_email($1,$2,$3,$4)", [message.id, outcome, error, delay]);
    return outcome;
  };
  try {
    // A lease that ran out means a worker stopped part-way, possibly after sending.
    if (message.reclaimed && await transport.wasAccepted?.(messageId(message.id))) return await finish("confirmed");
    await transport.send({ to: message.recipient, messageId: messageId(message.id), ...renderEmail(message, baseUrl) });
  } catch (error) {
    return finish(message.attempts >= maximumAttempts ? "failed" : "retry", safeError(error), retryDelay(message.attempts, retryBaseSeconds));
  }
  await afterSend?.(message);
  return finish("sent");
}
