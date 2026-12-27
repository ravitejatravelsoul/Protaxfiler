import { NextResponse } from "next/server";
import { z } from "zod";
import { decryptMfaSecret, matchTotpStep } from "@/lib/auth";
import { getPostgresPrincipal, isThrottled, recordFailure, sha256 } from "@/lib/pg-auth";
import { pgRefusal } from "@/lib/pg-errors";
import { pgQuery, withPgActor } from "@/lib/postgres";

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const request = z.object({ code: z.string().regex(/^\d{6}$/) });

/** Gives this one session five minutes in which hidden values may be requested. */
export async function grantStepUp(raw: unknown): Promise<NextResponse> {
  const parsed = request.safeParse(raw);
  if (!parsed.success) return reply({ error: "Enter the six-digit authenticator code." }, 400);
  try {
    const principal = await getPostgresPrincipal();
    if (!principal || principal.enrollmentOnly) return reply({ error: "Sign in to continue." }, 401);
    const { actor, sessionHash } = principal;
    if (actor.role !== "tax_preparer" && actor.role !== "tax_reviewer") {
      return reply({ error: "Only the assigned preparer or reviewer can show hidden values." }, 403);
    }
    // Counted separately from sign-in, so guessing here is limited on its own.
    const throttleKey = sha256(`step-up:${actor.id}`);
    if (await isThrottled(throttleKey)) return reply({ error: "Too many invalid codes. Wait 15 minutes and try again." }, 429);
    const state = await withPgActor(actor.id, async (client) => (await client.query<{ enabled: boolean; secret_ciphertext: string }>(
      "SELECT * FROM app_get_mfa_state()")).rows[0]);
    const step = state?.enabled ? matchTotpStep(decryptMfaSecret(state.secret_ciphertext), parsed.data.code) : null;
    const expiresAt = step === null ? null : await withPgActor(actor.id, async (client) => (await client.query<{ until: string | null }>(
      "SELECT app_grant_step_up($1,$2) AS until", [step, sessionHash])).rows[0].until);
    if (!expiresAt) {
      await recordFailure(throttleKey);
      return reply({ error: "Authenticator code is invalid, expired or already used. Wait for the next code." }, 400);
    }
    await pgQuery("SELECT app_clear_auth_failure($1)", [throttleKey]);
    return reply({ ok: true, expiresAt });
  } catch (error) {
    const refusal = pgRefusal(error);
    if (refusal) return refusal;
    console.error("Step-up verification failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return reply({ error: "Verification is unavailable." }, 503);
  }
}
