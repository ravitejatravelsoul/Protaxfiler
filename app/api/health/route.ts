import { connection, NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { documentStore } from "@/lib/document-storage";
import { isPostgresRuntime, pgQuery } from "@/lib/postgres";

export async function GET(request: NextRequest) {
  await connection();
  try {
    if (isPostgresRuntime) {
      const [database, migration] = await Promise.all([
        pgQuery<{ healthy: number }>("SELECT 1 AS healthy"),
        pgQuery<{ version: number | null }>("SELECT MAX(version) AS version FROM schema_migrations"),
      ]);
      const storage = documentStore();
      const storageAvailable = await storage.check().then(() => true, () => false);
      if (request.nextUrl.searchParams.get("readiness") === "1") {
        const production = process.env.NODE_ENV === "production";
        // Production stays blocked until hosted storage and an independent review exist.
        const ready = storageAvailable && !production;
        return NextResponse.json({
          status: ready ? "ready" : "not_ready",
          checks: {
            databaseConnectivity: true,
            documentStorage: storageAvailable,
            objectStorageSelected: storage.kind === "s3",
            managedStorageApproval: false,
          },
        }, { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } });
      }
      return NextResponse.json({
        status: "ok",
        documentStorage: { kind: storage.kind, available: storageAvailable },
        environment: "local-postgres",
        database: database.rows[0]?.healthy === 1 ? "postgresql" : "unhealthy",
        migrationVersion: migration.rows[0]?.version ?? null,
        readiness: "local-only",
        restrictedApplicationRole: true,
      }, { headers: { "Cache-Control": "no-store" } });
    }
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
