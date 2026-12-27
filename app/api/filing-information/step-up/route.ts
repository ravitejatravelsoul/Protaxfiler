import { NextRequest, NextResponse } from "next/server";
import { grantStepUp } from "@/lib/pg-step-up";
import { isPostgresRuntime } from "@/lib/postgres";
import { rejectCrossOrigin } from "@/lib/request-origin";

// A current authenticator code, before hidden filing values can be shown.
export async function POST(request: NextRequest) {
  const originError = rejectCrossOrigin(request);
  if (originError) return originError;
  if (!isPostgresRuntime) return NextResponse.json({ error: "Not available in this mode." }, { status: 404 });
  return grantStepUp(await request.json().catch(() => null));
}
