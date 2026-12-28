import { connection, NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { dependencyHealth } from "@/lib/health";
import { isPostgresRuntime } from "@/lib/postgres";
import { deploymentEnvironment } from "@/lib/deployment.mjs";

export async function GET(request: NextRequest) {
  await connection();
  try {
    if (isPostgresRuntime) {
      const health = await dependencyHealth();
      if (request.nextUrl.searchParams.get("readiness") === "1") {
        const production = deploymentEnvironment() === "production";
        // Production stays blocked until hosted storage and an independent review exist.
        const ready = !production && health.database.connected && health.migrations.current && health.storage.available
          && health.scanner.reachable && health.scanner.signaturesFresh;
        return NextResponse.json({
          status: ready ? "ready" : "not_ready",
          checks: {
            databaseConnectivity: health.database.connected,
            migrationsCurrent: health.migrations.current,
            documentStorage: health.storage.available,
            objectStorageSelected: health.storage.kind === "s3",
            malwareScanner: health.scanner.reachable,
            scannerSignaturesFresh: health.scanner.signaturesFresh,
            backupVerifiedWithinDay: health.backup.verifiedWithinDay,
            documentReconciliationClean: health.documents.reconciliationClean,
            managedStorageApproval: false,
          },
          productionReady: false,
        }, { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } });
      }
      if (!health.database.connected) {
        return NextResponse.json({ status: "unhealthy", database: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
      }
      return NextResponse.json({
        status: "ok",
        documentStorage: { kind: health.storage.kind, available: health.storage.available },
        environment: deploymentEnvironment() === "staging" ? "staging" : "local-postgres",
        database: "postgresql",
        migrationVersion: health.migrations.applied,
        readiness: "local-only",
        restrictedApplicationRole: true,
      }, { headers: { "Cache-Control": "no-store" } });
    }
    const database = db.prepare("SELECT 1 AS healthy").get() as { healthy: number };
    const migration = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number | null };
    const readiness = request.nextUrl.searchParams.get("readiness") === "1";

    if (readiness && deploymentEnvironment() === "production") {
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
