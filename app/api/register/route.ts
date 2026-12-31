import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { hashPassword, recordAudit } from "@/lib/auth";
import { isPostgresRuntime } from "@/lib/postgres";
import { registerCustomerPostgres } from "@/lib/pg-auth";
import { pgRefusal } from "@/lib/pg-errors";
import { deploymentEnvironment, localWorkflowsEnabled } from "@/lib/deployment.mjs";
import { stagingEmailAllowed } from "@/lib/staging-access.mjs";
import { publicOrigin, rejectCrossOrigin } from "@/lib/request-origin";

const registerSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(128),
  referralCode: z.string().trim().max(32).optional().default(""),
});

export async function POST(request: NextRequest) {
  const originError = rejectCrossOrigin(request);
  if (originError) return originError;
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = registerSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the registration details." }, { status: 400 });
  }

  if (!localWorkflowsEnabled()) {
    return NextResponse.json({ error: "Account creation is disabled until approved verification email delivery is configured." }, { status: 503 });
  }
  if (!stagingEmailAllowed(parsed.data.email)) {
    return NextResponse.json({ error: "This staging account is not authorized." }, { status: 403 });
  }

  if (isPostgresRuntime) {
    try {
      const result = await registerCustomerPostgres(parsed.data, publicOrigin(request));
      // In staging the link travels only by email, as it would for a real account.
      const staging = deploymentEnvironment() === "staging";
      return NextResponse.json({
        ok: true,
        message: staging ? "Account created. Open the verification email before signing in."
          : "Account created. Verify the local email-capture link before signing in.",
        verificationUrl: staging ? undefined : result.verificationUrl,
        referralCode: result.ownReferralCode,
      }, { status: 201 });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });
      }
      const refusal = pgRefusal(error);
      if (refusal) return refusal;
      console.error("PostgreSQL customer registration failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      return NextResponse.json({ error: "PostgreSQL account registration failed." }, { status: 503 });
    }
  }

  const email = parsed.data.email.toLowerCase();
  const referralCode = parsed.data.referralCode.trim().toUpperCase();
  const existing = db.prepare("SELECT 1 AS found FROM users WHERE email=?").get(email);
  if (existing) return NextResponse.json({ error: "An account with this email already exists." }, { status: 409 });

  let referral: { id: string } | undefined;
  if (referralCode) {
    const activeCampaign = db.prepare(`
      SELECT id FROM referral_campaigns
      WHERE enabled=1 AND (starts_at IS NULL OR starts_at<=CURRENT_TIMESTAMP)
        AND (ends_at IS NULL OR ends_at>=CURRENT_TIMESTAMP)
      ORDER BY created_at DESC LIMIT 1
    `);
    const campaign = activeCampaign.get() as { id: string } | undefined;
    const referrer = db.prepare("SELECT id FROM users WHERE referral_code=? AND role='customer'").get(referralCode) as { id: string } | undefined;
    if (!campaign || !referrer) return NextResponse.json({ error: "This referral code is invalid or the campaign is unavailable." }, { status: 400 });
    referral = { id: campaign.id };
  }

  const id = randomUUID();
  const ownReferralCode = randomBytes(7).toString("hex").toUpperCase();
  const verifyToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(verifyToken).digest("hex");
  const fullName = `${parsed.data.firstName} ${parsed.data.lastName}`.trim();
  const baseUrl = new URL(request.url).origin;
  const verifyUrl = `${baseUrl}/api/verify-email?token=${encodeURIComponent(verifyToken)}`;
  const createAccount = db.transaction(() => {
    db.prepare("INSERT INTO users (id,email,password_hash,name,role,referral_code) VALUES (?,?,?,?,'customer',?)")
      .run(id, email, hashPassword(parsed.data.password), fullName, ownReferralCode);
    db.prepare("INSERT INTO profiles (user_id,data_json) VALUES (?,?)")
      .run(id, JSON.stringify({ firstName: parsed.data.firstName, lastName: parsed.data.lastName }));
    db.prepare("INSERT INTO email_verifications (user_id,token_hash,expires_at) VALUES (?,?,?)")
      .run(id, tokenHash, Math.floor(Date.now() / 1000) + 60 * 60 * 24);
    db.prepare("INSERT INTO email_capture (id,recipient,subject,body) VALUES (?,?,?,?)")
      .run(randomUUID(), email, "Verify your Protaxfiler demo account", verifyUrl);
    if (referral) {
      db.prepare("INSERT INTO referrals (id,campaign_id,referrer_id,referred_user_id,referral_code) VALUES (?,?,?,?,?)")
        .run(randomUUID(), referral.id, (db.prepare("SELECT id FROM users WHERE referral_code=?").get(referralCode) as { id: string }).id, id, referralCode);
    }
    recordAudit(id, "account.registered", id, { referralAttributed: Boolean(referral) });
  });

  try {
    createAccount();
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE")) {
      return NextResponse.json({ error: "The email or referral attribution was already used." }, { status: 409 });
    }
    throw error;
  }

  return NextResponse.json({
    ok: true,
    message: "Account created. Verify the local email-capture link before signing in.",
    verificationUrl: verifyUrl,
    referralCode: ownReferralCode,
  }, { status: 201 });
}
