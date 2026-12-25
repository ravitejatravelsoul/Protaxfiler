import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  AuthorizationError,
  createTotpSecret,
  decryptMfaSecret,
  encryptMfaSecret,
  getActor,
  recordAudit,
  revokeUserSessions,
  requireRole,
  verifyPassword,
  verifyTotp,
} from "@/lib/auth";
import { db } from "@/lib/db";

const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("begin-mfa") }),
  z.object({ action: z.literal("confirm-mfa"), code: z.string().regex(/^\d{6}$/) }),
  z.object({ action: z.literal("disable-mfa"), code: z.string().regex(/^\d{6}$/), password: z.string().min(1).max(256) }),
]);

function originAllowed(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === request.nextUrl.host;
  } catch {
    return false;
  }
}

export async function GET() {
  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  try {
    requireRole(actor, ["customer", "tax_preparer", "tax_reviewer", "administrator", "super_administrator"]);
  } catch (error) {
    if (error instanceof AuthorizationError) return NextResponse.json({ error: error.message }, { status: 403 });
    throw error;
  }
  const credential = db.prepare("SELECT enabled_at FROM mfa_credentials WHERE user_id=?").get(actor.id) as { enabled_at: string | null } | undefined;
  return NextResponse.json({ mfaEnabled: Boolean(credential?.enabled_at) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  if (!originAllowed(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "Invalid MFA request." }, { status: 400 });
  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });

  try {
    requireRole(actor, ["customer", "tax_preparer", "tax_reviewer", "administrator", "super_administrator"]);
    const current = db.prepare("SELECT secret_ciphertext,enabled_at FROM mfa_credentials WHERE user_id=?").get(actor.id) as
      | { secret_ciphertext: string; enabled_at: string | null }
      | undefined;

    if (parsed.data.action === "begin-mfa") {
      if (current?.enabled_at) return NextResponse.json({ error: "Authenticator MFA is already enabled." }, { status: 409 });
      const secret = createTotpSecret();
      db.prepare("INSERT INTO mfa_credentials (user_id,secret_ciphertext,enabled_at) VALUES (?,?,NULL) ON CONFLICT(user_id) DO UPDATE SET secret_ciphertext=excluded.secret_ciphertext,enabled_at=NULL,updated_at=CURRENT_TIMESTAMP")
        .run(actor.id, encryptMfaSecret(secret));
      const label = encodeURIComponent(`Protaxfiler:${actor.email}`);
      const issuer = encodeURIComponent("Protaxfiler Local Demo");
      return NextResponse.json({
        secret,
        manualEntry: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`,
        message: "Add the secret to an authenticator app, then confirm with its current six-digit code.",
      }, { headers: { "Cache-Control": "no-store" } });
    }

    if (parsed.data.action === "confirm-mfa") {
      if (!current || current.enabled_at) return NextResponse.json({ error: "Start MFA setup before confirming it." }, { status: 409 });
      if (!verifyTotp(decryptMfaSecret(current.secret_ciphertext), parsed.data.code)) {
        return NextResponse.json({ error: "Authenticator code is invalid or expired." }, { status: 400 });
      }
      db.prepare("UPDATE mfa_credentials SET enabled_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND enabled_at IS NULL")
        .run(actor.id);
      recordAudit(actor.id, "account.mfa_enabled", actor.id);
      return NextResponse.json({ ok: true, message: "Authenticator MFA is enabled for future sign-ins." });
    }

    if (!current?.enabled_at) return NextResponse.json({ error: "Authenticator MFA is not enabled." }, { status: 409 });
    const user = db.prepare("SELECT password_hash FROM users WHERE id=?").get(actor.id) as { password_hash: string } | undefined;
    if (!user || !verifyPassword(parsed.data.password, user.password_hash) ||
        !verifyTotp(decryptMfaSecret(current.secret_ciphertext), parsed.data.code)) {
      return NextResponse.json({ error: "Password or authenticator code is invalid." }, { status: 401 });
    }
    db.transaction(() => {
      db.prepare("DELETE FROM mfa_credentials WHERE user_id=?").run(actor.id);
      revokeUserSessions(actor.id);
      recordAudit(actor.id, "account.mfa_disabled", actor.id);
    })();
    return NextResponse.json({ ok: true, message: "MFA disabled; all active sessions were signed out." });
  } catch (error) {
    if (error instanceof AuthorizationError) return NextResponse.json({ error: error.message }, { status: 403 });
    throw error;
  }
}
