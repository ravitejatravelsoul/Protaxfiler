import { NextRequest, NextResponse } from "next/server";

/**
 * The address people use to reach this deployment. Behind a proxy or in a container the
 * request's own host is not that address, so a deployment states it.
 */
export function publicOrigin(request: NextRequest): string {
  return new URL(process.env.APP_BASE_URL || request.url).origin;
}

export function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    // A stated address is compared whole, so plain HTTP is not the same site as HTTPS.
    if (process.env.APP_BASE_URL) return new URL(origin).origin === new URL(process.env.APP_BASE_URL).origin;
    return new URL(origin).host === request.nextUrl.host;
  } catch {
    return false;
  }
}

/** State-changing requests must come from this site's own pages. */
export function rejectCrossOrigin(request: NextRequest): NextResponse | null {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  }
  return null;
}
