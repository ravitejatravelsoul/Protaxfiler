import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { createSessionToken, createTotpSecret, decryptMfaSecret, encryptMfaSecret, matchTotpStep } from "@/lib/auth";
import {
  findIdentity, getPostgresPrincipal, isThrottled, passwordMatches, recordFailure,
  setPostgresSessionCookie, sha256, type PostgresPrincipal,
} from "@/lib/pg-auth";
import { pgQuery, withPgActor } from "@/lib/postgres";

type SecurityRequest =
  | { action: "begin-mfa" }
  | { action: "confirm-mfa"; code: string }
  | { action: "regenerate-codes"; code: string }
  | { action: "disable-mfa"; code: string; password: string };

const noStore = { "Cache-Control": "no-store" };

export async function getPostgresSecurity(): Promise<NextResponse> {
  const principal = await getPostgresPrincipal();
  if (!principal) return fail("Sign in to continue.", 401);
  const state = await mfaState(principal.actor.id);
  return NextResponse.json({
    mfaEnabled: state?.enabled === true,
    enrollmentRequired: principal.enrollmentOnly,
    canDisable: principal.actor.role === "customer",
    canRegenerate: true,
    role: principal.actor.role,
  }, { headers: noStore });
}

export async function postPostgresSecurity(input: SecurityRequest): Promise<NextResponse> {
  const principal = await getPostgresPrincipal();
  if (!principal) return fail("Sign in to continue.", 401);
  try {
    if (input.action === "begin-mfa") return await beginEnrollment(principal);

    const throttleKey = sha256(`mfa-code:${principal.actor.id}`);
    if (await isThrottled(throttleKey)) return fail("Too many invalid codes. Wait 15 minutes and try again.", 429);
    const state = await mfaState(principal.actor.id);
    if (input.action === "confirm-mfa") {
      if (!state || state.enabled) return fail("Start MFA setup before confirming it.", 409);
    } else if (!state?.enabled) {
      return fail("Authenticator MFA is not enabled.", 409);
    }
    const step = matchTotpStep(decryptMfaSecret(state.secret_ciphertext), input.code);
    if (step === null) return await rejectCode(throttleKey);

    if (input.action === "confirm-mfa") return await confirmEnrollment(principal, step, throttleKey);
    if (principal.enrollmentOnly) return fail("Finish MFA setup first.", 403);

    if (input.action === "regenerate-codes") {
      const codes = newRecoveryCodes();
      const replaced = await withPgActor(principal.actor.id, async (client) => {
        const result = await client.query<{ ok: boolean }>("SELECT app_regenerate_mfa_codes($1,$2,$3) AS ok",
          [codes.map(sha256), step, principal.sessionHash]);
        return result.rows[0]?.ok === true;
      });
      if (!replaced) return await rejectCode(throttleKey);
      return NextResponse.json({ ok: true, recoveryCodes: codes, message: "New recovery codes created. Previous codes no longer work." }, { headers: noStore });
    }

    if (principal.actor.role !== "customer") return fail("Staff accounts must keep authenticator MFA enabled.", 403);
    const identity = await findIdentity(principal.actor.email);
    if (!identity || !passwordMatches(input.password, identity.password_hash)) {
      await recordFailure(throttleKey);
      return fail("Password or authenticator code is invalid.", 401);
    }
    const disabled = await withPgActor(principal.actor.id, async (client) => {
      const result = await client.query<{ ok: boolean }>("SELECT app_disable_customer_mfa($1,$2) AS ok", [step, principal.sessionHash]);
      return result.rows[0]?.ok === true;
    });
    if (!disabled) return await rejectCode(throttleKey);
    return NextResponse.json({ ok: true, message: "MFA disabled; all active sessions were signed out." });
  } catch (error) {
    console.error("PostgreSQL MFA operation failed", {
      action: input.action,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return fail("PostgreSQL security service is unavailable.", 503);
  }
}

async function beginEnrollment(principal: PostgresPrincipal): Promise<NextResponse> {
  const secret = createTotpSecret();
  const stored = await withPgActor(principal.actor.id, async (client) => {
    const result = await client.query<{ ok: boolean }>("SELECT app_store_mfa_secret($1,$2) AS ok",
      [encryptMfaSecret(secret), principal.sessionHash]);
    return result.rows[0]?.ok === true;
  });
  if (!stored) return fail("Authenticator MFA is already enabled.", 409);
  const label = encodeURIComponent(`Protaxfiler:${principal.actor.email}`);
  const issuer = encodeURIComponent("Protaxfiler Local Demo");
  return NextResponse.json({
    secret,
    manualEntry: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`,
    message: "Add the secret to an authenticator app, then confirm with its current six-digit code.",
  }, { headers: noStore });
}

async function confirmEnrollment(principal: PostgresPrincipal, step: number, throttleKey: string): Promise<NextResponse> {
  const codes = newRecoveryCodes();
  const session = createSessionToken(principal.actor.id);
  const enabled = await withPgActor(principal.actor.id, async (client) => {
    const result = await client.query<{ ok: boolean }>("SELECT app_enable_mfa($1,$2,$3,$4,$5) AS ok", [
      codes.map(sha256), step, principal.sessionHash, sha256(session.token), Math.floor(Date.now() / 1000) + session.maxAge,
    ]);
    return result.rows[0]?.ok === true;
  });
  if (!enabled) return await rejectCode(throttleKey);
  await pgQuery("SELECT app_clear_auth_failure($1)", [throttleKey]);
  const response = NextResponse.json({
    ok: true,
    recoveryCodes: codes,
    message: "Authenticator MFA is enabled and your other sessions were revoked. Save these one-time recovery codes now; they will not be shown again.",
  }, { headers: noStore });
  setPostgresSessionCookie(response, session.token, session.maxAge);
  return response;
}

async function mfaState(actorId: string) {
  return withPgActor(actorId, async (client) => {
    const result = await client.query<{ enabled: boolean; secret_ciphertext: string }>("SELECT * FROM app_get_mfa_state()");
    return result.rows[0];
  });
}

async function rejectCode(throttleKey: string): Promise<NextResponse> {
  await recordFailure(throttleKey);
  return fail("Authenticator code is invalid, expired or already used.", 400);
}

function newRecoveryCodes(): string[] {
  return Array.from({ length: 10 }, () => randomBytes(8).toString("hex").toUpperCase());
}

function fail(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status });
}
