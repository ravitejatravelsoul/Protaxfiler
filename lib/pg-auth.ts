import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { decryptMfaSecret, getActor, hashPassword, matchTotpStep, sessionCookieName, verifyPassword, type Actor, type UserRole } from "@/lib/auth";
import { pgQuery, withPgActor } from "@/lib/postgres";
import { publicOrigin } from "@/lib/request-origin";
import { stagingEmailAllowed } from "@/lib/staging-access.mjs";

export async function registerCustomerPostgres(input: {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  referralCode: string;
}, origin: string): Promise<{ id: string; ownReferralCode: string; verificationUrl: string }> {
  const id = randomUUID();
  const ownReferralCode = randomBytes(7).toString("hex").toUpperCase();
  const verifyToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(verifyToken).digest("hex");
  const email = input.email.trim().toLowerCase();
  const fullName = `${input.firstName} ${input.lastName}`.trim();
  const verificationUrl = `${origin}/api/verify-email?token=${encodeURIComponent(verifyToken)}`;
  const profile = JSON.stringify({ firstName: input.firstName, lastName: input.lastName, email });
  const account = [
    id, email, hashPassword(input.password), fullName, ownReferralCode, tokenHash,
    Math.floor(Date.now() / 1000) + 60 * 60 * 24, verificationUrl, profile,
  ];
  const referralCode = input.referralCode.trim().toUpperCase();
  if (referralCode) {
    await pgQuery("SELECT register_referred_customer($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)", [...account, referralCode]);
  } else {
    await pgQuery("SELECT register_customer($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)", account);
  }
  return { id, ownReferralCode, verificationUrl };
}

export async function verifyEmailPostgres(tokenHash: string): Promise<boolean> {
  const result = await pgQuery<{ verified: boolean }>("SELECT verify_email_token($1) AS verified", [tokenHash]);
  return result.rows[0]?.verified === true;
}

export async function loginPostgres(
  input: { email: string; password: string; totpCode?: string | null; recoveryCode?: string | null },
  tokenFactory: (id: string) => { token: string; maxAge: number },
) {
  if (!stagingEmailAllowed(input.email)) {
    return { status: 403, error: "This staging account is not authorized.", mfaRequired: false } as const;
  }
  const keyHash = sha256(`login-email:${input.email}`);
  const now = Math.floor(Date.now() / 1000);
  if (await isThrottled(keyHash, now)) {
    return { status: 429, error: "Too many login attempts. Wait 15 minutes and try again.", mfaRequired: false } as const;
  }
  const user = await findIdentity(input.email);
  if (!user || !user.is_active || !passwordMatches(input.password, user.password_hash)) {
    await recordFailure(keyHash);
    return { status: 401, error: "Invalid email or password.", mfaRequired: false } as const;
  }
  if (!user.email_verified_at) return { status: 403, error: "Verify your email before signing in.", mfaRequired: false } as const;

  let totpStep: number | null = null;
  let recoveryHash: string | null = null;
  if (user.mfa_enabled && user.mfa_secret_ciphertext) {
    const recoveryCode = input.recoveryCode?.trim().toUpperCase();
    if (!input.totpCode && !recoveryCode) {
      return { status: 401, error: "Enter your authenticator code or a one-time recovery code.", mfaRequired: true } as const;
    }
    if (input.totpCode) totpStep = matchTotpStep(decryptMfaSecret(user.mfa_secret_ciphertext), input.totpCode);
    if (totpStep === null && recoveryCode) recoveryHash = sha256(recoveryCode);
  }

  const session = tokenFactory(user.id);
  // The database consumes the second factor and creates the session in one transaction.
  const started = await pgQuery<{ result: "ok" | "enrollment" | "denied" }>(
    "SELECT app_start_session($1,$2,$3,$4,$5) AS result",
    [user.id, sha256(session.token), now + session.maxAge, totpStep, recoveryHash],
  );
  const result = started.rows[0]?.result;
  if (result !== "ok" && result !== "enrollment") {
    await recordFailure(keyHash);
    await pgQuery("SELECT app_record_mfa_failure($1)", [user.id]);
    return { status: 401, error: "Invalid email, password, or authenticator code.", mfaRequired: true } as const;
  }
  await pgQuery("SELECT app_clear_auth_failure($1)", [keyHash]);
  return { status: 200, role: user.role, name: user.name, session, enrollmentRequired: result === "enrollment" } as const;
}

export type PostgresIdentity = {
  id: string; email: string; password_hash: string; name: string; role: UserRole;
  email_verified_at: string | null; is_active: boolean;
  mfa_secret_ciphertext: string | null; mfa_enabled: boolean;
};

export async function findIdentity(email: string): Promise<PostgresIdentity | undefined> {
  const result = await pgQuery<PostgresIdentity>("SELECT * FROM app_authenticate_identity($1)", [email]);
  return result.rows[0];
}

export function passwordMatches(password: string, stored: string): boolean {
  // PostgreSQL never stores legacy plaintext values; anything else is a disabled password.
  return stored.startsWith("scrypt$") && verifyPassword(password, stored);
}

export async function isThrottled(keyHash: string, now = Math.floor(Date.now() / 1000)): Promise<boolean> {
  const rate = await pgQuery<{ failures: number; window_started: string }>("SELECT * FROM app_get_auth_failures($1)", [keyHash]);
  const existing = rate.rows[0];
  return Boolean(existing && now - Number(existing.window_started) < 900 && existing.failures >= 5);
}

export async function recordFailure(keyHash: string): Promise<void> {
  await pgQuery("SELECT * FROM app_record_auth_failure($1,$2)", [keyHash, Math.floor(Date.now() / 1000)]);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export type PostgresPrincipal = { actor: Actor; enrollmentOnly: boolean; sessionHash: string };

/** A full session, or the setup-only session that staff hold before MFA is enabled. */
export async function getPostgresPrincipal(): Promise<PostgresPrincipal | null> {
  const token = (await cookies()).get(sessionCookieName)?.value;
  if (!token) return null;
  const sessionHash = sha256(token);
  const actor = await getActor();
  if (actor) return { actor, enrollmentOnly: false, sessionHash };
  const pending = await pgQuery<Actor>("SELECT * FROM app_pending_staff_enrollment($1)", [sessionHash]);
  return pending.rows[0] ? { actor: pending.rows[0], enrollmentOnly: true, sessionHash } : null;
}

export async function revokePostgresSession(actorId: string, token: string): Promise<void> {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await withPgActor(actorId, async (client) => {
    await client.query("UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND token_hash=$2 AND revoked_at IS NULL", [actorId, tokenHash]);
  });
}

export function setPostgresSessionCookie(response: NextResponse, token: string, maxAge: number): void {
  response.cookies.set("ptf_session", token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    maxAge,
    path: "/",
  });
}

export function postgresRequestOrigin(request: NextRequest): string {
  return publicOrigin(request);
}
