import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { recordAudit } from "@/lib/auth";
import { isPostgresRuntime } from "@/lib/postgres";
import { verifyEmailPostgres } from "@/lib/pg-auth";
import { publicOrigin } from "@/lib/request-origin";

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  if (token.length < 32 || token.length > 128) {
    return NextResponse.json({ error: "Verification link is invalid." }, { status: 400 });
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");
  if (isPostgresRuntime) {
    const verified = await verifyEmailPostgres(tokenHash);
    if (!verified) return NextResponse.json({ error: "Verification link is invalid or expired." }, { status: 400 });
    return verificationRedirect(request);
  }
  const verification = db.prepare("SELECT user_id,expires_at FROM email_verifications WHERE token_hash=?").get(tokenHash) as
    | { user_id: string; expires_at: number }
    | undefined;
  if (!verification || verification.expires_at < Math.floor(Date.now() / 1000)) {
    return NextResponse.json({ error: "Verification link is invalid or expired." }, { status: 400 });
  }

  const verify = db.transaction(() => {
    db.prepare("UPDATE users SET email_verified_at=CURRENT_TIMESTAMP WHERE id=?").run(verification.user_id);
    db.prepare("DELETE FROM email_verifications WHERE user_id=?").run(verification.user_id);
    recordAudit(verification.user_id, "account.email_verified", verification.user_id);
  });
  verify();

  return verificationRedirect(request);
}

function verificationRedirect(request: NextRequest): NextResponse {
  const response = NextResponse.redirect(new URL("/login?verified=1", publicOrigin(request)));
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  return response;
}
