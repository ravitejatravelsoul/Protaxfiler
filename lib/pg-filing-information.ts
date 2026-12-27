import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { sessionCookieName, type Actor } from "@/lib/auth";
import { pgRefusal } from "@/lib/pg-errors";
import { withPgActor } from "@/lib/postgres";
import { redact } from "@/lib/sensitive";

// Tax-year filing information. The database functions in migration 0015 decide who may
// read, confirm or reveal; each call also proves the caller's session is still live.

const noStore = { "Cache-Control": "no-store" };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });
const id = z.string().uuid();

async function sessionHash(): Promise<string> {
  const token = (await cookies()).get(sessionCookieName)?.value ?? "";
  return createHash("sha256").update(token).digest("hex");
}

function failure(error: unknown, action: string) {
  const refusal = pgRefusal(error);
  if (refusal) return refusal;
  // Never the error text or the request: either could carry taxpayer values.
  console.error("Filing information request failed", { action, errorName: error instanceof Error ? error.name : "UnknownError" });
  return reply({ error: "Filing information is unavailable." }, 503);
}

type Information = { relation: string; history: Array<{ reason: string }> };

export async function getFilingInformation(actor: Actor, applicationId: string | null): Promise<NextResponse> {
  const notFound = () => reply({ error: "Filing not found or not assigned to you." }, 404);
  if (!id.safeParse(applicationId).success) return notFound();
  try {
    const hash = await sessionHash();
    const information = await withPgActor(actor.id, async (client) => (await client.query<{ information: Information | null }>(
      "SELECT app_filing_information($1,$2) AS information", [applicationId, hash])).rows[0].information);
    if (!information) return notFound();
    if (information.relation !== "customer") {
      information.history = information.history.map((item) => ({ ...item, reason: redact(item.reason) }));
    }
    return reply({ information });
  } catch (error) {
    return failure(error, "read");
  }
}

const confirmation = z.object({
  filingId: id,
  information: z.record(z.string(), z.string()),
  reason: z.string().max(1000).optional().default(""),
  expectedRevision: z.number().int().min(0),
});

export async function confirmFilingInformation(actor: Actor, raw: Record<string, unknown>): Promise<NextResponse> {
  const parsed = confirmation.safeParse(raw);
  if (!parsed.success) return reply({ error: "Check the values you entered." }, 400);
  const { filingId, information, reason, expectedRevision } = parsed.data;
  try {
    const hash = await sessionHash();
    const revision = await withPgActor(actor.id, async (client) => (await client.query<{ revision: number }>(
      "SELECT app_confirm_filing_information($1,$2::jsonb,$3,$4,$5) AS revision",
      [filingId, JSON.stringify(information), reason, expectedRevision, hash])).rows[0].revision);
    return reply({
      ok: true, revision,
      message: revision === expectedRevision ? "Nothing changed. Your confirmed information is still current." : "Filing information confirmed.",
    });
  } catch (error) {
    return failure(error, "confirm");
  }
}

const reveal = z.object({ applicationId: id, field: z.enum(["phone", "address"]), revision: z.number().int().positive() });

export async function revealFilingField(actor: Actor, raw: unknown): Promise<NextResponse> {
  const parsed = reveal.safeParse(raw);
  if (!parsed.success) return reply({ error: "That value cannot be shown." }, 400);
  const { applicationId, field, revision } = parsed.data;
  try {
    const hash = await sessionHash();
    const value = await withPgActor(actor.id, async (client) => (await client.query<{ value: string | null }>(
      "SELECT app_reveal_filing_field($1,$2,$3,$4) AS value", [applicationId, field, revision, hash])).rows[0].value);
    return reply({ value: value ?? "" });
  } catch (error) {
    return failure(error, "reveal");
  }
}
