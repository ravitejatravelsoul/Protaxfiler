import { NextRequest, NextResponse } from "next/server";

/** State-changing requests must come from this site's own pages. */
export function rejectCrossOrigin(request: NextRequest): NextResponse | null {
  const origin = request.headers.get("origin");
  let allowed = false;
  try {
    allowed = Boolean(origin && new URL(origin).host === request.nextUrl.host);
  } catch {
    allowed = false;
  }
  if (!allowed) {
    return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  }
  return null;
}
