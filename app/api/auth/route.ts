import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { db } from "@/lib/db";
import { createSessionToken, decryptMfaSecret, hashPassword, issueSession, recordAudit, revokeSession, sessionCookieName, verifyPassword, verifyTotp } from "@/lib/auth";
import { isPostgresRuntime } from "@/lib/postgres";
import { rejectCrossOrigin } from "@/lib/request-origin";
import { loginPostgres, revokePostgresSession, setPostgresSessionCookie, getPostgresPrincipal } from "@/lib/pg-auth";
import { stagingEmailAllowed } from "@/lib/staging-access.mjs";

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(256),
  totpCode: z.string().max(6).nullable().optional(),
  recoveryCode: z.string().max(32).nullable().optional(),
});

function setSessionCookie(response: NextResponse, userId: string): void {
  const { token, maxAge } = issueSession(userId);
  response.cookies.set(sessionCookieName, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    maxAge,
    path: "/",
  });
}

export async function POST(request: NextRequest) {
  const originError = rejectCrossOrigin(request);
  if (originError) return originError;
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const parsed = loginSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: "Enter a valid email and password." }, { status: 400 });
  if (!stagingEmailAllowed(parsed.data.email)) {
    return NextResponse.json({ error: "This staging account is not authorized." }, { status: 403 });
  }
  if (isPostgresRuntime) {
    try {
      const result = await loginPostgres({
        ...parsed.data,
        email: parsed.data.email.trim().toLowerCase(),
      }, createSessionToken);
      if (result.status !== 200) return NextResponse.json({ error: result.error, mfaRequired: result.mfaRequired }, { status: result.status });
      const response = NextResponse.json({ ok: true, role: result.role, name: result.name, mfaEnrollmentRequired: result.enrollmentRequired });
      setPostgresSessionCookie(response, result.session.token, result.session.maxAge);
      return response;
    } catch (error) {
      console.error("PostgreSQL authentication failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      return NextResponse.json({ error: "PostgreSQL authentication service is unavailable." }, { status: 503 });
    }
  }
  const email = parsed.data.email.trim().toLowerCase();
  const clientKey = createHash("sha256").update(`login-email:${email}`).digest("hex");
  const now = Math.floor(Date.now() / 1000);
  const rate = db.prepare("SELECT failures,window_started FROM auth_rate_limits WHERE key_hash=?").get(clientKey) as
    | { failures: number; window_started: number }
    | undefined;
  if (rate && now - rate.window_started < 900 && rate.failures >= 5) {
    return NextResponse.json({ error: "Too many login attempts. Wait 15 minutes and try again." }, { status: 429 });
  }

  const user = db.prepare("SELECT id,email,password_hash,name,role,email_verified_at FROM users WHERE email=? AND is_active=1").get(email) as
    | { id: string; email: string; password_hash: string; name: string; role: string; email_verified_at: string | null }
    | undefined;
  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
    const nextFailures = rate && now - rate.window_started < 900 ? rate.failures + 1 : 1;
    const start = rate && now - rate.window_started < 900 ? rate.window_started : now;
    db.prepare("INSERT INTO auth_rate_limits (key_hash,failures,window_started) VALUES (?,?,?) ON CONFLICT(key_hash) DO UPDATE SET failures=excluded.failures,window_started=excluded.window_started")
      .run(clientKey, nextFailures, start);
    return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
  }

  if (process.env.NODE_ENV === "production" && user.id.endsWith("-demo")) {
    return NextResponse.json({ error: "Demo accounts are disabled outside local development." }, { status: 403 });
  }

  if (!user.email_verified_at && !user.id.endsWith("-demo")) {
    return NextResponse.json({ error: "Verify your email before signing in. Local email capture is not configured." }, { status: 403 });
  }

  const mfa = db.prepare("SELECT secret_ciphertext,enabled_at FROM mfa_credentials WHERE user_id=?").get(user.id) as
    | { secret_ciphertext: string; enabled_at: string | null }
    | undefined;
  if (process.env.NODE_ENV === "production" && ["tax_preparer", "tax_reviewer", "administrator", "super_administrator"].includes(user.role) && !mfa?.enabled_at) {
    return NextResponse.json({ error: "Staff sign-in is unavailable until an administrator provisions required authenticator MFA." }, { status: 403 });
  }
  if (mfa?.enabled_at) {
    if (!parsed.data.totpCode && !parsed.data.recoveryCode) {
      return NextResponse.json({ error: "Enter your authenticator code or a one-time recovery code.", mfaRequired: true }, { status: 401 });
    }
    let mfaValid = Boolean(parsed.data.totpCode && verifyTotp(decryptMfaSecret(mfa.secret_ciphertext), parsed.data.totpCode));
    if (!mfaValid && parsed.data.recoveryCode) {
      const codeHash = createHash("sha256").update(parsed.data.recoveryCode.trim().toUpperCase()).digest("hex");
      const consumed = db.transaction(() => db.prepare("UPDATE mfa_recovery_codes SET used_at=CURRENT_TIMESTAMP WHERE user_id=? AND code_hash=? AND used_at IS NULL")
        .run(user.id, codeHash).changes === 1).immediate();
      mfaValid = consumed;
    }
    if (!mfaValid) {
      const nextFailures = rate && now - rate.window_started < 900 ? rate.failures + 1 : 1;
      const start = rate && now - rate.window_started < 900 ? rate.window_started : now;
      db.prepare("INSERT INTO auth_rate_limits (key_hash,failures,window_started) VALUES (?,?,?) ON CONFLICT(key_hash) DO UPDATE SET failures=excluded.failures,window_started=excluded.window_started")
        .run(clientKey, nextFailures, start);
      return NextResponse.json({ error: "Invalid email, password, or authenticator code." }, { status: 401 });
    }
  }

  if (!user.password_hash.startsWith("scrypt$")) {
    db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(hashPassword(parsed.data.password), user.id);
  }
  db.prepare("DELETE FROM auth_rate_limits WHERE key_hash=?").run(clientKey);
  recordAudit(user.id, "login.success", user.id);

  const response = NextResponse.json({ ok: true, role: user.role, name: user.name });
  setSessionCookie(response, user.id);
  return response;
}

export async function DELETE(request: NextRequest) {
  const originError = rejectCrossOrigin(request);
  if (originError) return originError;
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName)?.value;
  if (isPostgresRuntime) {
    const principal = token ? await getPostgresPrincipal() : null;
    if (principal && token) await revokePostgresSession(principal.actor.id, token);
  } else {
    revokeSession(token);
  }
  const response = NextResponse.json({ ok: true });
  response.cookies.set(sessionCookieName, "", { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", maxAge: 0, path: "/" });
  return response;
}
