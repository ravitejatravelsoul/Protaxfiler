import { timingSafeEqual } from "node:crypto";
import { deploymentEnvironment } from "./deployment.mjs";

export function externalHealthEnabled(env = process.env) {
  return deploymentEnvironment(env) === "staging" && env.PROTAXFILER_EXTERNAL_HEALTH_ENABLED === "true"
    && typeof env.PROTAXFILER_EXTERNAL_HEALTH_TOKEN === "string" && env.PROTAXFILER_EXTERNAL_HEALTH_TOKEN.length >= 32;
}

export function externalHealthAuthorized(authorization, env = process.env) {
  const expected = env.PROTAXFILER_EXTERNAL_HEALTH_TOKEN;
  if (!externalHealthEnabled(env) || !authorization?.startsWith("Bearer ") || !expected) return false;
  const provided = Buffer.from(authorization.slice(7));
  const secret = Buffer.from(expected);
  return provided.length === secret.length && timingSafeEqual(provided, secret);
}
