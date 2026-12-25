import { connection, NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET(request: NextRequest) {
  await connection();
  try {
    const database = db.prepare("SELECT 1 AS healthy").get() as { healthy: number };
    const migration = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number | null };
    const readiness = request.nextUrl.searchParams.get("readiness") === "1";

    if (readiness && process.env.NODE_ENV === "production") {
      return NextResponse.json({
        status: "not_ready",
        checks: {
          databaseConnectivity: database.healthy === 1,
          productionPostgresAdapter: false,
          managedPrivateStorageAdapter: false,
          independentReleaseApproval: process.env.STAGING_RELEASE_APPROVED === "true",
        },
        reason: "Hosted database and storage adapters and independent release approval are not configured.",
      }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({
      status: "ok",
      environment: process.env.NODE_ENV === "production" ? "production" : "local",
      database: "connected",
      migrationVersion: migration.version,
      readiness: process.env.NODE_ENV === "production" ? "blocked" : "local-only",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Health endpoint database check failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json({ status: "unhealthy", database: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
