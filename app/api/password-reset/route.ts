import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { hashPassword, recordAudit, revokeUserSessions } from "@/lib/auth";
import { completePostgresPasswordReset, requestPostgresPasswordReset } from "@/lib/pg-recovery";
import { isPostgresRuntime } from "@/lib/postgres";

const requestSchema = z.object({ action: z.literal("request"), email: z.string().email().max(254) });
const completeSchema = z.object({ action: z.literal("complete"), token: z.string().min(32).max(128), password: z.string().min(12).max(128) });

function originAllowed(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === request.nextUrl.host;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  if (!originAllowed(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  if (process.env.NODE_ENV === "production" || process.env.ENABLE_LOCAL_WORKFLOWS === "false") {
    return NextResponse.json({ error: "Password recovery is unavailable until an approved email delivery workflow is configured." }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  if (body && typeof body === "object" && "action" in body && body.action === "request") {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    const email = parsed.data.email.trim().toLowerCase();
    if (isPostgresRuntime) return requestPostgresPasswordReset(email, new URL(request.url).origin);
    const key = createHash("sha256").update(`password-reset:${email}`).digest("hex");
    const now = Math.floor(Date.now() / 1000);
    const rate = db.prepare("SELECT failures,window_started FROM auth_rate_limits WHERE key_hash=?").get(key) as
      | { failures: number; window_started: number }
      | undefined;
    if (rate && now - rate.window_started < 3600 && rate.failures >= 3) {
      return NextResponse.json({ error: "Please wait before requesting another local recovery link." }, { status: 429 });
    }
    const failures = rate && now - rate.window_started < 3600 ? rate.failures + 1 : 1;
    const windowStarted = rate && now - rate.window_started < 3600 ? rate.window_started : now;
    db.prepare("INSERT INTO auth_rate_limits (key_hash,failures,window_started) VALUES (?,?,?) ON CONFLICT(key_hash) DO UPDATE SET failures=excluded.failures,window_started=excluded.window_started")
      .run(key, failures, windowStarted);

    const user = db.prepare("SELECT id,email FROM users WHERE email=?").get(email) as { id: string; email: string } | undefined;
    if (!user) return NextResponse.json({ ok: true, message: "If the account exists, a recovery link is available in this local demo." });

    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const expiresAt = now + 20 * 60;
    const resetUrl = new URL(`/reset-password?token=${encodeURIComponent(token)}`, request.url).toString();
    db.transaction(() => {
      db.prepare("INSERT INTO password_resets (user_id,token_hash,expires_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,created_at=CURRENT_TIMESTAMP")
        .run(user.id, tokenHash, expiresAt);
      db.prepare("INSERT INTO email_capture (id,recipient,subject,body) VALUES (?,?,?,?)")
        .run(randomUUID(), email, "Reset your Protaxfiler demo password", resetUrl);
      recordAudit(user.id, "account.password_reset_requested", user.id);
    }).immediate();
    return NextResponse.json({
      ok: true,
      message: "If the account exists, a recovery link is available in this local demo.",
      recoveryUrl: resetUrl,
    });
  }

  const parsed = completeSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Provide a valid recovery token and a password with at least 12 characters." }, { status: 400 });
  if (isPostgresRuntime) return completePostgresPasswordReset(parsed.data.token, parsed.data.password);
  const tokenHash = createHash("sha256").update(parsed.data.token).digest("hex");
  const now = Math.floor(Date.now() / 1000);
  const result = db.transaction(() => {
    const reset = db.prepare("SELECT user_id,expires_at FROM password_resets WHERE token_hash=?").get(tokenHash) as
      | { user_id: string; expires_at: number }
      | undefined;
    if (!reset || reset.expires_at <= now) return false;
    db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(hashPassword(parsed.data.password), reset.user_id);
    db.prepare("DELETE FROM password_resets WHERE user_id=?").run(reset.user_id);
    db.prepare("DELETE FROM auth_rate_limits WHERE key_hash=?")
      .run(createHash("sha256").update(`password-reset:${(db.prepare("SELECT email FROM users WHERE id=?").get(reset.user_id) as { email: string }).email.toLowerCase()}`).digest("hex"));
    revokeUserSessions(reset.user_id);
    recordAudit(reset.user_id, "account.password_reset_completed", reset.user_id);
    return true;
  }).immediate();
  if (!result) return NextResponse.json({ error: "Recovery link is invalid or expired." }, { status: 400 });
  return NextResponse.json({ ok: true, message: "Password updated. Sign in with your new password." });
}
