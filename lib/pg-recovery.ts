import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { hashPassword } from "@/lib/auth";
import { sha256 } from "@/lib/pg-auth";
import { pgQuery } from "@/lib/postgres";

export const passwordResetLifetimeSeconds = 20 * 60;

/** Responds identically for known and unknown addresses; the link only goes to email capture. */
export async function requestPostgresPasswordReset(email: string, origin: string): Promise<NextResponse> {
  try {
    const now = Math.floor(Date.now() / 1000);
    const allowed = await pgQuery<{ ok: boolean }>("SELECT app_begin_password_recovery($1,$2) AS ok", [sha256(`password-reset:${email}`), now]);
    if (!allowed.rows[0]?.ok) {
      return NextResponse.json({ error: "Please wait before requesting another local recovery link." }, { status: 429 });
    }
    const token = randomBytes(32).toString("base64url");
    await pgQuery("SELECT app_request_password_reset($1,$2,$3,$4)", [
      email, sha256(token), now + passwordResetLifetimeSeconds, resetPasswordUrl(origin, token),
    ]);
    return NextResponse.json({ ok: true, message: "If the account exists, a recovery message was added to the local email capture." });
  } catch (error) {
    return unavailable(error);
  }
}

export async function completePostgresPasswordReset(token: string, password: string): Promise<NextResponse> {
  try {
    const result = await pgQuery<{ ok: boolean }>("SELECT app_complete_password_reset($1,$2) AS ok", [sha256(token), hashPassword(password)]);
    if (!result.rows[0]?.ok) return NextResponse.json({ error: "Recovery link is invalid or expired." }, { status: 400 });
    return NextResponse.json({ ok: true, message: "Password updated. Sign in with your new password." });
  } catch (error) {
    return unavailable(error);
  }
}

export function resetPasswordUrl(origin: string, token: string): string {
  return `${origin}/reset-password?token=${encodeURIComponent(token)}`;
}

function unavailable(error: unknown): NextResponse {
  console.error("PostgreSQL password recovery failed", {
    errorName: error instanceof Error ? error.name : "UnknownError",
  });
  return NextResponse.json({ error: "PostgreSQL password recovery is unavailable." }, { status: 503 });
}
