import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { hashPassword, verifyPassword } from "@/lib/auth";
import { pgQuery, withPgActor } from "@/lib/postgres";

export async function registerCustomerPostgres(input: {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  referralCode: string;
}, origin: string): Promise<{ id: string; ownReferralCode: string; verificationUrl: string }> {
  if (input.referralCode) throw Object.assign(new Error("Referral attribution is not yet migrated to PostgreSQL."), { status: 501 });
  const id = randomUUID();
  const ownReferralCode = randomBytes(7).toString("hex").toUpperCase();
  const verifyToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(verifyToken).digest("hex");
  const email = input.email.trim().toLowerCase();
  const fullName = `${input.firstName} ${input.lastName}`.trim();
  const verificationUrl = `${origin}/api/verify-email?token=${encodeURIComponent(verifyToken)}`;
  const profile = JSON.stringify({ firstName: input.firstName, lastName: input.lastName, email });
  await pgQuery("SELECT register_customer($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)", [
    id, email, hashPassword(input.password), fullName, ownReferralCode, tokenHash,
    Math.floor(Date.now() / 1000) + 60 * 60 * 24, verificationUrl, profile,
  ]);
  return { id, ownReferralCode, verificationUrl };
}

export async function verifyEmailPostgres(tokenHash: string): Promise<boolean> {
  const result = await pgQuery<{ verified: boolean }>("SELECT verify_email_token($1) AS verified", [tokenHash]);
  return result.rows[0]?.verified === true;
}

export async function loginPostgres(email: string, password: string, tokenFactory: (id: string) => { token: string; maxAge: number }) {
  const keyHash = createHash("sha256").update(`login-email:${email}`).digest("hex");
  const now = Math.floor(Date.now() / 1000);
  const rate = await pgQuery<{ failures: number; window_started: string }>(
    "SELECT failures,window_started FROM auth_rate_limits WHERE key_hash=$1", [keyHash],
  );
  const existing = rate.rows[0];
  if (existing && now - Number(existing.window_started) < 900 && existing.failures >= 5) {
    return { status: 429, error: "Too many login attempts. Wait 15 minutes and try again." } as const;
  }

  const result = await pgQuery<{
    id: string; email: string; password_hash: string; name: string; role: string;
    email_verified_at: string | null; is_active: boolean;
  }>("SELECT * FROM authenticate_user($1)", [email]);
  const user = result.rows[0];
  if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
    await pgQuery(`INSERT INTO auth_rate_limits(key_hash,failures,window_started)
      VALUES($1,1,$2)
      ON CONFLICT(key_hash) DO UPDATE SET
        failures=CASE WHEN EXCLUDED.window_started-auth_rate_limits.window_started<900 THEN auth_rate_limits.failures+1 ELSE 1 END,
        window_started=CASE WHEN EXCLUDED.window_started-auth_rate_limits.window_started<900 THEN auth_rate_limits.window_started ELSE EXCLUDED.window_started END`,
    [keyHash, now]);
    return { status: 401, error: "Invalid email or password." } as const;
  }
  if (user.role !== "customer") {
    return { status: 403, error: "Staff authentication is not enabled in PostgreSQL mode." } as const;
  }
  if (!user.email_verified_at) return { status: 403, error: "Verify your email before signing in." } as const;

  const session = tokenFactory(user.id);
  const tokenHash = createHash("sha256").update(session.token).digest("hex");
  await withPgActor(user.id, async (client) => {
    await client.query("INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)", [
      tokenHash, user.id, Math.floor(Date.now() / 1000) + session.maxAge,
    ]);
    await client.query("DELETE FROM auth_sessions WHERE user_id=$1 AND (expires_at<=$2 OR revoked_at IS NOT NULL)", [user.id, now]);
    await client.query("INSERT INTO audit_logs(actor_id,action,target_id) VALUES($1,'login.success',$2)", [user.id, user.id]);
  });
  await pgQuery("DELETE FROM auth_rate_limits WHERE key_hash=$1", [keyHash]);
  return { status: 200, user: { ...user, session } } as const;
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
  return new URL(request.url).origin;
}
