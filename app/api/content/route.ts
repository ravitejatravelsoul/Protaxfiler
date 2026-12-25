import { connection, NextResponse } from "next/server";
import { publicContent } from "@/lib/pg-business";
import { isPostgresRuntime } from "@/lib/postgres";

/** Published website content only. Content administration is PostgreSQL-only. */
export async function GET() {
  await connection();
  if (!isPostgresRuntime) return NextResponse.json({ items: [], settings: null });
  try {
    return NextResponse.json(await publicContent(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Public content read failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "Content is unavailable." }, { status: 503 });
  }
}
