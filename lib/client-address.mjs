import { isIP } from "node:net";

/** @param {Headers} headers @param {Record<string, string | undefined>} [env] */
export function clientAddress(headers, env = process.env) {
  if (env.PROTAXFILER_TRUST_CLOUDFLARE_CLIENT_IP === "true") {
    const address = headers.get("cf-connecting-ip")?.trim() ?? "";
    return isIP(address) ? address : "unknown";
  }
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}
