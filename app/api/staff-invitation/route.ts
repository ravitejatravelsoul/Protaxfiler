import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { acceptPostgresStaffInvitation, localEmailWorkflowsEnabled } from "@/lib/pg-staff";
import { isPostgresRuntime } from "@/lib/postgres";

const requestSchema = z.object({
  token: z.string().min(32).max(128),
  name: z.string().trim().min(1).max(160),
  password: z.string().min(12).max(128),
});

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.nextUrl.host) {
    return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  }
  if (!isPostgresRuntime) return NextResponse.json({ error: "Staff invitations require PostgreSQL mode." }, { status: 501 });
  if (!localEmailWorkflowsEnabled()) {
    return NextResponse.json({ error: "Staff invitations are unavailable until approved email delivery is configured." }, { status: 503 });
  }
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter your name and a password with at least 12 characters." }, { status: 400 });
  }
  return acceptPostgresStaffInvitation(parsed.data);
}
