import { NextRequest, NextResponse } from "next/server";
import { grantFinancialStepUp } from "@/lib/pg-financial-step-up";
import { isPostgresRuntime } from "@/lib/postgres";
import { rejectCrossOrigin } from "@/lib/request-origin";

export async function POST(request: NextRequest) {
  const originError = rejectCrossOrigin(request);
  if (originError) return originError;
  if (!isPostgresRuntime) return NextResponse.json({ error: "Not available in this mode." }, { status: 404 });
  return grantFinancialStepUp(await request.json().catch(() => null));
}
