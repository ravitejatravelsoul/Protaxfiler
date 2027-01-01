import { NextResponse } from "next/server";
import { paymentReceipt } from "@/lib/pg-invoice-documents";
import { isPostgresRuntime } from "@/lib/postgres";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; reportId: string }> }) {
  if (!isPostgresRuntime) return NextResponse.json({ error: "Not available in this mode." }, { status: 404 });
  const { id, reportId } = await params;
  return paymentReceipt(id, reportId);
}
