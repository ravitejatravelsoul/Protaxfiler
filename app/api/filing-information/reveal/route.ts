import { NextRequest, NextResponse } from "next/server";
import { getActor } from "@/lib/auth";
import { revealFilingField } from "@/lib/pg-filing-information";
import { isPostgresRuntime } from "@/lib/postgres";
import { rejectCrossOrigin } from "@/lib/request-origin";

// One hidden value per request, sent in the body so nothing sensitive appears in an address.
export async function POST(request: NextRequest) {
  const originError = rejectCrossOrigin(request);
  if (originError) return originError;
  if (!isPostgresRuntime) return NextResponse.json({ error: "Not available in this mode." }, { status: 404 });
  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  const body: unknown = await request.json().catch(() => null);
  return revealFilingField(actor, body);
}
