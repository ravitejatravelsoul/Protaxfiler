import { deploymentEnvironment } from "./deployment.mjs";

export function stagingAllowedEmails(env = process.env) {
  return new Set(String(env.STAGING_ALLOWED_EMAILS ?? "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean));
}

export function stagingEmailAllowed(email, env = process.env) {
  if (deploymentEnvironment(env) !== "staging") return true;
  return stagingAllowedEmails(env).has(email.trim().toLowerCase());
}
