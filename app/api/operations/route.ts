import { connection, NextResponse } from "next/server";
import { getActor } from "@/lib/auth";
import { dependencyHealth } from "@/lib/health";
import { isPostgresRuntime, withPgActor } from "@/lib/postgres";

const headers = { "Cache-Control": "no-store" };

// Administrators only. Production readiness stays blocked whatever the checks say.
export async function GET() {
  await connection();
  if (!isPostgresRuntime) return NextResponse.json({ error: "Not available in this mode." }, { status: 404, headers });
  try {
    const actor = await getActor();
    if (!actor) return NextResponse.json({ error: "Sign in to continue." }, { status: 401, headers });
    if (actor.role !== "administrator" && actor.role !== "super_administrator") {
      return NextResponse.json({ error: "You are not authorized to perform this action." }, { status: 403, headers });
    }
    const [health, records] = await Promise.all([
      dependencyHealth(),
      withPgActor(actor.id, async (client) => ({
        checks: (await client.query("SELECT kind,status,subject,summary,checked_at FROM app_operational_checks()")).rows,
        backups: (await client.query("SELECT app_backup_status() AS status")).rows[0].status,
        alerts: (await client.query("SELECT * FROM app_operational_alerts()")).rows,
        email: (await client.query("SELECT app_email_delivery_status() AS status")).rows[0].status,
      })),
    ]);
    return NextResponse.json({ health, ...records, productionReady: false }, { headers });
  } catch (error) {
    console.error("Operations view failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "Operational health cannot be read. Check the public health endpoint." }, { status: 503, headers });
  }
}
