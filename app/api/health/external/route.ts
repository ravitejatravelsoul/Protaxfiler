import { NextResponse } from "next/server";
import { isPostgresRuntime, pgQuery } from "@/lib/postgres";
import { externalHealthAuthorized, externalHealthEnabled } from "@/lib/external-health.mjs";

export async function GET(request: Request) {
  if (!externalHealthEnabled() || !externalHealthAuthorized(request.headers.get("authorization") ?? undefined)) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  if (!isPostgresRuntime) {
    return NextResponse.json({ status: "unhealthy" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const staleSeconds = Math.max(15, Math.min(300, Number(process.env.PROTAXFILER_EXTERNAL_HEALTH_STALE_SECONDS) || 60));
    const result = await pgQuery<{ healthy: boolean }>("SELECT app_external_services_healthy($1) AS healthy", [staleSeconds]);
    const healthy = result.rows[0]?.healthy === true;
    return NextResponse.json({ status: healthy ? "ok" : "unhealthy" }, {
      status: healthy ? 200 : 503,
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
    });
  } catch (error) {
    console.error("External health check failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ status: "unhealthy" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
