// Masking of taxpayer details for staff. protect() runs on the server, so masked values are
// what is delivered; the only way to a hidden filing value is the recorded reveal request.

const identifier = /ssn|social|^tin$|itin|^ein$|taxid|account|routing|birth|dob|passport|licen[cs]e/i;
const contact = /^(phone|address)$/i;

export const isSensitive = (key: string) => identifier.test(key) || contact.test(key);

/** Keeps the last four characters of numbers and hides everything else. */
export function mask(key: string, value: string): string {
  // Already masked by the server.
  if (value.startsWith("••••") || value.startsWith("Hidden")) return value;
  if (/birth|dob/i.test(key)) return "Hidden";
  if (/^address$/i.test(key)) return "Hidden street address";
  const tail = value.replace(/[^0-9a-z]/gi, "").slice(-4);
  return value.replace(/[^0-9a-z]/gi, "").length > 4 ? `•••• ${tail}` : "••••";
}

/** Numbers that look like taxpayer identifiers or card or account numbers are hidden inside free text. */
// A long run of digits counts only when it stands alone, not inside an email address or file name.
export const redact = (text: string) => text.replace(/\b\d{3}[- ]\d{2}[- ]\d{4}\b|\b\d{2}-\d{7}\b|(?<![\w-])\d{9,19}(?![\w@-])/g, "[number hidden]");

export const humanize = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase().replace(/^./, (letter) => letter.toUpperCase());

/** Turns a stored value into readable text, so nothing is ever shown as raw JSON. */
export function describe(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map(describe).filter(Boolean).join(", ");
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).map(([key, item]) => {
      // Mask from the stored value, before free-text redaction has a chance to replace it.
      const text = isSensitive(key) && typeof item !== "object" && item !== null && item !== "" ? mask(key, String(item)) : describe(item);
      return text && `${humanize(key)}: ${text}`;
    }).filter(Boolean).join("; ");
  }
  return redact(String(value));
}

export function parseRecord(json: string | null | undefined): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** A copy that is safe to send to staff: sensitive keys masked, identifier-like numbers removed from text. */
export function protect(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((item) => protect(item, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, protect(item, name)]));
  }
  if (value === null || value === "" || typeof value === "boolean") return value;
  if (isSensitive(key)) return mask(key, String(value));
  return typeof value === "string" ? redact(value) : value;
}

export const protectJson = (json: string | null | undefined) => JSON.stringify(protect(parseRecord(json)));
